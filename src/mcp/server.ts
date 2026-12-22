import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { PLATFORMS } from '../discord/commands/clan.js';
import { FEEDS } from '../discord/feeds/index.js';
import { control, linkTo, messageLink, onFluxer, platform } from '../platform.js';
import { UserError, cancelClanEvent, createClanEvent, postAnnouncement, repeatText, setClanEventRepeat } from '../services/clan.js';
import { parseEnd, parseWhen } from '../time.js';
import { searchDrops } from '../warframe/drops.js';
import { lookupItem, summarizeLookup } from '../warframe/items.js';
import { readWikiPage, searchWiki } from '../warframe/wiki.js';
import { priceCheck } from '../warframe/market.js';
import { REFINEMENTS, RELIC_TIERS, bestRelics, findRelic, loadRelicBook, relicValue, valueFor } from '../warframe/relics.js';
import { FISSURE_TIERS, filterFissures, getWorldState } from '../warframe/worldstate.js';
import { webSearch } from '../warframe/websearch.js';
import { registerAdminTools } from './admin.js';
import { registerCommunityTools } from './community.js';
import { registerFluxerInstanceTools } from './fluxer-instance.js';
import { registerInsightTools } from './insights.js';
import { registerRivenTools } from './rivens.js';
import { READ_ONLY, snowflake, tool } from './util.js';
import { DEFAULT_SECTIONS, SECTIONS, summarizeFissures, summarizeWorldState } from './worldstate-summary.js';


/** How often a clan event may repeat, by the name the tools use and in days (REPEAT_DAYS in services/clan.ts). */
const REPEAT_BY_NAME = { daily: 1, weekly: 7, every_2_weeks: 14, every_4_weeks: 28 } as const;
const REPEAT_NAMES = ['daily', 'weekly', 'every_2_weeks', 'every_4_weeks'] as const satisfies readonly (keyof typeof REPEAT_BY_NAME)[];

/**
 * Builds the MCP server exposing Warframe data and clan management. A new instance is created
 * per HTTP request (stateless Streamable HTTP), so this must stay cheap: no I/O at build time.
 */
