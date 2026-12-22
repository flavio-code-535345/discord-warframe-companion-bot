import { isDeepStrictEqual } from 'node:util';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { UserError } from '../errors.js';
import { type AdminPermission, adminRequest } from '../fluxer/admin.js';
import { ADMIN_TRAIT, syncAdminTrait } from '../fluxer/admin-trait.js';
import { badgeOverview, giveBadge, setUpBadges, syncLevelBadges } from '../fluxer/badges.js';
import { levelingOn } from '../leveling/service.js';
import { platform } from '../platform.js';
import { READ_ONLY, snowflake, tool } from './util.js';

type Json = Record<string, unknown>;

/** Field names that hold a secret: those are typed into Fluxer's admin panel by the owner, never sent through Ordis. */
const SECRET = /secret|password|private_key|api_key|(^|_)token$/i;
/** How large a change may be, and how deep it may go. */
const MAX_CHANGE_CHARS = 20_000;
const MAX_DEPTH = 8;

const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);
/** A text from Fluxer, or null: cut to a length, so an odd answer can't flood the result. */
const text = (v: unknown, max = 200): string | null => (typeof v === 'string' && v ? (v.length > max ? `${v.slice(0, max - 1)}…` : v) : null);
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : []);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** name#0042, as Fluxer's app writes a person. */
const tagOf = (username: unknown, discriminator: unknown): string | null => {
  const name = text(username, 64);
  if (!name) return null;
  const d = Number(discriminator);
  return Number.isInteger(d) && d >= 0 && d <= 9999 ? `${name}#${String(d).padStart(4, '0')}` : name;
};
/** The part of an address after the @: enough to spot a throwaway domain, without the address itself. */
const emailDomain = (v: unknown): string | null => {
  const at = typeof v === 'string' ? v.lastIndexOf('@') : -1;
  return at >= 0 ? text((v as string).slice(at), 100) : null;
};

/** The leaves of a change with their paths (registration.mode). A list counts as one leaf. */
function leaves(value: unknown, path: string[] = []): { path: string[]; value: unknown }[] {
  if (path.length > MAX_DEPTH) throw new UserError('The change is nested too deeply.');
  if (isObject(value) && Object.keys(value).length > 0) return Object.entries(value).flatMap(([k, v]) => leaves(v, [...path, k]));
  return [{ path, value }];
}

/** The value at a path, looked up only in the object's own fields. */
function at(root: unknown, path: string[]): { found: boolean; value?: unknown } {
  let here = root;
  for (const k of path) {
    if (!isObject(here) || !Object.hasOwn(here, k)) return { found: false };
    here = here[k];
  }
  return { found: true, value: here };
}

/** The first field of a change that holds a secret, as a path. */
function secretIn(value: unknown, path: string[] = []): string | null {
  if (path.length > MAX_DEPTH) return null;
  if (Array.isArray(value)) {
    for (const v of value) {
      const found = secretIn(v, path);
      if (found) return found;
    }
    return null;
  }
  if (!isObject(value)) return null;
  for (const [k, v] of Object.entries(value)) {
    if (SECRET.test(k)) return [...path, k].join('.');
    const found = secretIn(v, [...path, k]);
    if (found) return found;
  }
  return null;
}

/** A sign-up that waits, without the address or the IP it came from. */
const signup = (p: Json) => ({
  userId: text(p.user_id, 32),
  tag: tagOf(p.username, p.discriminator),
  displayName: text(p.global_name, 64),
  emailDomain: emailDomain(p.email),
  requestedAt: text(p.requested_at, 40),
  invite: text(p.invite_code, 64),
  registrationLink: text(p.registration_url_id, 128),
});

/** A person as the tools show them: who they are and the state of their account, nothing private (no address, birthday, IP or place). */
const person = (u: Json) => ({
  id: text(u.id, 32),
  tag: tagOf(u.username, u.discriminator),
  displayName: text(u.global_name, 64),
  bot: u.bot === true,
  accountTier: typeof u.account_tier === 'string' || typeof u.account_tier === 'number' ? u.account_tier : null,
  emailVerified: typeof u.email_verified === 'boolean' ? u.email_verified : null,
  lastActiveAt: text(u.last_active_at, 40),
  tempBannedUntil: text(u.temp_banned_until, 40),
  pendingDeletionAt: text(u.pending_deletion_at, 40),
  traits: Array.isArray(u.traits) ? u.traits.filter((t): t is string => typeof t === 'string').slice(0, 20) : [],
});

