import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { smartAnswer } from '../answers/smart.js';
import { localAvailable } from '../ssroles/vision.js';
import type { AppContext } from '../context.js';
import type { AiLogEntry, AiSource } from '../db.js';
import { levelOf, xpForLevel } from '../leveling/xp.js';
import { applyLevel } from '../leveling/service.js';
import { UserError } from '../errors.js';
import { getWikiIndex } from '../wiki/index.js';
import { api } from '../warframe/fetch.js';
import { screenshotQueue } from '../queue.js';
import { worldStateInfo } from '../warframe/worldstate.js';
import { platform } from '../platform.js';
import { settingStates } from '../runtime-config.js';
import { jobs } from '../jobs.js';
import { emojiStatus } from '../discord/app-emojis.js';
import { listDatabaseCopies } from '../backup/database.js';
import { lostSettings } from '../discord/broken-settings.js';
import { crackState } from '../discord/crack.js';
import { emojiReport } from '../discord/emoji.js';
import { feedHealth } from '../discord/feeds/index.js';
import { vaultWatchState } from '../discord/vault-watch.js';
import { baroPriceState } from '../warframe/baro.js';
import { relicBookState } from '../warframe/relics.js';
import { READ_ONLY, snowflake, tool } from './util.js';

/**
 * Read-mostly tools for running the bot with an AI assistant: what members asked and who answered, whether the bot and
 * its models are healthy, and member levels (with a way to lift people to a level, e.g. when a level unlocks a permission).
 */

const SOURCES = ['excerpt', 'lookup'] as const satisfies readonly AiSource[];
const iso = (ms: number | null): string | null => (ms ? new Date(ms).toISOString() : null);

/** Lower-cased, punctuation-free question, so "How do I unlock Venus?" and "how do i unlock venus" count as one. */
export const normalizeQuestion = (q: string): string => q.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

export interface AiLogSummary {
  count: number;
  bySource: Record<string, number>;
  byIntent: Record<string, number>;
  unanswered: number;
  repeatedQuestions: { question: string; times: number }[];
}