export function createMcpServer(ctx: AppContext): McpServer {
  const { config, store, client } = ctx;
  const guildId = config.DISCORD_GUILD_ID;
  const server = new McpServer(
    { name: 'cephalon-ordis', title: config.BOT_NAME, version: '1.0.0' },
    {
      instructions:
        `${config.BOT_NAME}, the companion bot for the Warframe clan "${config.CLAN_NAME}" and its ${platform().name} server. ` +
        'Use the get_* tools for live Warframe data and clan info. Tools that post in the server ' +
        '(send_announcement, create_event) are visible to the whole clan: confirm wording with the user first. ' +
        'Call list_channels_and_roles to find channel and role IDs. Server admin tools (create/edit channels and roles) ' +
        'change the real server: show the user the plan and get approval before using them.' +
        (onFluxer()
          ? ' The *_fluxer_* tools manage the Fluxer instance itself (its settings, sign-ups, people and reports) with its admin key: ' +
            'what they change affects everyone on the instance, so get the user\'s OK first.'
          : ''),
    },
  );

  // --- Warframe data ---

  server.registerTool(
    'get_worldstate',
    {
      title: 'Warframe world state',
      description:
        'Live Warframe world state: open-world cycles, daily sortie, weekly Archon Hunt, Baro Ki\'Teer, Steel Path reward, Nightwave, invasions, alerts, Darvo\'s deal, events, Deep/Temporal Archimedea, syndicate bounties and Varzia\'s Prime Resurgence. Times are ISO-8601 UTC with a relative "in" string.',
      inputSchema: {
        sections: z.array(z.enum(SECTIONS)).optional().describe('Limit to these sections (default: all except bounties and resurgence)'),
      },
      annotations: READ_ONLY,
    },
    tool(async ({ sections }) => summarizeWorldState(await getWorldState(), sections?.length ? sections : DEFAULT_SECTIONS)),
  );

  server.registerTool(
    'get_fissures',
    {
      title: 'Void fissures',
      description: 'Active Void fissure missions for cracking relics, sorted by tier then time left.',
      inputSchema: {
        tier: z.enum(FISSURE_TIERS).optional(),
        steel_path: z.boolean().optional().describe('true = only Steel Path, false = only normal'),
        void_storm: z.boolean().optional().describe('true = only Railjack Void Storms, false = exclude them'),
      },
      annotations: READ_ONLY,
    },
    tool(async ({ tier, steel_path, void_storm }) => {
      const ws = await getWorldState();
      return summarizeFissures(filterFissures(ws.fissures, { tier, steelPath: steel_path, storm: void_storm }));
    }),
  );

  server.registerTool(
    'price_check',
    {
      title: 'warframe.market price check',
      description: 'Cheapest online sellers and best online buyers for a tradable item on warframe.market.',
      inputSchema: { item: z.string().min(2).describe('Item name, e.g. "Arcane Energize" or "Wisp Prime Set"') },
      annotations: READ_ONLY,
    },
    tool(async ({ item }) => {
      const p = await priceCheck(item, config.WARFRAME_PLATFORM);
      const order = (o: (typeof p.sell)[number]) => ({ platinum: o.platinum, quantity: o.quantity, rank: o.rank, seller: o.user.ingameName, status: o.user.status });
      return { item: p.item.name, url: p.url, platform: config.WARFRAME_PLATFORM, sell: p.sell.map(order), buy: p.buy.map(order) };
    }),
  );

  server.registerTool(
    'relic_values',
    {
      title: 'Relic values',
      description:
        "What relics are worth to open, from WFInfo's daily average prices (warframe.market trade statistics): with relic, that relic's rewards with their plat and ducats and its expected plat per run at every refinement, alone and in a radshare; without, the relics worth the most at a refinement.",
      inputSchema: {
        relic: z.string().min(3).optional().describe('e.g. "Axi A1"; leave out for the best relics'),
        refinement: z.enum(REFINEMENTS).default('Radiant'),
        squad: z.enum(['solo', 'radshare']).default('radshare').describe('Opened alone, or four players with the same relic each taking the best reward'),
        vaulted: z.enum(['exclude', 'include', 'only']).default('exclude'),
        tier: z.enum(RELIC_TIERS).optional(),
        limit: z.number().int().min(1).max(30).default(10),
      },
      annotations: READ_ONLY,
    },
    tool(async ({ relic, refinement, squad, vaulted, tier, limit }) => {
      const book = await loadRelicBook();
      const plat = (n: number) => Math.round(n * 10) / 10;
      const source = { prices: 'WFInfo (api.warframestat.us/wfinfo), averages of warframe.market trades', fetchedAt: new Date(book.fetchedAt).toISOString(), stale: book.stale };
      if (relic) {
        const found = findRelic(book, relic);
        if (!found) throw new UserError(`No relic called "${relic}" in the price table (Requiem relics are not in it).`);
        return {
          relic: found.name,
          vaulted: found.vaulted,
          complete: found.complete,
          rewards: found.rewards,
          perRun: Object.fromEntries(
            REFINEMENTS.map((r) => {
              const v = relicValue(found, r);
              return [r, { solo: plat(v.solo), radshare: plat(v.radshare), ducats: plat(v.ducats) }];
            }),
          ),
          ...source,
        };
      }
      const list = bestRelics(book, { refinement, squad, vaulted, tier: tier ?? null, limit });
      return {
        refinement,
        squad,
        vaulted,
        tier: tier ?? null,
        relics: list.map((r) => ({ relic: r.relic.name, vaulted: r.relic.vaulted, perRun: plat(valueFor(r.value, squad)), best: r.value.best && { item: r.value.best.item, plat: r.value.best.plat } })),
        ...source,
      };
    }),
  );

  server.registerTool(
    'search_drops',
    {
      title: 'Drop table search',
      description: 'Where an item, mod, resource or relic drops, with drop chances.',
      inputSchema: { item: z.string().min(2) },
      annotations: READ_ONLY,
    },
    tool(async ({ item }) => searchDrops(item)),
  );

  server.registerTool(
    'lookup_item',
    {
      title: 'Item lookup',
      description:
        'Stats for a Warframe, weapon (incl. riven disposition), mod or arcane (effect at max rank), or relic (contents with intact/radiant chances, vaulted status).',
      inputSchema: { name: z.string().min(2).describe('e.g. "Wisp Prime", "Kuva Bramma", "Neo N16"') },
      annotations: READ_ONLY,
    },
    tool(async ({ name }) => {
      const result = await lookupItem(name);
      if (!result) throw new UserError(`No item matches "${name}".`);
      return summarizeLookup(result);
    }),
  );

  server.registerTool(
    'search_web',
    {
      title: 'Fresh Warframe web search',
      description: 'Searches the open web through the clan\'s SearXNG, limited to Warframe sources (official site and forums, the wiki, r/Warframe, warframe.market, overframe, warframestat). Use it for patch notes, news and anything newer than the wiki. Needs SEARXNG_URL.',
      inputSchema: { query: z.string().min(2).max(200), limit: z.number().int().min(1).max(10).default(5) },
      annotations: READ_ONLY,
    },
    tool(async ({ query, limit }) => {
      if (!config.SEARXNG_URL) throw new UserError('SEARXNG_URL is not set on the bot, so there is no web search.');
      const results = await webSearch(config.SEARXNG_URL, query, limit);
      if (!results.length) throw new UserError('No Warframe web results (or SearXNG is unreachable or has no json format enabled).');
      return results;
    }),
  );

  server.registerTool(
    'search_wiki',
    {
      title: 'Warframe wiki search',
      description: 'Search wiki.warframe.com; returns the top pages with intro paragraphs. Pass read_full=true to get the first result as full text.',
      inputSchema: { query: z.string().min(2), read_full: z.boolean().optional() },
      annotations: READ_ONLY,
    },
    tool(async ({ query, read_full }) => {
      const results = await searchWiki(query, 3);
      if (read_full && results[0]) return (await readWikiPage(results[0].title)) ?? results;
      return results;
    }),
  );

  // --- Clan & Discord ---

  server.registerTool(
    'get_clan_overview',
    {
      title: 'Clan overview',
      description: 'Clan name, server stats, configured bot channels and the next scheduled events.',
      annotations: READ_ONLY,
    },
    tool(async () => {
      const guild = await client.guilds.fetch(guildId);
      const settings = store.getSettings(guildId);
      return {
        clan: config.CLAN_NAME,
        bot: config.BOT_NAME,
        server: { service: platform().name, id: guild.id, name: guild.name, memberCount: guild.memberCount },
        registeredMembers: store.listMembers(guildId).length,
        channels: {
          announcements: settings.announcementsChannelId,
          welcome: settings.welcomeChannelId,
        },
        worldStateBoards: Object.fromEntries(FEEDS.map((f) => [f.id, { channel: settings[f.channel] }])),
        upcomingEvents: store.upcomingEvents(guildId).slice(0, 5).map((e) => ({ id: e.id, title: e.title, startsAt: new Date(e.startsAt).toISOString() })),
      };
    }),
  );

  server.registerTool(
    'list_clan_members',
    {
      title: 'Clan roster',
      description: `Members who linked their Warframe in-game name with the bot, with ${platform().name} username, mastery rank and platform.`,
      annotations: READ_ONLY,
    },
    tool(async () =>
      Promise.all(
        store.listMembers(guildId).map(async (m) => {
          const user = await client.users.fetch(m.userId).catch(() => null);
          return {
            ign: m.ign,
            userId: m.userId,
            username: user?.username ?? null,
            displayName: user?.globalName ?? user?.username ?? null,
            masteryRank: m.masteryRank,
            platform: m.platform,
            registeredAt: new Date(m.registeredAt).toISOString(),
          };
        }),
      ),
    ),
  );

  server.registerTool(
    'list_channels_and_roles',
    {
      title: 'Channels and roles',
      description: 'Text channels (with whether the bot can post there) and roles in the clan server.',
      annotations: READ_ONLY,
    },
    tool(async () => {
      const guild = await client.guilds.fetch(guildId);
      const [channels, roles, me] = await Promise.all([guild.channels.fetch(), guild.roles.fetch(), guild.members.fetchMe()]);
      return {
        channels: [...channels.values()]
          .filter((c) => c && (c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement))
          .map((c) => ({
            id: c!.id,
            name: c!.name,
            category: c!.parent?.name ?? null,
            botCanPost: c!.permissionsFor(me).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]),
          })),
        roles: [...roles.values()]
          .filter((r) => r.id !== guild.id && !r.managed)
          .sort((a, b) => b.position - a.position)
          .map((r) => ({ id: r.id, name: r.name, mentionable: r.mentionable })),
      };
    }),
  );

  server.registerTool(
    'list_events',
    {
      title: 'Upcoming clan events',
      description: 'Scheduled clan events that have not started yet, with RSVPs.',
      annotations: READ_ONLY,
    },
    tool(async () =>
      store.upcomingEvents(guildId).map((e) => {
        const r = store.getRsvps(e.id);
        return {
          id: e.id,
          title: e.title,
          description: e.description,
          startsAt: new Date(e.startsAt).toISOString(),
          endsAt: e.endsAt ? new Date(e.endsAt).toISOString() : null,
          repeats: repeatText(e.repeatDays) || null,
          rsvps: { going: r.going, maybe: r.maybe, declined: r.declined },
          link: e.channelId && e.messageId ? messageLink(guildId, e.channelId, e.messageId) : null,
        };
      }),
    ),
  );

  server.registerTool(
    'create_event',
    {
      title: 'Create clan event',
      description:
        `Schedules a clan event and posts it with RSVP ${control()}s. Attendees get a reminder 15 minutes before it starts. Posts publicly in the server. With \`repeat\` it is posted again (fresh RSVPs, same time of day in the clan time zone) each time a round is over, until set_event_repeat or cancel_event stops it.`,
      inputSchema: {
        title: z.string().min(1).max(200),
        starts_at: z.string().describe('ISO-8601 time with zone (e.g. "2026-11-02T20:00:00Z") or relative like "2h", "1d 4h"'),
        ends_at: z.string().optional().describe('Optional end: a length after the start ("2h", "90m") or a time like starts_at ("2026-11-02T22:00:00Z"). At most 30 days long.'),
        description: z.string().max(2000).optional(),
        channel_id: snowflake.optional().describe('Defaults to the configured announcements channel'),
        repeat: z.enum(REPEAT_NAMES).optional().describe('Post it again once it is over. Leave out for an event that happens once.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    tool(async ({ title, starts_at, ends_at, description, channel_id, repeat }) => {
      const startsAt = parseWhen(starts_at);
      if (startsAt === null) throw new UserError(`Could not parse starts_at "${starts_at}".`);
      const endsAt = ends_at ? parseEnd(ends_at, startsAt) : null;
      if (ends_at && endsAt === null) throw new UserError(`Could not parse ends_at "${ends_at}".`);
      const event = await createClanEvent(ctx, { title, description, startsAt, endsAt, createdBy: client.user!.id, channelId: channel_id, repeatDays: repeat ? REPEAT_BY_NAME[repeat] : null });
      return {
        id: event.id,
        title: event.title,
        startsAt: new Date(event.startsAt).toISOString(),
        endsAt: event.endsAt ? new Date(event.endsAt).toISOString() : null,
        repeats: repeatText(event.repeatDays) || null,
        link: messageLink(guildId, event.channelId!, event.messageId!),
      };
    }),
  );

  server.registerTool(
    'cancel_event',
    {
      title: 'Cancel clan event',
      description:
        'Marks a clan event as cancelled and updates its post. For a repeating event this cancels one round only (the next one is still posted when its time has passed); stop_series also ends the repetition.',
      inputSchema: { event_id: z.number().int().positive(), stop_series: z.boolean().optional().describe('Also stop a repeating event from being posted again') },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    tool(async ({ event_id, stop_series }) => {
      const e = await cancelClanEvent(ctx, event_id, { stopSeries: stop_series ?? false });
      return { id: e.id, title: e.title, cancelled: e.cancelled, repeats: repeatText(e.repeatDays) || null };
    }),
  );

  server.registerTool(
    'set_event_repeat',
    {
      title: 'Change how a clan event repeats',
      description:
        'Makes an existing clan event repeat, changes how often, or stops it ("never"). The change is made on the newest round of its series, which is the one returned; that post is redrawn. Nothing new is posted by this call: the next round follows once the current one is over.',
      inputSchema: { event_id: z.number().int().positive(), repeat: z.enum(['never', ...REPEAT_NAMES]) },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    tool(async ({ event_id, repeat }) => {
      const e = await setClanEventRepeat(ctx, event_id, repeat === 'never' ? null : REPEAT_BY_NAME[repeat]);
      return { id: e.id, title: e.title, startsAt: new Date(e.startsAt).toISOString(), repeats: repeatText(e.repeatDays) || null };
    }),
  );

  server.registerTool(
    'send_announcement',
    {
      title: 'Send clan announcement',
      description:
        'Posts an announcement embed in the clan server. @everyone/@here in the text will not ping; use ping_role_id to notify a role.',
      inputSchema: {
        message: z.string().min(1).max(4000).describe('Markdown body'),
        title: z.string().max(256).optional(),
        channel_id: snowflake.optional().describe('Defaults to the configured announcements channel'),
        ping_role_id: snowflake.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    tool(async ({ message, title, channel_id, ping_role_id }) => {
      const sent = await postAnnouncement(ctx, { message, title, channelId: channel_id, pingRoleId: ping_role_id });
      return { messageId: sent.id, channelId: sent.channelId, link: linkTo(sent) };
    }),
  );

  server.registerTool(
    'register_member',
    {
      title: 'Register clan member',
      description: 'Links a member of the server to their Warframe in-game name in the clan roster (adds or updates).',
      inputSchema: {
        user_id: snowflake,
        ign: z.string().min(1).max(32),
        mastery_rank: z.number().int().min(0).max(60).optional(),
        platform: z.enum(PLATFORMS).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    tool(async ({ user_id, ign, mastery_rank, platform: plays }) => {
      const guild = await client.guilds.fetch(guildId);
      const member = await guild.members.fetch(user_id).catch(() => null);
      if (!member) throw new UserError(`User ${user_id} is not in the clan server.`);
      try {
        return store.upsertMember({ guildId, userId: user_id, ign, masteryRank: mastery_rank ?? null, platform: plays ?? null });
      } catch (err) {
        throw new UserError((err as Error).message);
      }
    }),
  );

  server.registerTool(
    'remove_member',
    {
      title: 'Remove clan member',
      description: 'Removes a member from the clan roster (does not kick them from the server).',
      inputSchema: { user_id: snowflake },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    tool(async ({ user_id }) => ({ removed: store.removeMember(guildId, user_id) })),
  );

  registerAdminTools(server, ctx);
  registerInsightTools(server, ctx);
  registerRivenTools(server, ctx);
  registerCommunityTools(server, ctx);
  if (onFluxer()) registerFluxerInstanceTools(server, ctx);

  return server;
}