/** Fluxer numbers a report's status and what it is about; its query and its changes take the words. */
const REPORT_STATUS = ['pending', 'resolved'];
const REPORT_TYPE = ['message', 'user', 'community'];
const nth = (names: string[], v: unknown): string | null => names[count(v) ?? -1] ?? null;

/** A report without what Fluxer keeps about the reporter (address, legal name, country). */
const report = (r: Json) => ({
  id: text(r.report_id, 32),
  reportedAt: text(r.reported_at, 40),
  status: nth(REPORT_STATUS, r.status),
  type: nth(REPORT_TYPE, r.report_type),
  category: text(r.category, 64),
  details: text(r.additional_info, 500),
  reported: {
    user: r.reported_user_id ? { id: text(r.reported_user_id, 32), tag: text(r.reported_user_tag, 80) } : null,
    community: r.reported_guild_id ? { id: text(r.reported_guild_id, 32), name: text(r.reported_guild_name, 100) } : null,
    channel: r.reported_channel_id ? { id: text(r.reported_channel_id, 32), name: text(r.reported_channel_name, 100) } : null,
    messageId: text(r.reported_message_id, 32),
  },
  reporter: text(r.reporter_tag, 80),
  resolvedAt: text(r.resolved_at, 40),
  publicComment: text(r.public_comment, 512),
  outcome: text(r.reporter_outcome, 40),
});

