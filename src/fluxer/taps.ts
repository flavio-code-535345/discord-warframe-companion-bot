import { type Client, ComponentType, DiscordAPIError, type Message, MessageFlags } from 'discord.js';
import { fluxerCode } from './errors.js';
import type { ReactionEvent } from './gateway.js';
import { DMS_CLOSED, type Interactions, noteMs, refused } from './interactions.js';
import type { Notes } from './notes.js';
import { type Control, type Controls, type Json, type MenuControl, type MenuOption, controlFor, menuComponent, numberedOptions, plainEmoji, reactionsOf } from './render.js';
import type { Api } from './rest.js';
import type { ControlRow, FluxerState, Owner, Place } from './state.js';

/**
 * The buttons and menus of Ordis's messages, worked with reactions: tapping the reaction of a button presses it, a menu on a public
 * message opens as a private list, and an option of such a list is picked by its number (typed or tapped). In a server Ordis takes the
 * member's reaction back, so it can be tapped again; in a private conversation nobody can take back another one's reaction, so there
 * putting it down and taking it away both count as a tap.
 */

/** A plain number answers the newest open menu of a private conversation for this long; as a reply to the menu it always does. */
const MENU_MS = 24 * 3_600_000;
/** Two taps of one member on one control this close together are one. */
const DOUBLE_TAP_MS = 700;
/** The controls of private answers are forgotten after this long. */
export const PRIVATE_MS = 14 * 24 * 3_600_000;

/** Ordis takes a reaction back at once; the event that it is gone can take a moment longer. */
const RETURN_MS = 60_000;

const keyOf = (emoji: ReactionEvent['emoji']): string => (emoji.id ? `${emoji.name}:${emoji.id}` : emoji.name);

export type Picked = { options: { menu: MenuControl; option: MenuOption }[] } | { problem: string } | null;