export function summarizeAiLog(entries: Pick<AiLogEntry, 'source' | 'intent' | 'found' | 'question'>[]): AiLogSummary {
  const bySource: Record<string, number> = {};
  const byIntent: Record<string, number> = {};
  const seen = new Map<string, number>();
  let unanswered = 0;
  for (const e of entries) {
    bySource[e.source] = (bySource[e.source] ?? 0) + 1;
    const intent = e.intent ?? 'unknown';
    byIntent[intent] = (byIntent[intent] ?? 0) + 1;
    if (!e.found) unanswered++;
    const key = normalizeQuestion(e.question);
    if (key) seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const repeatedQuestions = [...seen.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([question, times]) => ({ question, times }));
  return { count: entries.length, bySource, byIntent, unanswered, repeatedQuestions };
}

export function registerInsightTools(server: McpServer, ctx: AppContext): void {
  const { store, config, client } = ctx;
  const guildId = config.DISCORD_GUILD_ID;

  server.registerTool(
    'get_ai_log',
    {
      title: 'Questions members asked Ordis',
      description:
        'The log of questions members asked Ordis (chat channel, DMs, /ask) with the answer, how it was made (a quoted wiki sentence or a direct lookup) and how long it took. Kept 30 days. Also returns counts by source and intent, the questions that found nothing, and questions asked more than once, which shows what the wiki or rules should cover.',
      inputSchema: {
        limit: z.number().int().min(1).max(200).default(30).describe('Newest entries to return'),
        hours: z.number().min(1).max(720).optional().describe('Only the last N hours'),
        user_id: snowflake.optional().describe('Only this member'),
        source: z.enum(SOURCES).optional(),
        only_unanswered: z.boolean().default(false).describe('Only questions where nothing useful was found'),
      },
      annotations: READ_ONLY,
    },
    tool(async ({ limit, hours, user_id, source, only_unanswered }) => {
      const since = hours ? Date.now() - hours * 3_600_000 : 0;
      const matching = store
        .recentAiLog(guildId, 5000, user_id)
        .filter((e) => e.at >= since && (!source || e.source === source) && (!only_unanswered || !e.found));
      return {
        summary: summarizeAiLog(matching),
        entries: matching.slice(0, limit).map((e) => ({
          at: iso(e.at),
          userId: e.userId,
          user: e.userName,
          via: e.via,
          channelId: e.channelId,
          question: e.question,
          intent: e.intent,
          source: e.source,
          model: e.model,
          seconds: Number((e.ms / 1000).toFixed(1)),
          found: e.found,
          answer: e.answer,
        })),
      };
    }),
  );

  server.registerTool(
    'test_answer',
    {
      title: 'Test a chat answer',
      description: 'Runs a question through the same path as the chat channel (lookups, the wiki) on the live bot, without posting or logging anything, and returns the answer: the text, the embed titles, how it was made and how long it took.',
      inputSchema: { question: z.string().min(1).max(500) },
      annotations: READ_ONLY,
    },
    tool(async ({ question }) => {
      const a = await smartAnswer(question, ctx);
      return { content: a.content, embeds: a.embeds.map((e) => e.data.title ?? null), found: a.found, silent: a.silent ?? false, intent: a.intent, source: a.source, ms: a.ms };
    }),
  );

  server.registerTool(
    'get_bot_health',
    {
      title: 'Bot health',
      description:
        `One-call health check: uptime, ${platform().name} connection, last start/stop reports, the Warframe API pacing state, which screenshot-reading models are configured (and whether the local one is currently being skipped after a failure), the clan card /setup ssroles learned (none: screenshots are checked for the clan's name only, not its emblem), the wiki index size, every background job (runs, failures, last error, next run), each World State board (channel, last action or error, biggest message against the limits, pings), the custom emojis in use and which icons fall back to Unicode, how many questions were answered in the last 24 hours by source, every bot setting and every Config page value that differs from its default.`,
      annotations: READ_ONLY,
    },
    tool(async () => {
      const guild = client.guilds.cache.get(guildId);
      const ws = worldStateInfo();
      const wiki = getWikiIndex()?.stats() ?? null;
      const s = store.getSettings(guildId);
      return {
        uptimeSeconds: Math.floor(process.uptime()),
        [platform().id]: { ready: client.isReady(), pingMs: client.isReady() ? client.ws.ping : null, memberCount: guild?.memberCount ?? null },
        lifecycle: {
          state: store.getMeta('lifecycle_state'),
          startedAt: iso(Number(store.getMeta('lifecycle_started_at')) || null),
          stoppedAt: iso(Number(store.getMeta('lifecycle_stopped_at')) || null),
        },
        warframeApi: { enabled: ws.enabled, everySeconds: ws.intervalSeconds, lastCall: iso(ws.lastCallAt), lastOk: ws.lastOk, detail: ws.lastDetail },
        queues: { screenshots: { ...screenshotQueue.snapshot(), ...screenshotQueue.stats, concurrency: screenshotQueue.config.concurrency } },
        apiClient: {
          ...api.stats,
          limits: api.limits,
          pausedHosts: api.cooldowns().map((c) => ({ host: c.host, until: new Date(c.until).toISOString(), reason: c.reason })),
          // What the response cache holds: in memory (bounded by count and size) and in the database (trimmed to its size limit).
          cache: { memory: api.memoryUse(), stored: store.apiCacheSize() },
        },
        screenshotReaders: {
          localModel: config.LOCAL_AI_URL ? (config.LOCAL_AI_MODEL ?? null) : null,
          localSkippedAfterFailure: config.LOCAL_AI_URL ? !localAvailable() : null,
          cloudModel: config.FREE_AI_KEY ? config.FREE_AI_MODEL : null,
          cloudDailyLimit: config.FREE_AI_KEY ? config.FREE_AI_DAILY_LIMIT : null,
          // The clan card /setup ssroles learned from ("Name#043"). Null: no screenshot came with it, so the emblem isn't compared.
          referenceClan: store.getSsReference(guildId)?.clanText ?? null,
        },
        wikiIndex: wiki && { pages: wiki.pages, chunks: wiki.chunks, refreshedAt: iso(wiki.refreshedAt) },
        // Every background job: how often it ran, whether it is failing and when it runs next.
        jobs: jobs.stats().map((j) => ({
          name: j.name,
          everySeconds: Math.round(j.everyMs / 1000),
          runs: j.runs,
          failures: j.failures,
          running: j.running,
          failing: j.lastFailed,
          lastRun: iso(j.lastStartAt),
          lastMs: j.lastMs,
          lastError: j.lastError && { message: j.lastError, at: iso(j.lastErrorAt) },
          nextRun: iso(j.nextAt),
        })),
        // The World State boards: what each one did last round, and how close its biggest message is to Discord's limits.
        feeds: Object.fromEntries(
          Object.entries(feedHealth()).map(([id, h]) => [id, { ...h, at: iso(h.at), textLimit: 4000, componentLimit: 40 }]),
        ),
        emojis: (() => {
          const status = emojiStatus();
          const report = emojiReport();
          return {
            customKnown: status?.known ?? 0,
            refreshedAt: iso(status?.at ?? null),
            uploaded: status?.created ?? [],
            failedUploads: status?.failed ?? [],
            // Logical names that show their Unicode stand-in because no custom emoji is there for them.
            fallingBack: report.filter((r) => !r.custom).map((r) => r.name),
          };
        })(),
        // WFInfo's relic and price tables (relics.ts): null until something asked for a relic's value since the start.
        relicBook: (() => {
          const book = relicBookState();
          return book && { ...book, fetchedAt: iso(book.fetchedAt) };
        })(),
        // warframe.market prices of Baro's stock for this visit (baro.ts): how many of his items have a price so far.
        baroPrices: (() => {
          const prices = baroPriceState(store);
          return prices && { ...prices, visit: iso(prices.visit) };
        })(),
        // What the vault watch last recorded (discord/vault-watch.ts); null before its first look at the relic table.
        vaultWatch: (() => {
          const v = vaultWatchState(store);
          return v && { ...v, recordedAt: iso(v.recordedAt), lastChangeAt: v.lastChangeAt === null ? null : iso(v.lastChangeAt) };
        })(),
        alecaframeLinks: store.countAlecaLinks(),
        // The prime wishlists (src/wishlist/): how many sets are being collected, by how many members.
        wishlist: (() => {
          const wishes = store.listWishes(config.DISCORD_GUILD_ID);
          return { sets: wishes.length, members: new Set(wishes.map((w) => w.userId)).size };
        })(),
        // "Crack now" (discord/crack.ts): per notification when its member was last told and when their relics are looked at next.
        crackNow: Object.entries(crackState(store)).map(([tracker, m]) => ({ tracker: Number(tracker), lastSentAt: m.lastAt ? iso(m.lastAt) : null, nextLookAt: iso(m.checkAt) })),
        // Features switched off because their channel was deleted, until they get a new one (discord/broken-settings.ts).
        lostSettings: lostSettings(ctx).map((l) => ({ setting: l.key, what: l.what, was: l.name, at: iso(l.at), setAgainWith: l.setup })),
        // The nightly copies of the database itself (backup/database.ts); the `db-copy` job under `jobs` says whether the last try worked.
        databaseCopies: (() => {
          const copies = listDatabaseCopies(ctx);
          const newest = copies[0];
          return {
            kept: copies.length,
            totalBytes: copies.reduce((sum, c) => sum + c.bytes, 0),
            newest: newest ? { file: newest.file, kind: newest.kind, takenAt: iso(newest.at), bytes: newest.bytes } : null,
          };
        })(),
        answersLast24h: store.aiLogStats(guildId, Date.now() - 86_400_000),
        features: {
          statusReports: Boolean(s.statusChannelId),
          auditLog: Boolean(s.auditLogChannelId ?? s.modLogChannelId),
          leveling: s.levelingOff !== 1,
          screenshotRoles: Boolean(s.ssRolesChannelId),
          honeypot: Boolean(s.honeypotChannelId),
          chatChannel: Boolean(s.chatChannelId),
        },
        // Every guild setting, with channel and role ids named, so it is clear what is switched on, off or never set up.
        settings: Object.fromEntries(
          Object.entries(s)
            .filter(([k]) => k !== 'guildId')
            .map(([k, v]) => {
              if (typeof v !== 'string' || !/^\d{17,20}$/.test(v)) return [k, v];
              const name = guild?.channels.cache.get(v)?.name ?? guild?.roles.cache.get(v)?.name;
              return [k, name ? `${name} (${v})` : `${v} (not found)`];
            }),
        ),
        // Config page values that differ from the built-in default, and where they come from.
        config: settingStates(config, store)
          .filter((c) => c.source !== 'default')
          .map((c) => ({ key: c.def.key, value: c.value, source: c.source, pendingRestart: c.pendingRestart })),
      };
    }),
  );

  server.registerTool(
    'list_member_levels',
    {
      title: 'Member levels',
      description: 'Members with XP, their level, total XP and message count, highest first. Filter by level range, e.g. max_level 9 to see who has not reached a level that unlocks something.',
      inputSchema: {
        min_level: z.number().int().min(0).optional(),
        max_level: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(200).default(50),
      },
      annotations: READ_ONLY,
    },
    tool(async ({ min_level, max_level, limit }) => {
      const guild = client.guilds.cache.get(guildId);
      const rows = store
        .topXp(guildId, 10_000)
        .map((r) => ({ ...r, level: levelOf(r.xp) }))
        .filter((r) => (min_level === undefined || r.level >= min_level) && (max_level === undefined || r.level <= max_level));
      return {
        matching: rows.length,
        members: rows.slice(0, limit).map((r) => ({ userId: r.userId, name: guild?.members.cache.get(r.userId)?.displayName ?? null, level: r.level, xp: r.xp, messages: r.messages })),
      };
    }),
  );

  server.registerTool(
    'set_member_level',
    {
      title: 'Set member levels',
      description:
        'Sets members to a level (their XP becomes the minimum for that level) and updates their "Level N+" roles. With only_raise, members already at or above the level are left alone: use that to lift everyone to the level that unlocks something. Changes real members: confirm the list first.',
      inputSchema: {
        user_ids: z.array(snowflake).min(1).max(50),
        level: z.number().int().min(0).max(200),
        only_raise: z.boolean().default(true).describe('Never lower a member who is already above this level'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    tool(async ({ user_ids, level, only_raise }) => {
      const guild = await client.guilds.fetch(guildId);
      const results = [];
      for (const id of new Set(user_ids)) {
        const member = await guild.members.fetch(id).catch(() => null);
        if (!member) {
          results.push({ userId: id, result: 'not in the server' });
          continue;
        }
        if (member.user.bot) {
          results.push({ userId: id, name: member.displayName, result: 'bots do not level up' });
          continue;
        }
        const before = levelOf(store.getMemberXp(guildId, id)?.xp ?? 0);
        if (only_raise && before >= level) {
          results.push({ userId: id, name: member.displayName, before, after: before, result: 'already at or above this level' });
          continue;
        }
        store.setXp(guildId, id, xpForLevel(level));
        const { role, badge } = await applyLevel(ctx, member, level);
        console.log(`[mcp-admin] set level of ${id} to ${level} (was ${before})`);
        results.push({ userId: id, name: member.displayName, before, after: level, roleAdded: role?.name ?? null, ...(badge ? { badgeAdded: badge } : {}), result: 'updated' });
      }
      if (!results.length) throw new UserError('No members given.');
      return { results };
    }),
  );
}