/** A size in bytes as people read it: 25 MiB. */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${Number.isInteger(value) ? value : value.toFixed(1)} ${units[unit]}`;
}

/**
 * Fluxer's limits as its admin API answers them (Limit Config in its admin panel): rules (`default`, `premium`, or one for people with a
 * trait or communities with a feature) with a number for each limit, the defaults of the premium model in use, and what each limit is
 * (label, unit, range, toggle).
 */
interface LimitAnswer extends Json {
  limit_config?: unknown;
  defaults?: unknown;
  metadata?: unknown;
  limit_keys?: unknown;
}
const rulesOf = (a: LimitAnswer): Json[] => (isObject(a.limit_config) ? list(a.limit_config.rules) : []);
const limitsOf = (rule: Json | undefined): Json => (rule && isObject(rule.limits) ? rule.limits : {});
const metaOf = (a: LimitAnswer, key: string): Json => (isObject(a.metadata) && isObject(a.metadata[key]) ? a.metadata[key] : {});
const keysOf = (a: LimitAnswer): string[] => (Array.isArray(a.limit_keys) ? a.limit_keys.filter((k): k is string => typeof k === 'string') : []);
/** Whom a rule is for, in words; empty for the rule for everyone. */
const audience = (filters: Json): string => {
  const traits = strings(filters.traits);
  const features = strings(filters.guildFeatures);
  return [traits.length ? `for the traits ${traits.join(', ')}` : '', features.length ? `for communities with ${features.join(', ')}` : ''].filter(Boolean).join(' and ');
};
const sameNames = (a: string[], b: string[]): boolean => a.length === b.length && b.every((x) => a.includes(x));
/** A value of a limit, with the size people read when it counts bytes. */
const amount = (meta: Json, value: unknown) => {
  const n = count(value);
  return { value: n, ...(meta.unit === 'bytes' && n !== null ? { size: sizeText(n) } : {}) };
};

/**
 * Tools for the Fluxer instance itself (its settings and limits, badges, sign-ups, people and reports), through its admin API with the admin key
 * (src/fluxer/admin.ts). Only on Fluxer; without a key each tool says how to make one.
 */
export function registerFluxerInstanceTools(server: McpServer, ctx: AppContext): void {
  const call = <T>(req: Parameters<typeof adminRequest>[1]) => adminRequest<T>(ctx.config.FLUXER_ADMIN_KEY, req);
  const needs = (...p: AdminPermission[]) => `Needs the admin key's permission ${p.join(' and ')}.`;
  const host = () => {
    try {
      return new URL(platform().webApp).host;
    } catch {
      return platform().webApp;
    }
  };
  const settings = () => call<Json>({ method: 'GET', route: '/admin/instance/config', needs: 'instance:config:view' });
  /** The parts of the settings that can be changed: the objects (and the notice, which may be null). */
  const parts = (config: Json) => Object.keys(config).filter((k) => k !== 'warnings' && (isObject(config[k]) || config[k] === null));
  const waiting = async () =>
    list((await call<Json>({ method: 'GET', route: '/admin/instance/pending-registrations', needs: 'registration:review' })).pending_registrations);
  const limits = () => call<LimitAnswer>({ method: 'GET', route: '/admin/limit-config', needs: 'instance:limit_config:view' });
  const community = () => {
    const guild = ctx.client.guilds.cache.get(ctx.config.DISCORD_GUILD_ID);
    if (!guild) throw new UserError('Ordis is not in the community yet.');
    return guild;
  };
  const nameOf = (id: string): string | null => ctx.client.guilds.cache.get(ctx.config.DISCORD_GUILD_ID)?.members.cache.get(id)?.displayName ?? null;

  server.registerTool(
    'get_fluxer_instance',
    {
      title: 'Fluxer instance settings',
      description: `The settings of the Fluxer instance itself (${host()}): sign-up mode, single community, direct messages, services, media and the rest, as its admin panel shows them. Secrets show only as *_set. ${needs('instance:config:view')}`,
      inputSchema: {
        sections: z.array(z.string().regex(/^[a-z_]{1,40}$/)).max(30).optional().describe('Only these parts, e.g. ["registration", "policy"]; all when left out'),
      },
      annotations: READ_ONLY,
    },
    tool(async ({ sections }) => {
      const config = await settings();
      const names = Object.keys(config).filter((k) => k !== 'warnings');
      const unknown = (sections ?? []).filter((s) => !Object.hasOwn(config, s) || s === 'warnings');
      if (unknown.length) throw new UserError(`No such part of the settings: ${unknown.join(', ')}. There are: ${names.join(', ')}.`);
      const shown = sections?.length ? sections : names;
      return { instance: host(), sections: names, settings: Object.fromEntries(shown.map((s) => [s, config[s]])) };
    }),
  );

  server.registerTool(
    'update_fluxer_instance',
    {
      title: 'Change the Fluxer instance settings',
      description:
        `Changes settings of the Fluxer instance itself, for everyone on it. Read them first with get_fluxer_instance and send only what changes, in the same parts and names: {"registration": {"mode": "approval"}}; fields left out stay as they are. Secrets (passwords, client secrets, API keys) are refused: the owner types those into Fluxer's admin panel. Tell the user exactly what will change and get their OK, then call with confirm: true. The answer shows the changed parts as Fluxer now has them, its warnings, and in notReflected any field that does not read back as sent. ${needs('instance:config:view', 'instance:config:update')}`,
      inputSchema: {
        changes: z.record(z.string(), z.unknown()).describe('The parts to change, each an object with the fields to set'),
        confirm: z.literal(true),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    tool(async ({ changes }) => {
      const names = Object.keys(changes);
      if (!names.length) throw new UserError('Nothing to change: give at least one part with the fields to set.');
      if (JSON.stringify(changes).length > MAX_CHANGE_CHARS) throw new UserError('The change is too large: send fewer settings at once.');
      const secret = secretIn(changes);
      if (secret) throw new UserError(`${secret} is a secret: the owner sets it in Fluxer's admin panel. Leave it out of the change.`);
      const all = leaves(changes);
      const before = await settings();
      const known = parts(before);
      const unknown = names.filter((n) => !known.includes(n));
      if (unknown.length) throw new UserError(`No part of the settings that can be changed is called ${unknown.join(', ')}. There are: ${known.join(', ')}.`);
      const after = await call<Json>({ method: 'PATCH', route: '/admin/instance/config', body: changes, needs: 'instance:config:update' });
      const notReflected = all
        .filter(({ path, value }) => {
          const now = at(after, path);
          return !now.found || !isDeepStrictEqual(now.value, value);
        })
        .map(({ path }) => path.join('.'));
      return {
        changed: names,
        now: Object.fromEntries(names.map((n) => [n, after[n] ?? null])),
        warnings: Array.isArray(after.warnings) ? after.warnings.filter((w): w is string => typeof w === 'string').slice(0, 20) : [],
        ...(notReflected.length
          ? {
              notReflected,
              note: 'These fields do not read back as they were sent: Fluxer may keep them in another form (an empty text as null, a list sorted), or it does not know them and left them out. Check with get_fluxer_instance.',
            }
          : {}),
      };
    }),
  );

  server.registerTool(
    'get_fluxer_limits',
    {
      title: 'Fluxer instance limits',
      description: `The limits of the Fluxer instance (${host()}), as Limit Config in its admin panel shows them: the largest upload, message length, emojis, screen sharing and the rest, for each rule. In the premium model "everyone" (policy.premium_mode, get_fluxer_instance) the rule "default" is for everyone; in "mirror", "default" is for people without premium and "premium" for people with it. Sizes are in bytes (with the size people read beside them); fluxerDefault shows Fluxer's own value where it differs. ${needs('instance:limit_config:view')}`,
      inputSchema: {
        keys: z.array(z.string().regex(/^[a-z_]{1,60}$/)).max(80).optional().describe('Only these limits, e.g. ["max_attachment_file_size"], with what each one is; all when left out'),
      },
      annotations: READ_ONLY,
    },
    tool(async ({ keys }) => {
      const answer = await limits();
      const known = keysOf(answer);
      const unknown = (keys ?? []).filter((k) => !known.includes(k));
      if (unknown.length) throw new UserError(`No such limit: ${unknown.join(', ')}. Without keys, get_fluxer_limits lists them all.`);
      const wanted = keys?.length ? keys : known;
      const defaults = isObject(answer.defaults) ? answer.defaults : {};
      return {
        instance: host(),
        rules: rulesOf(answer).map((rule) => {
          const id = text(rule.id, 64) ?? '?';
          const own = limitsOf(rule);
          const fluxer = isObject(defaults[id]) ? defaults[id] : {};
          const shown = wanted.filter((k) => Object.hasOwn(own, k)).map((k) => {
            const meta = metaOf(answer, k);
            const differs = count(fluxer[k]) !== null && count(fluxer[k]) !== count(own[k]);
            return [
              k,
              {
                ...amount(meta, own[k]),
                label: text(meta.label, 80),
                ...(meta.isToggle === true ? { toggle: true } : {}),
                ...(keys?.length ? { description: text(meta.description, 400) } : {}),
                ...(differs ? { fluxerDefault: amount(meta, fluxer[k]) } : {}),
              },
            ];
          });
          return { id, ...(isObject(rule.filters) ? { filters: rule.filters } : {}), limits: Object.fromEntries(shown) };
        }),
      };
    }),
  );

  server.registerTool(
    'update_fluxer_limits',
    {
      title: 'Change the Fluxer instance limits',
      description: `Changes limits of the Fluxer instance for everyone a rule covers, e.g. {"max_attachment_file_size": 26214400} in the rule "default" (sizes in bytes: 25 MiB = 26214400; a toggle is 0 or 1). Read them first with get_fluxer_limits. A limit changed here keeps its value when the premium model changes. A bot gets the lower of max_attachment_file_size and max_bot_attachment_file_size. A rule that doesn't exist yet is added: with traits for the people who have them, with community_features for what happens inside a community that has them (never in DMs). Such a rule can only raise a limit above the default rule (Fluxer takes the higher value), so to give some people or places more than the rest, lower the default and add a rule. A new rule also names the limits the default rule holds below Fluxer's own values, with the same numbers (sameAsDefault), because Fluxer's app would otherwise offer what its server refuses. Ordis keeps the trait "${ADMIN_TRAIT}" on the community's admins (sync_fluxer_admin_trait). Tell the user exactly what will change and get their OK, then call with confirm: true. ${needs('instance:limit_config:view', 'instance:limit_config:update')}`,
      inputSchema: {
        rule: z.string().min(1).max(64).optional().describe('The rule to change; "default" when left out'),
        changes: z.record(z.string().regex(/^[a-z_]{1,60}$/), z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)).describe('The limits to set, by name, with their new values'),
        traits: z
          .array(z.string().regex(/^[a-z0-9_.:-]{1,64}$/))
          .min(1)
          .max(5)
          .optional()
          .describe(`Only to add a rule: the traits a person needs for it, e.g. ["${ADMIN_TRAIT}"]`),
        community_features: z
          .array(z.string().regex(/^[A-Z0-9_]{1,64}$/))
          .min(1)
          .max(5)
          .optional()
          .describe('Only to add a rule: the features a community needs for it, e.g. ["BANNER"], which Fluxer gives every community and its staff cannot take away'),
        confirm: z.literal(true),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    tool(async ({ rule, changes, traits, community_features: features }) => {
      const ruleId = rule ?? 'default';
      const names = Object.keys(changes);
      if (!names.length) throw new UserError('Nothing to change: give at least one limit with its new value.');
      if (names.length > 30) throw new UserError('Too many limits at once: change at most 30 in one call.');
      const answer = await limits();
      const known = keysOf(answer);
      const unknown = names.filter((k) => !known.includes(k));
      if (unknown.length) throw new UserError(`No such limit: ${unknown.join(', ')}. get_fluxer_limits lists them.`);
      for (const k of names) {
        const meta = metaOf(answer, k);
        const value = changes[k]!;
        if (meta.isToggle === true && value !== 0 && value !== 1) throw new UserError(`${k} is a toggle: 0 (off) or 1 (on).`);
        const min = count(meta.min) ?? 0;
        const max = count(meta.max);
        if (value < min || (max !== null && value > max)) throw new UserError(`${k} goes from ${min} to ${max ?? 'any number'}${meta.unit === 'bytes' ? ' bytes' : ''}.`);
      }
      // Fluxer takes the limits back only as the whole list: every rule goes back as it was, in the form its schema gives a rule
      // (id, filters, limits; what the answer adds, like modifiedFields, stays out), with the changes in the one asked for. Fluxer
      // stores only the limits that differ from its own defaults, so sending the others back marks none of them as changed.
      const rules: { id: unknown; filters?: Json; limits: Json }[] = rulesOf(answer).map((r) => ({
        id: r.id,
        ...(isObject(r.filters) ? { filters: structuredClone(r.filters) } : {}),
        limits: { ...limitsOf(r) },
      }));
      const definitions = isObject(answer.limit_config) ? strings(answer.limit_config.traitDefinitions) : [];
      let target = rules.find((r) => r.id === ruleId);
      const created = !target;
      let sameAsDefault: string[] = [];
      if (!target) {
        const ids = rules.map((r) => text(r.id, 64)).filter(Boolean);
        if (!traits && !features) {
          throw new UserError(
            `No rule is called ${ruleId}. There are: ${ids.join(', ') || 'none'}. To add one, say whom it is for: traits (people who have them) or community_features (inside a community, never in DMs).`,
          );
        }
        if (!/^[a-z0-9_-]{1,64}$/.test(ruleId)) throw new UserError('A new rule needs a name of lowercase letters, digits, _ and -, e.g. "admins".');
        // In the premium model "everyone" Fluxer drops every rule for the trait premium without a word.
        if (traits?.includes('premium')) throw new UserError('Fluxer drops a rule for the trait premium in the premium model "everyone": pick another trait.');
        if (features) {
          // Newer versions of Fluxer add STAGE_CHANNELS only to what they tell the apps: on the server a rule for it would never count.
          const has = community().features.map(String).filter((f) => f !== 'STAGE_CHANNELS');
          const missing = features.filter((f) => !has.includes(f));
          if (missing.length) throw new UserError(`The community doesn't have ${missing.join(', ')}, so the rule would never count. It has: ${has.join(', ') || 'none'}.`);
        }
        // Fluxer's app takes its built-in value for every limit a rule leaves out, and would offer files its server then refuses. So the
        // rule names what the default rule holds below Fluxer's own values, with the same numbers: on the server that changes nothing.
        const everyone = limitsOf(rules.find((r) => r.id === 'default'));
        const own = isObject(answer.defaults) && isObject(answer.defaults.default) ? answer.defaults.default : {};
        sameAsDefault = known.filter((k) => {
          const held = count(everyone[k]);
          const normal = count(own[k]);
          return !Object.hasOwn(changes, k) && held !== null && normal !== null && held < normal;
        });
        target = {
          id: ruleId,
          filters: { ...(traits ? { traits: [...traits] } : {}), ...(features ? { guildFeatures: [...features] } : {}) },
          limits: Object.fromEntries(sameAsDefault.map((k) => [k, everyone[k]])),
        };
        rules.push(target);
        for (const t of traits ?? []) if (!definitions.includes(t)) definitions.push(t);
      } else if (traits || features) {
        const filters = target.filters ?? {};
        if ((traits && !sameNames(strings(filters.traits), traits)) || (features && !sameNames(strings(filters.guildFeatures), features))) {
          const whom = audience(filters);
          throw new UserError(`The rule ${ruleId} is already there${whom ? `, ${whom}` : ''}: leave traits and community_features out to change its limits.`);
        }
      }
      const before = target.limits;
      target.limits = { ...before, ...changes };
      const after = await call<LimitAnswer>({
        method: 'PUT',
        route: '/admin/limit-config',
        body: { limit_config: { traitDefinitions: definitions, rules } },
        needs: 'instance:limit_config:update',
      });
      const now = limitsOf(rulesOf(after).find((r) => r.id === ruleId));
      const notReflected = names.filter((k) => now[k] !== changes[k]);
      return {
        rule: ruleId,
        ...(created ? { created: true, ...(traits ? { traits } : {}), ...(features ? { communityFeatures: features } : {}) } : {}),
        changed: Object.fromEntries(
          names.map((k) => {
            const meta = metaOf(answer, k);
            return [k, { label: text(meta.label, 80), before: amount(meta, before[k]), now: amount(meta, now[k]) }];
          }),
        ),
        ...(sameAsDefault.length ? { sameAsDefault } : {}),
        ...(notReflected.length ? { notReflected, note: 'These limits do not read back as they were sent: check with get_fluxer_limits.' } : {}),
      };
    }),
  );

  server.registerTool(
    'sync_fluxer_admin_trait',
    {
      title: "Give the community's admins their trait now",
      description: `Ordis keeps the trait "${ADMIN_TRAIT}" on exactly the community's admins (the members whose roles give Administrator, the owner and Ordis himself) once a limit rule of the instance uses that trait: the fluxer-admin-trait job does it every 10 minutes, this does it now and says who got it and who lost it. With the default rule at 0 files (max_attachments_per_message, max_attachment_file_size) and a rule for this trait at the normal values, only the admins may upload, in DMs too. ${needs('instance:limit_config:view', 'user:lookup', 'user:update:traits')}`,
      inputSchema: { confirm: z.literal(true) },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    tool(async () => {
      const result = await syncAdminTrait(ctx, community());
      if (!result.rule) {
        return {
          trait: ADMIN_TRAIT,
          ruleExists: false,
          note: `No limit rule uses the trait ${ADMIN_TRAIT}, so Ordis leaves it alone. Add one with update_fluxer_limits (a new rule with traits ["${ADMIN_TRAIT}"]).`,
        };
      }
      const who = (id: string) => ({ id, name: nameOf(id) });
      return { trait: ADMIN_TRAIT, ruleExists: true, admins: result.admins.map(who), added: result.added.map(who), removed: result.removed.map(who) };
    }),
  );

  server.registerTool(
    'get_fluxer_badges',
    {
      title: 'Badges on the Fluxer instance',
      description: `The badges people can wear on their profile on the Fluxer instance (${host()}), with the members who wear each. The clan has a set of its own: a badge for each level role, which Ordis gives by level, and awards the staff give by hand (give_fluxer_badge); "missing" names the ones of the set that are not on the instance. ${needs('badge:list', 'user:lookup')}`,
      inputSchema: {},
      annotations: READ_ONLY,
    },
    tool(async () => {
      const { badges, missing } = await badgeOverview(ctx, community());
      return {
        instance: host(),
        badges: badges.map((b) => ({
          id: b.id,
          name: b.name,
          description: b.description,
          given: b.ours?.level ? `by level, from ${b.ours.level}` : 'by hand',
          wornBy: b.wornBy.slice(0, 50).map((id) => nameOf(id) ?? id),
          ...(b.wornBy.length > 50 ? { andMore: b.wornBy.length - 50 } : {}),
        })),
        missing,
        ...(missing.length ? { note: 'set_up_fluxer_badges makes the missing ones.' } : {}),
        ...(levelingOn(ctx) ? {} : { leveling: 'off, so Ordis gives no level badges' }),
      };
    }),
  );

  server.registerTool(
    'set_up_fluxer_badges',
    {
      title: "Put the clan's badges on the Fluxer instance",
      description: `Makes the badges of the clan's set that are missing on the Fluxer instance (one for each level role, and awards for the staff to give by hand; a badge of the same name that is already there is used instead of making a second) and gives every member the badge of the highest level they reached. Ordis keeps that up from then on: at every level-up, and once an hour for whatever was missed. Badges given by hand stay as they are. It stops when the level badges are deleted in Fluxer's admin panel. With update: true the ones that are there get the set's name, description and picture again, for new artwork. Everyone on the instance sees the badges: get the user's OK, then call with confirm: true. ${needs('badge:list', 'badge:create', 'user:lookup', 'user:update:badges')} With update also badge:update.`,
      inputSchema: {
        update: z.boolean().optional().describe("Also set the name, description and picture of the set's badges that are there already"),
        confirm: z.literal(true),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    tool(async ({ update }) => {
      const guild = community();
      const done = await setUpBadges(ctx, update === true);
      // The badges are made by now, so a failure here is told beside them instead of replacing them.
      const levelBadges = !levelingOn(ctx)
        ? 'Leveling is off, so nobody was given one.'
        : await syncLevelBadges(ctx, guild).then(
            (given) => given.map(({ userId, badge }) => ({ userId, name: nameOf(userId), ...(badge ? { given: badge } : { takenAway: true }) })),
            (err: Error) => `Not finished, Ordis tries again within the hour: ${err.message}`,
          );
      return { created: done.created, alreadyThere: done.found, ...(update ? { updated: done.updated } : {}), levelBadges };
    }),
  );

  server.registerTool(
    'give_fluxer_badge',
    {
      title: 'Give somebody a badge',
      description: `Gives a person on the Fluxer instance one of its badges, by its name or ID (get_fluxer_badges lists them), or takes it away with take: true. Their other badges stay. The level badges are refused: Ordis gives those by level (set_member_level). Everyone sees it on their profile: confirm who gets what first. ${needs('badge:list', 'user:lookup', 'user:update:badges')}`,
      inputSchema: { user_id: snowflake, badge: z.string().trim().min(1).max(64).describe('The name of the badge, e.g. "Founder", or its ID'), take: z.boolean().optional().describe('Take the badge away instead') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    tool(async ({ user_id, badge: which, take }) => {
      const { badge, changed } = await giveBadge(ctx, user_id, which, take === true);
      return { userId: user_id, name: nameOf(user_id), badge: badge.name, result: take ? (changed ? 'taken away' : 'did not have it') : changed ? 'given' : 'already had it' };
    }),
  );

  server.registerTool(
    'list_fluxer_signups',
    {
      title: 'Sign-ups waiting for approval',
      description: `The accounts made on the Fluxer instance that wait for an admin to approve them (only when the sign-up mode is "approval"), with the domain of their e-mail address but not the address. ${needs('registration:review')}`,
      inputSchema: {},
      annotations: READ_ONLY,
    },
    tool(async () => {
      const shown = (await waiting()).slice(0, 100).map(signup);
      return shown.length ? { waiting: shown } : { waiting: [], note: 'Nobody waits. Sign-ups wait for approval only while registration.mode is "approval" (get_fluxer_instance).' };
    }),
  );

  server.registerTool(
    'review_fluxer_signup',
    {
      title: 'Approve or reject a sign-up',
      description: `Approves a sign-up that waits on the Fluxer instance (the account may then sign in and joins the community), or rejects it (the account is blocked from signing in: get the user to confirm, then call with confirm: true). Only accounts listed by list_fluxer_signups are accepted. ${needs('registration:review')}`,
      inputSchema: { user_id: snowflake, decision: z.enum(['approve', 'reject']), confirm: z.boolean().optional() },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    tool(async ({ user_id, decision, confirm }) => {
      if (decision === 'reject' && confirm !== true) throw new UserError('Rejecting blocks that account from signing in: get the user to confirm, then call again with confirm: true.');
      // Fluxer would decide about any account it is given, also one that signed up long ago: only the ones that wait are let through.
      if (!(await waiting()).some((p) => p.user_id === user_id)) throw new UserError('No sign-up of that account waits for a decision: list_fluxer_signups shows the ones that do.');
      const status = decision === 'approve' ? 'approved' : 'rejected';
      const left = await call<Json>({ method: 'PATCH', route: `/admin/instance/pending-registrations/${user_id}`, body: { status }, needs: 'registration:review' });
      return { userId: user_id, decision: status, stillWaiting: list(left.pending_registrations).length };
    }),
  );

  server.registerTool(
    'find_fluxer_user',
    {
      title: 'Find a person on the Fluxer instance',
      description: `Looks people up on the Fluxer instance by a name or part of it, a name#1234 tag or a user ID (at most 10): ID, tag, display name, account tier, whether the e-mail address is confirmed, last activity, a temporary ban or a pending deletion. No address, birthday or IP. ${needs('user:lookup')}`,
      inputSchema: { query: z.string().trim().min(1).max(100).describe('A name (part of it is enough), a name#1234 tag or a user ID') },
      annotations: READ_ONLY,
    },
    tool(async ({ query }) => {
      if (query.includes('@')) throw new UserError('Look people up by name, name#1234 tag or user ID: Ordis does not search by e-mail address.');
      const exact = /^\d{15,22}$/.test(query) || /#\d{1,4}$/.test(query);
      const found = await call<Json | null>({ method: 'GET', route: '/admin/users', query: exact ? { resolve: query, limit: 10 } : { q: query, limit: 10 }, needs: 'user:lookup', missingIsNull: true });
      const users = list(found?.users).slice(0, 10).map(person);
      return { total: count(found?.total) ?? users.length, users };
    }),
  );

  server.registerTool(
    'list_fluxer_reports',
    {
      title: 'Reports on the Fluxer instance',
      description: `The reports people sent on the Fluxer instance, newest first: what and who was reported, the category and the reporter's words, without what Fluxer keeps about the reporter. ${needs('report:view')}`,
      inputSchema: {
        status: z.enum(['pending', 'resolved']).optional().describe('pending (the default): waiting for a decision; resolved: decided'),
        limit: z.number().int().min(1).max(50).optional().describe('How many (default 20)'),
      },
      annotations: READ_ONLY,
    },
    tool(async ({ status, limit }) => {
      const found = await call<Json>({
        method: 'GET',
        route: '/admin/reports',
        query: { status: status ?? 'pending', limit: limit ?? 20, sort_by: 'reported_at', sort_order: 'desc' },
        needs: 'report:view',
      });
      const reports = list(found.reports).slice(0, limit ?? 20).map(report);
      return { total: count(found.total) ?? reports.length, reports };
    }),
  );

  server.registerTool(
    'resolve_fluxer_report',
    {
      title: 'Resolve a report',
      description: `Resolves a report on the Fluxer instance. resolution: actioned (needs an outcome: removed, warned, restricted or action_taken), no_violation, or duplicate (needs duplicate_of). The reporter is told in any case; public_comment goes into that notice unless notify_reporter is false. Agree on it with the user first. This only records the decision: removing a message or banning someone is done with the other tools. ${needs('report:resolve')}`,
      inputSchema: {
        report_id: snowflake,
        resolution: z.enum(['actioned', 'no_violation', 'duplicate']),
        outcome: z.enum(['removed', 'warned', 'restricted', 'action_taken', 'no_violation', 'support_offered']).optional(),
        public_comment: z.string().max(512).optional(),
        notify_reporter: z.boolean().optional(),
        duplicate_of: snowflake.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    tool(async ({ report_id, resolution, outcome, public_comment, notify_reporter, duplicate_of }) => {
      if (resolution === 'actioned' && (!outcome || outcome === 'no_violation' || outcome === 'support_offered')) {
        throw new UserError('An actioned report needs the outcome: removed, warned, restricted or action_taken.');
      }
      if (resolution === 'duplicate' && !duplicate_of) throw new UserError('A duplicate needs duplicate_of: the report it repeats.');
      if (resolution !== 'duplicate' && duplicate_of) throw new UserError('duplicate_of only goes with the resolution duplicate.');
      const body = {
        status: 'resolved',
        resolution,
        ...(outcome ? { outcome } : {}),
        ...(public_comment !== undefined ? { public_comment } : {}),
        ...(notify_reporter !== undefined ? { notify_reporter } : {}),
        ...(duplicate_of ? { duplicate_of } : {}),
      };
      const done = await call<Json>({ method: 'PATCH', route: `/admin/reports/${report_id}`, body, needs: 'report:resolve' });
      return { reportId: text(done.report_id, 32) ?? report_id, status: nth(REPORT_STATUS, done.status), resolvedAt: text(done.resolved_at, 40), publicComment: text(done.public_comment, 512) };
    }),
  );
}