/** Reads an answer to a list of options: "3", "1 3", "1, 3 and 5", "2-4", "none", or (as a reply) an option's name. Null: it is none. */
export function readPick(text: string, controls: Controls, isReply: boolean): Picked {
  const options = numberedOptions(controls);
  const t = text.trim().toLowerCase();
  if (!options.length || !t) return null;
  if (/^(none|nothing)$/.test(t) && options.every((o) => o.menu.min === 0)) return { options: [] };
  if (isReply) {
    const named = options.filter((o) => o.option.label.toLowerCase() === t);
    if (named.length === 1) return { options: named };
  }
  if (!/^#?\d{1,3}(?:\s*-\s*#?\d{1,3})?(?:(?:\s*[,;]\s*|\s+(?:and|und|&)\s+|\s+)#?\d{1,3}(?:\s*-\s*#?\d{1,3})?)*$/.test(t)) return null;
  const numbers = new Set<number>();
  for (const m of t.matchAll(/(\d{1,3})(?:\s*-\s*#?(\d{1,3}))?/g)) {
    const [from, to] = [Number(m[1]), Number(m[2] ?? m[1])];
    for (let n = from; n <= Math.min(to, from + 125); n++) numbers.add(n);
    if (to < from) numbers.add(to);
  }
  const wrong = [...numbers].find((n) => n < 1 || n > options.length);
  if (wrong !== undefined) return { problem: `There is no ${wrong} in the list: it goes from 1 to ${options.length}.` };
  const picked = [...numbers].map((n) => options[n - 1]!);
  if (new Set(picked.map((p) => p.menu.id)).size > 1) return { problem: 'Pick from one list at a time.' };
  const { max } = picked[0]!.menu;
  if (picked.length > max) return { problem: max === 1 ? 'Pick one of them.' : `Pick at most ${max} of them.` };
  return { options: picked };
}

/** The values a menu has after these options were picked: a list to tick keeps the other ticks, any other one takes the picks alone. */
export function valuesOf(menu: MenuControl, picked: readonly MenuOption[]): string[] {
  if (menu.min > 0) return picked.map((o) => o.value);
  const toggled = new Set(picked.map((o) => o.value));
  return menu.options.filter((o) => Boolean(o.ticked) !== toggled.has(o.value)).map((o) => o.value);
}

export interface TapDeps {
  client: Client;
  api: () => Api;
  state: FluxerState;
  notes: Pick<Notes, 'keep'>;
  interactions: () => Pick<Interactions, 'press'>;
}

export class Taps {
  /** What is being done to the reactions of a message, one thing after the other. */
  private readonly queues = new Map<string, Promise<void>>();
  /** Reactions Ordis is taking back, with the time: the event that they are gone is no tap. */
  private readonly returned = new Map<string, number>();
  /** The picks of a member from one list, one after the other: what a tick means depends on the ticks before it. */
  private readonly turns = new Map<string, Promise<void>>();
  private readonly told = new Set<string>();
  private readonly last = new Map<string, number>();

  constructor(private readonly deps: TapDeps) {}

  /** A message was sent or edited with these controls. */
  sent(message: Json, controls: Controls, owner: Owner | null): void {
    const ref = { messageId: String(message.id), channelId: String(message.channel_id) };
    const known = this.deps.state.controls(ref.messageId);
    if (!known && !controls.items.length) return;
    this.deps.state.saveControls(ref, controls, owner);
    this.settle(ref.messageId);
  }

  deleted(messageIds: string[]): void {
    this.deps.state.forget(messageIds);
  }

  /** Someone cleared the reactions of a message: the ones that work its buttons are put back. */
  cleared(messageId: string, emoji: ReactionEvent['emoji'] | null): void {
    const row = this.deps.state.controls(messageId);
    if (!row) return;
    const gone = emoji && plainEmoji(keyOf(emoji));
    this.deps.state.setPlaced(messageId, gone ? row.placed.filter((p) => plainEmoji(p) !== gone) : []);
    this.settle(messageId);
  }

  /** Puts the reactions under a message that its controls ask for, and takes away the ones they no longer do. */
  settle(messageId: string): void {
    const before = this.queues.get(messageId) ?? Promise.resolve();
    const next = before
      .then(() => this.place(messageId))
      .catch((err) => console.warn('[fluxer] could not set the reactions of a message:', err instanceof Error ? err.message : err))
      .finally(() => {
        if (this.queues.get(messageId) === next) this.queues.delete(messageId);
      });
    this.queues.set(messageId, next);
  }

  /** Resolves when no reactions are left to set (for the tests and an orderly stop). */
  async idle(): Promise<void> {
    while (this.queues.size) await Promise.all(this.queues.values());
  }

  private async place(messageId: string): Promise<void> {
    const row = this.deps.state.controls(messageId);
    if (!row) return;
    const wanted = reactionsOf(row.controls);
    const has = (reactions: string[], r: string) => reactions.some((x) => plainEmoji(x) === plainEmoji(r));
    const route = `/channels/${row.channelId}/messages/${messageId}/reactions`;
    const placed = [...row.placed];
    for (const r of row.placed.filter((p) => !has(wanted, p))) {
      await this.takeAway(row, `${route}/${encodeURIComponent(r)}`);
      placed.splice(placed.indexOf(r), 1);
      this.deps.state.setPlaced(messageId, placed);
    }
    for (const r of wanted.filter((w) => !has(row.placed, w))) {
      try {
        await this.deps.api().call('PUT', `${route}/${encodeURIComponent(r)}/@me`);
      } catch (err) {
        if (fluxerCode(err) === 'UNKNOWN_MESSAGE') return this.deps.state.forget([messageId]);
        if (!(err instanceof DiscordAPIError)) throw err;
        this.tell(row.channelId, `could not put ${r} under a message in <#${row.channelId}>: ${err.message}. Ordis needs the permissions to read the history and add reactions there`);
        // Refused for the channel, the others would be as well. An emoji that is refused alone is left out, and named in the message all the same.
        if (err.status === 403) return;
      }
      placed.push(r);
      this.deps.state.setPlaced(messageId, placed);
    }
    if (!row.controls.items.length && !placed.length) this.deps.state.forget([messageId]);
  }

  /** Takes a reaction off a message for everyone, or at least Ordis's own. */
  private async takeAway(row: ControlRow, route: string): Promise<void> {
    const channel = this.deps.client.channels.cache.get(row.channelId);
    if (channel && !channel.isDMBased()) {
      try {
        await this.deps.api().call('DELETE', route);
        return;
      } catch (err) {
        if (!(err instanceof DiscordAPIError)) throw err;
      }
    }
    await this.deps.api().call('DELETE', `${route}/@me`).catch((err: unknown) => {
      if (!(err instanceof DiscordAPIError)) throw err;
    });
  }

  private tell(channelId: string, text: string): void {
    if (this.told.has(channelId)) return;
    this.told.add(channelId);
    console.warn(`[fluxer] ${text}`);
  }

  // --- taps ---

  async reaction(e: ReactionEvent): Promise<void> {
    const row = this.deps.state.controls(e.messageId);
    if (!row || (row.userId && row.userId !== e.userId)) return;
    const emoji = keyOf(e.emoji);
    const hit = controlFor(row.controls, emoji);
    if (!hit || this.deps.client.users.cache.get(e.userId)?.bot) return;

    const key = `${e.messageId}:${e.userId}:${plainEmoji(emoji)}`;
    const now = Date.now();
    if (!e.added) {
      const since = this.returned.get(key);
      this.returned.delete(key);
      if (since !== undefined && now - since < RETURN_MS) return;
      // Nobody took this one back: Ordis can't here, or it was put down while Ordis was away. Taking it away is a tap as well.
    } else if (e.guildId) {
      this.returned.set(key, now);
      void this.giveBack(e, emoji, key);
    }
    if (now - (this.last.get(key) ?? 0) < DOUBLE_TAP_MS) return;
    this.last.set(key, now);
    for (const [times, ms] of [[this.last, DOUBLE_TAP_MS], [this.returned, RETURN_MS]] as const) {
      if (times.size > 500) for (const [k, at] of times) if (now - at > ms) times.delete(k);
    }

    await this.use(row, hit.control, hit.option ? [hit.option] : null, e.userId, { channelId: e.channelId, guildId: e.guildId });
  }

  /** Takes the member's reaction back, so the control can be tapped again. */
  private async giveBack(e: ReactionEvent, emoji: string, key: string): Promise<void> {
    try {
      await this.deps.api().call('DELETE', `/channels/${e.channelId}/messages/${e.messageId}/reactions/${encodeURIComponent(emoji)}/${e.userId}`);
    } catch (err) {
      this.returned.delete(key);
      if (!(err instanceof DiscordAPIError) || err.status !== 403) return;
      this.tell(e.channelId, `may not take reactions back in <#${e.channelId}>: with the permission to manage messages, a button there can be tapped again right away`);
    }
  }

  /** A press on a control. `picked` are the options picked from a list ([] for none of them), null for the list itself or a button. */
  private use(row: ControlRow, control: Control, picked: MenuOption[] | null, userId: string, at: Place): Promise<void> {
    if (!picked) return this.act(row, control, null, userId, at);
    const key = `${row.messageId}:${userId}`;
    const turn = (this.turns.get(key) ?? Promise.resolve()).then(() => this.act(row, control, picked, userId, at));
    const over = turn.catch(() => {}).then(() => {
      if (this.turns.get(key) === over) this.turns.delete(key);
    });
    this.turns.set(key, over);
    return turn;
  }

  private async act(row: ControlRow, control: Control, picked: MenuOption[] | null, userId: string, at: Place): Promise<void> {
    const source = row.source ?? { channelId: row.channelId, messageId: row.messageId };
    const origin = row.origin ?? at;
    if (origin.guildId && !(await this.isMember(origin.guildId, userId))) return;
    // Known by name before a handler greets them with it.
    await this.deps.client.users.fetch(userId);
    if (control.kind === 'button') return this.deps.interactions().press({ userId, origin, at, source }, control.id);
    if (!picked) return this.open(control, userId, origin, at, source);
    // The ticks as they are now, which the pick before this one may have changed.
    const now = this.deps.state.controls(row.messageId)?.controls.items.find((c): c is MenuControl => c.kind === 'menu' && c.id === control.id) ?? control;
    await this.deps.interactions().press({ userId, origin, at, source }, control.id, picked.length ? valuesOf(now, picked) : []);
  }

  private async isMember(guildId: string, userId: string): Promise<boolean> {
    const guild = this.deps.client.guilds.cache.get(guildId);
    return Boolean(guild && (await guild.members.fetch(userId).catch(() => null)));
  }

  /** A menu on a public message: its options come as a private list, and a pick there counts for the public message. */
  private async open(menu: MenuControl, userId: string, origin: Place, at: Place, source: { channelId: string; messageId: string }): Promise<void> {
    const body = { components: [{ type: ComponentType.ActionRow, components: [menuComponent(menu)] }] };
    try {
      const dm = await this.deps.client.users.createDM(userId);
      await this.deps.api().send(dm.id, body, [], { userId, origin: origin.guildId ? origin : null, source });
    } catch (err) {
      if (!refused(err)) throw err;
      const content = `<@${userId}> ${DMS_CLOSED}`;
      const note = await this.deps.api().send(at.channelId, { content, flags: MessageFlags.SuppressNotifications, allowed_mentions: { parse: [] } });
      this.deps.notes.keep({ channelId: at.channelId, messageId: String(note.id) }, noteMs(content));
    }
  }

  // --- typed answers ---

  /** A private message that picks from an open menu. Returns whether it was one. */
  async answer(message: Message): Promise<boolean> {
    await this.deps.api().settled(message.channelId);
    const replied = message.reference?.messageId ? this.deps.state.controls(message.reference.messageId) : null;
    const row = replied ?? this.deps.state.openMenu(message.channelId, Date.now() - MENU_MS);
    if (!row || (row.userId && row.userId !== message.author.id)) return false;
    const picked = readPick(message.content, row.controls, replied !== null);
    if (!picked) return false;
    const at = { channelId: message.channelId, guildId: null };
    if ('problem' in picked) {
      await this.deps.api().send(message.channelId, { content: `⚠️ ${picked.problem}`, allowed_mentions: { parse: [] } });
      return true;
    }
    const menu = picked.options[0]?.menu ?? row.controls.items.find((c): c is MenuControl => c.kind === 'menu')!;
    await this.use(row, menu, picked.options.map((p) => p.option), message.author.id, at);
    return true;
  }
}
