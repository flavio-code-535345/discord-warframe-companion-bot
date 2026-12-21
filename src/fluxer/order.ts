import { ChannelType } from 'discord.js';

/**
 * Moving channels and roles. Discord takes a list of position numbers and sorts by them. Fluxer sorts its own way: a channel is put
 * directly after a named neighbour, one move at a time, and roles are ranked by the numbers sent for the ones the bot may move.
 * These functions are pure: they take how things stand and the numbers Discord would get, and give what Fluxer has to be sent.
 */
export interface OrderedChannel {
  id: string;
  type: number;
  parent_id?: string | null;
  position?: number;
}

export interface ChannelPosition {
  id: string;
  position?: number | null;
  parent_id?: string | null;
  lock_permissions?: boolean | null;
}

export interface ChannelMove {
  id: string;
  parent_id: string | null;
  /** The channel it comes directly after, or null for the first place. */
  preceding_sibling_id: string | null;
  lock_permissions?: true;
}

/** The older ID first: IDs are plain numbers, so the shorter one is the smaller. */
const compareIds = (a: string, b: string): number => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/** Text, forum and announcement channels, then voice and stage, then categories: positions only count within one of these. */
const kind = (type: number): 0 | 1 | 2 => (type === ChannelType.GuildCategory ? 2 : type === ChannelType.GuildVoice || type === ChannelType.GuildStageVoice ? 1 : 0);

/** The indexes of a longest rising run in `list` (not necessarily next to each other): what can stay where it is. */
function risingRun(list: number[]): Set<number> {
  const ends: number[] = [];
  const before: number[] = [];
  list.forEach((value, i) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (list[ends[mid]!]! < value) low = mid + 1;
      else high = mid;
    }
    before[i] = low > 0 ? ends[low - 1]! : -1;
    ends[low] = i;
  });
  const run = new Set<number>();
  for (let i = ends.length ? ends[ends.length - 1]! : -1; i >= 0; i = before[i]!) run.add(i);
  return run;
}

/** The moves from one order of siblings to another: as few as possible, applied one after the other. What isn't in `standing` comes from elsewhere. */
function movesTo(standing: string[], target: string[], parent: string | null, locked: ReadonlySet<string> = new Set()): ChannelMove[] {
  const place = new Map(standing.map((id, i) => [id, i]));
  const known = target.filter((id) => place.has(id));
  const run = risingRun(known.map((id) => place.get(id)!));
  const stay = new Set(known.filter((_, i) => run.has(i)));
  return target.flatMap((id, i) => (stay.has(id) ? [] : [{ id, parent_id: parent, preceding_sibling_id: target[i - 1] ?? null, ...(locked.has(id) ? { lock_permissions: true as const } : {}) }]));
}

/** The moves that give the channels the order the position numbers ask for. */
export function channelMoves(channels: OrderedChannel[], positions: ChannelPosition[]): ChannelMove[] {
  const now = new Map(channels.map((c) => [c.id, { id: c.id, type: c.type, parent: c.parent_id ?? null, at: c.position ?? 0 }]));
  type Place = NonNullable<ReturnType<typeof now.get>>;
  const wanted = new Map([...now].map(([id, c]) => [id, { ...c }]));
  const locked = new Set<string>();
  const touched = new Set<string | null>();
  for (const p of positions) {
    const c = wanted.get(p.id);
    if (!c) continue;
    if (typeof p.position === 'number') c.at = p.position;
    if (p.parent_id !== undefined && c.type !== ChannelType.GuildCategory) {
      if (p.lock_permissions && p.parent_id && p.parent_id !== c.parent) locked.add(c.id);
      c.parent = p.parent_id;
    }
    touched.add(c.parent);
  }

  const moves: ChannelMove[] = [];
  const byPlace = (a: Place, b: Place) => a.at - b.at || compareIds(a.id, b.id);
  // The top level first: a category has to stand where it belongs before its channels are looked at.
  for (const parent of [...touched].sort((a, b) => Number(a !== null) - Number(b !== null))) {
    // Inside a category Fluxer keeps voice channels under the others; at the top everything is in one list.
    const standing = [...now.values()].filter((c) => c.parent === parent).sort((a, b) => (parent === null ? 0 : kind(a.type) - kind(b.type)) || byPlace(a, b));
    const groups: [Place[], Place[], Place[]] = [[], [], []];
    for (const c of [...wanted.values()].filter((w) => w.parent === parent).sort(byPlace)) groups[kind(c.type)].push(c);

    let slots: number[];
    if (parent === null) {
      // The numbers say nothing about text channels compared with categories, so each kind keeps the places it has now.
      slots = standing.filter((c) => wanted.get(c.id)!.parent === null).map((c) => kind(c.type));
      for (const k of [0, 1, 2] as const) {
        const more = Array<number>(groups[k].length - slots.filter((s) => s === k).length).fill(k);
        const last = slots.lastIndexOf(k);
        slots.splice(last >= 0 ? last + 1 : k === 2 ? slots.length : k === 1 ? slots.lastIndexOf(0) + 1 : 0, 0, ...more);
      }
    } else {
      slots = groups.flatMap((g, k) => g.map(() => k));
    }
    const target = slots.map((k) => groups[k as 0 | 1 | 2].shift()!.id);
    moves.push(...movesTo(standing.map((c) => c.id), target, parent, locked));
  }
  return moves;
}

