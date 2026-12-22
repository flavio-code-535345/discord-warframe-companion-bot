import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Guild } from 'discord.js';
import type { AppContext } from '../context.js';
import { UserError } from '../errors.js';
import { levelOf } from '../leveling/xp.js';
import { onFluxer } from '../platform.js';
import { MissingAdminPermission, adminRequest, adminUsers } from './admin.js';
import { loadMembers } from './members.js';

/**
 * The clan's badges on people's profiles, on a Fluxer of your own (its custom badges; a Discord server has none to give). Their pictures
 * are in assets/badges: one badge for each level role, which Ordis hands out, and awards the staff give by hand. `setUpBadges` makes them
 * on the instance, only when somebody asks for it (the MCP tool set_up_fluxer_badges). From then on every member wears the badge of the
 * highest level they reached and no other level badge: at once when the level changes, and the `fluxer-level-badges` job makes up for
 * whatever was missed. All other badges of a person stay as they are.
 */
export interface ClanBadge {
  /** The name of its picture in assets/badges; its ID on the instance is saved under this. */
  key: string;
  /** What a message calls it: Oracle, Founder. */
  title: string;
  /** Its name on the instance: Level 35 · Oracle, Founder. */
  name: string;
  description: string;
  /** The level it is for; an award has none. */
  level: number | null;
}

/** A badge as the instance has it. */
export interface Badge {
  id: string;
  name: string;
  description: string | null;
  /** What a click on it opens. */
  href: string | null;
}

/** The levels of the clan's "Level N+" roles. */
const LEVELS: [level: number, title: string][] = [
  [1, 'Initiate'],
  [5, 'Scout'],
  [10, 'Hunter'],
  [15, 'Vanguard'],
  [20, 'Warden'],
  [25, 'Blademaster'],
  [30, 'Voidwalker'],
  [35, 'Oracle'],
  [40, 'Ascendant'],
  [45, 'Archon'],
  [50, 'Eclipse'],
  [55, 'Sovereign'],
  [60, 'Eternal'],
];
const AWARDS: [title: string, description: string][] = [
  ['Founder', 'Was there when the clan began.'],
  ['Clan Staff', 'Keeps the clan running.'],
  ['Pioneer', 'Joined in the first days of our own server.'],
  ['Veteran', 'A clan member for a year or more.'],
  ['Event Champion', 'Won a clan event.'],
  ['Squad Leader', 'Regularly hosts squads for the clan.'],
  ['Mentor', 'Helps new Tenno find their way.'],
  ['Dojo Researcher', "Lent a hand with the clan's dojo research."],
  ['Dojo Architect', 'Helped build and decorate the dojo.'],
  ['Relic Hunter', 'Cracks relics with the clan.'],
  ['Riven Master', 'Knows rivens inside out.'],
  ['Arbiter', 'Holds out in Arbitrations.'],
  ['Trader', 'Fair deals and honest price checks.'],
  ['Benefactor', 'Supports the clan with donations.'],
];
/** Fluxer takes a description of at most 256 characters, and the clan's name can be any length. */
const MAX_DESCRIPTION = 256;

/** The whole set, in the order the badges are made and shown: the levels from the lowest up, then the awards. */
export const clanBadges = (clan: string): ClanBadge[] => [
  ...LEVELS.map(([level, title]) => ({
    key: `level-${String(level).padStart(2, '0')}-${title.toLowerCase()}`,
    title,
    name: `Level ${level} · ${title}`,
    description: `Reached level ${level} in ${clan}.`.slice(0, MAX_DESCRIPTION),
    level,
  })),
  ...AWARDS.map(([title, description]) => ({ key: title.toLowerCase().replaceAll(' ', '-'), title, name: title, description, level: null })),
];

export const badgePicture = (badge: Pick<ClanBadge, 'key'>): string => fileURLToPath(new URL(`../../assets/badges/${badge.key}.webp`, import.meta.url));

type Json = Record<string, any>;