/** Puts what `list` lacks of `order` next to the neighbour it has there: after the nearest one before it, else before the nearest one after it. */
function fillIn(list: string[], order: string[]): string[] {
  const out = [...list];
  order.forEach((id, i) => {
    if (out.includes(id)) return;
    const before = order.slice(0, i).findLast((x) => out.includes(x));
    const after = before === undefined ? order.slice(i + 1).find((x) => out.includes(x)) : undefined;
    out.splice(before !== undefined ? out.indexOf(before) + 1 : after !== undefined ? out.indexOf(after) : out.length, 0, id);
  });
  return out;
}

/**
 * The moves that bring back the order of a backup. `saved` are its channels with the IDs they have now and the positions they had then, on
 * `service`: Discord numbers every kind by itself and shows channels without a category above the categories, Fluxer has one list at the
 * top. With `created` only these are moved, next to the neighbours they had; without it all of them are, and a channel the backup doesn't
 * know stays next to its own.
 */
export function restoreMoves(channels: OrderedChannel[], saved: OrderedChannel[], service: 'discord' | 'fluxer', created: ReadonlySet<string> | null): ChannelMove[] {
  const types = new Map(channels.map((c) => [c.id, kind(c.type)]));
  const inOrder = (list: OrderedChannel[], parent: string | null, oneList: boolean) =>
    list
      .filter((c) => (c.parent_id ?? null) === parent)
      .sort((a, b) => (oneList ? 0 : kind(a.type) - kind(b.type)) || (a.position ?? 0) - (b.position ?? 0) || compareIds(a.id, b.id))
      .map((c) => c.id);
  const parents = new Set([null, ...saved.map((c) => c.parent_id ?? null)]);
  return [...parents].flatMap((parent) => {
    const standing = inOrder(channels, parent, parent === null);
    const wanted = inOrder(saved, parent, parent === null && service === 'fluxer').filter((id) => standing.includes(id));
    const target = created ? fillIn(standing.filter((id) => !created.has(id)), wanted) : fillIn(wanted, standing);
    // In a category voice channels stand under the others, also beside one that wasn't in the backup.
    if (parent !== null) target.sort((a, b) => types.get(a)! - types.get(b)!);
    return movesTo(standing, target, parent);
  });
}

/** The positions that put one channel at an index among the channels of its kind around it (0 = the top), as a new channel asks for. */
export function positionsFor(channels: OrderedChannel[], id: string, index: number): ChannelPosition[] {
  const channel = channels.find((c) => c.id === id);
  if (!channel) return [];
  const around = channels
    .filter((c) => c.id !== id && kind(c.type) === kind(channel.type) && (c.parent_id ?? null) === (channel.parent_id ?? null))
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || compareIds(a.id, b.id));
  around.splice(Math.max(0, index), 0, channel);
  return around.map((c, i) => ({ id: c.id, position: i }));
}

export interface RolePosition {
  id: string;
  position?: number | null;
}

/**
 * Role positions as Fluxer takes them. A new role shares its number with the lowest one there, and a number that differs for a role above
 * Ordis's own is refused, so every role Ordis may move gets its rank and no other role is named. `mine` are the roles Ordis has (null =
 * Ordis owns the server and may move all of them).
 */
export function rolePositions(roles: { id: string; position: number }[], positions: RolePosition[], guildId: string, mine: ReadonlySet<string> | null): { id: string; position: number }[] {
  // Lowest first. Of two roles with the same number the older one ranks higher.
  const ranked = roles.filter((r) => r.id !== guildId).sort((a, b) => a.position - b.position || compareIds(b.id, a.id));
  const top = mine === null ? ranked.length : ranked.reduce((found, r, i) => (mine.has(r.id) ? i : found), 0);
  const asked = new Map(positions.map((p) => [p.id, p.position]));
  return ranked
    .slice(0, top)
    .map((r, i) => {
      const rank = i + 1;
      const to = asked.get(r.id);
      // A role that moves takes the place itself: it goes past the one standing there.
      return { id: r.id, rank, at: typeof to === 'number' ? to + Math.sign(to - rank) / 2 : rank };
    })
    .sort((a, b) => a.at - b.at || a.rank - b.rank)
    .map((r, i) => ({ id: r.id, position: i + 1 }));
}