/** The IDs of the clan's badges on the instance by their key: the ones Ordis made, or found there under the same name. */
const IDS_META = 'fluxer_badges';
/** Fluxer lists at most 200 badges at once, and takes at most 100 IDs in one question. */
const PAGE = 200;
const MAX_IDS = 100;

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const textOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function savedIds(ctx: AppContext): Record<string, string> {
  try {
    return JSON.parse(ctx.store.getMeta(IDS_META) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

/** The badges for people that exist on the instance, in the order they are shown: all of them, or those of `ids`. */
async function badgesThere(ctx: AppContext, ids?: readonly string[]): Promise<Badge[]> {
  const found: Badge[] = [];
  const read = async (query: Record<string, string | number>): Promise<string | null> => {
    const page = await adminRequest<Json | null>(ctx.config.FLUXER_ADMIN_KEY, { method: 'GET', route: '/admin/badges', query: { type: 'user', ...query }, needs: 'badge:list' });
    for (const b of Array.isArray(page?.badges) ? (page.badges as Json[]) : []) {
      if (typeof b?.id === 'string') found.push({ id: b.id, name: textOrNull(b.name) ?? '?', description: textOrNull(b.description), href: textOrNull(b.href) });
    }
    return textOrNull(page?.next);
  };
  if (ids) {
    for (let i = 0; i < ids.length; i += MAX_IDS) await read({ ids: ids.slice(i, i + MAX_IDS).join(',') });
    return found;
  }
  let next = await read({ limit: PAGE });
  // Far more pages than an instance has badges, so an odd answer can't keep this going forever.
  for (let page = 1; next && page < 50; page++) next = await read({ limit: PAGE, after: next });
  return found;
}

/** The level badges Ordis knows on this instance, the lowest first. Empty on Discord, without an admin key, and until the badges are set up. */
function levelBadges(ctx: AppContext): { badge: ClanBadge; id: string }[] {
  if (!onFluxer() || !ctx.config.FLUXER_ADMIN_KEY) return [];
  const ids = savedIds(ctx);
  return clanBadges(ctx.config.CLAN_NAME).flatMap((badge) => (badge.level !== null && ids[badge.key] ? [{ badge, id: ids[badge.key]! }] : []));
}

/** The ID of the badge a level earns: the highest at or below it that still exists. */
const earned = (ours: ReturnType<typeof levelBadges>, there: ReadonlySet<string>, level: number): string | undefined =>
  ours.findLast((o) => there.has(o.id) && o.badge.level! <= level)?.id;

/**
 * Changes the badges of one person; null when there is no such account. Fluxer replaces the whole list, so it is read right before it is
 * written. A badge that was deleted stays in the lists of the people who wore it, and Fluxer refuses a list that names it: only the ones
 * that still exist, of theirs and of `about`, are handed to `next` and sent back.
 */
async function changeBadges(
  ctx: AppContext,
  userId: string,
  about: readonly string[],
  next: (worn: string[], there: ReadonlySet<string>) => string[],
): Promise<{ before: string[]; after: string[] } | null> {
  const key = ctx.config.FLUXER_ADMIN_KEY;
  const [user] = await adminUsers(key, [userId]);
  if (!user) return null;
  const listed = strings(user.badge_ids);
  const there = new Set((await badgesThere(ctx, [...new Set([...listed, ...about])])).map((b) => b.id));
  const before = listed.filter((id) => there.has(id));
  const after = next(before, there);
  if (after.length !== before.length || after.some((id) => !before.includes(id))) {
    await adminRequest(key, { method: 'PATCH', route: `/admin/users/${userId}/badges`, body: { badge_ids: after }, needs: 'user:update:badges' });
  }
  return { before, after };
}

/** Puts the badge of this level on somebody and takes their other level badges. Returns the badge when it is new to them. */
async function giveLevelBadge(ctx: AppContext, userId: string, level: number): Promise<ClanBadge | null> {
  const ours = levelBadges(ctx);
  const ids = ours.map((o) => o.id);
  const done = await changeBadges(ctx, userId, ids, (worn, there) => {
    const mine = earned(ours, there, level);
    return [...worn.filter((id) => !ids.includes(id)), ...(mine ? [mine] : [])];
  });
  const fresh = done?.after.find((id) => !done.before.includes(id));
  return ours.find((o) => o.id === fresh)?.badge ?? null;
}

/**
 * For a level that just changed (`before`: the level it was, when that is known). Returns the title of the badge somebody got new. A
 * failure is only logged: it must not cost anyone the role or the announcement, and the job makes up for it.
 */
export async function levelBadge(ctx: AppContext, userId: string, level: number, before?: number): Promise<string | null> {
  if (!levelBadges(ctx).length) return null;
  const title = (l: number) => LEVELS.findLast(([from]) => from <= l)?.[1];
  if (before !== undefined && title(before) === title(level)) return null;
  try {
    return (await giveLevelBadge(ctx, userId, level))?.title ?? null;
  } catch (err) {
    console.warn('[levels] could not change the badge:', (err as Error).message);
    return null;
  }
}

/** Gives every member the badge of their level, and says who got a change (null: a level badge was only taken away). */
export async function syncLevelBadges(ctx: AppContext, guild: Guild): Promise<{ userId: string; badge: string | null }[]> {
  const ours = levelBadges(ctx);
  if (!ours.length) return [];
  const there = new Set((await badgesThere(ctx, ours.map((o) => o.id))).map((b) => b.id));
  if (!there.size) return [];
  // The whole member list, not only who Ordis has seen. Who left keeps the badge: it says what they reached.
  const members = await loadMembers(guild);
  const changed: { userId: string; badge: string | null }[] = [];
  let failed: unknown;
  for (const user of await adminUsers(ctx.config.FLUXER_ADMIN_KEY, [...members.filter((m) => !m.user.bot).keys()])) {
    const level = levelOf(ctx.store.getMemberXp(guild.id, user.id)?.xp ?? 0);
    const mine = earned(ours, there, level);
    const worn = strings(user.badge_ids).filter((id) => there.has(id));
    if (worn.length === (mine ? 1 : 0) && worn[0] === mine) continue;
    try {
      changed.push({ userId: user.id, badge: (await giveLevelBadge(ctx, user.id, level))?.title ?? null });
    } catch (err) {
      // A right the key lacks fails for everybody; anything else must not keep the badge from the members after this one.
      if (err instanceof MissingAdminPermission) throw err;
      failed = err;
    }
  }
  if (failed) throw failed;
  return changed;
}

/** The `fluxer-level-badges` job. It has nothing to do until the badges are set up, and stops when they are deleted on the instance. */
export async function levelBadgesJob(ctx: AppContext): Promise<void> {
  const guild = ctx.client.guilds.cache.get(ctx.config.DISCORD_GUILD_ID);
  if (!guild) return;
  const changed = await syncLevelBadges(ctx, guild);
  if (changed.length) console.log(`[fluxer] level badges changed for ${changed.length} members`);
}

let settingUp = false;

/**
 * Makes the badges of the set that are missing on the instance. One that is there already, from an earlier run or made by hand under the
 * same name, is taken over instead of made twice; with `update` its name, description and picture are set again. What was done is saved
 * after each badge, so a run that stops halfway is finished by the next.
 */
export async function setUpBadges(ctx: AppContext, update = false): Promise<{ created: string[]; found: string[]; updated: string[] }> {
  if (settingUp) throw new UserError('The badges are being set up right now: try again in a minute.');
  settingUp = true;
  try {
    const key = ctx.config.FLUXER_ADMIN_KEY;
    const there = await badgesThere(ctx);
    const ids = savedIds(ctx);
    const done = { created: [] as string[], found: [] as string[], updated: [] as string[] };
    for (const badge of clanBadges(ctx.config.CLAN_NAME)) {
      const old = there.find((b) => b.id === ids[badge.key]) ?? there.find((b) => b.name === badge.name);
      const look = async () => ({ name: badge.name, description: badge.description, image: `data:image/webp;base64,${(await readFile(badgePicture(badge))).toString('base64')}` });
      if (!old) {
        const made = await adminRequest<Json | null>(key, { method: 'POST', route: '/admin/badges', body: { type: 'user', ...(await look()) }, needs: 'badge:create' });
        if (typeof made?.id !== 'string') throw new UserError(`Fluxer did not say which ID the badge ${badge.name} got.`);
        ids[badge.key] = made.id;
        done.created.push(badge.name);
      } else {
        ids[badge.key] = old.id;
        done.found.push(badge.name);
        if (update) {
          await adminRequest(key, { method: 'PATCH', route: `/admin/badges/${old.id}`, body: { ...(await look()), href: old.href }, needs: 'badge:update' });
          done.updated.push(badge.name);
        }
      }
      ctx.store.setMeta(IDS_META, JSON.stringify(ids));
    }
    return done;
  } finally {
    settingUp = false;
  }
}

/** Every badge for people on the instance with the members who wear it, and the ones of the clan's set that are missing. */
export async function badgeOverview(ctx: AppContext, guild: Guild): Promise<{ badges: (Badge & { ours: ClanBadge | null; wornBy: string[] })[]; missing: string[] }> {
  const there = await badgesThere(ctx);
  const members = await loadMembers(guild);
  const people = await adminUsers(ctx.config.FLUXER_ADMIN_KEY, [...members.filter((m) => !m.user.bot).keys()]);
  const ids = savedIds(ctx);
  const set = clanBadges(ctx.config.CLAN_NAME);
  return {
    badges: there.map((b) => ({ ...b, ours: set.find((s) => ids[s.key] === b.id) ?? null, wornBy: people.filter((p) => strings(p.badge_ids).includes(b.id)).map((p) => String(p.id)) })),
    missing: set.filter((s) => !there.some((b) => b.id === ids[s.key])).map((s) => s.name),
  };
}

/** Gives somebody a badge of the instance by its name or ID, or takes it away. The level badges are not given by hand: they follow the level. */
export async function giveBadge(ctx: AppContext, userId: string, which: string, take = false): Promise<{ badge: Badge; changed: boolean }> {
  const all = await badgesThere(ctx);
  const badge = all.find((b) => b.id === which) ?? all.find((b) => b.name.toLowerCase() === which.trim().toLowerCase());
  if (!badge) throw new UserError(`No badge is called ${which}. There are: ${all.map((b) => b.name).join(', ') || 'none yet'}.`);
  if (levelBadges(ctx).some((o) => o.id === badge.id)) throw new UserError(`${badge.name} is given by level: change the member's level instead.`);
  const done = await changeBadges(ctx, userId, [badge.id], (worn) => (take ? worn.filter((id) => id !== badge.id) : [...new Set([...worn, badge.id])]));
  if (!done) throw new UserError('No account on the instance has this ID.');
  return { badge, changed: done.before.includes(badge.id) === take };
}
