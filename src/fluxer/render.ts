import { ButtonStyle, ComponentType, MessageFlags } from 'discord.js';

/**
 * Turns a message as Ordis writes it for Discord into one Fluxer shows. Fluxer has embeds, but no components: a Components V2 card
 * becomes embeds, a link button a masked link, and every other button or menu a control that is worked with a reaction or an answer
 * (taps.ts), named in a legend where the buttons would stand. Pure: a message body in, a message body and its controls out.
 */

/** An emoji as the reaction routes take it: the Unicode emoji itself, or `name:id`. */
export type Reaction = string;

export interface MenuOption {
  label: string;
  value: string;
  description?: string;
  /** Written in front of the option. */
  icon?: string;
  /** Chosen already (Discord's `default`). */
  ticked?: true;
}

export interface ButtonControl {
  kind: 'button';
  id: string;
  label: string;
  emoji: Reaction;
}

export interface MenuControl {
  kind: 'menu';
  id: string;
  label: string;
  /** Opens the menu on a message everybody sees. A private message lists the options themselves. */
  emoji: Reaction;
  min: number;
  max: number;
  options: MenuOption[];
}

export type Control = ButtonControl | MenuControl;

export interface Controls {
  items: Control[];
  /** The options stand in the message itself, numbered over all its menus: one is picked by its number. */
  numbered: boolean;
  /** What explains the controls under a message without a card, and where it stands: put back when only that part is edited. */
  legend: { at: 'content' | 'embeds'; text: string } | null;
}

export interface RenderOptions {
  /** A conversation with one person: menus are listed, and custom emojis only work inside embeds. */
  direct: boolean;
  /** The Unicode stand-in of a custom emoji, by its name. */
  standIn: (name: string) => string | null;
}

export interface Rendered {
  body: Json;
  /** The controls the message has from now on; null when the body doesn't speak of them (an edit of the text alone). */
  controls: Controls | null;
}

export type Json = Record<string, unknown>;

const EMBED_TEXT = 4096;
const FIELD_TEXT = 1024;
const MAX_FIELDS = 25;
const MAX_EMBEDS = 10;
const TOTAL_TEXT = 6000;
/** Settable flags; the rest (Components V2, ephemeral) means nothing to Fluxer. */
const KEPT_FLAGS = MessageFlags.SuppressEmbeds | MessageFlags.SuppressNotifications;

export const KEYCAPS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'] as const;
const LETTERS = Array.from({ length: 20 }, (_, i) => String.fromCodePoint(0x1f1e6 + i));

/** For a button without an emoji of its own: what its label says. */
const BY_LABEL: [RegExp, string][] = [
  [/^(join|enter|yes|confirm|ok|accept)\b/i, '✅'],
  [/^leave\b/i, '🚪'],
  [/^close\b/i, '🔒'],
  [/^(cancel|no|decline)\b/i, '❌'],
  [/^(delete|remove)\b/i, '🗑️'],
  [/^restore\b/i, '♻️'],
];

const LEADING_EMOJI = /^((?:\p{Extended_Pictographic}\u{FE0F}?(?:\u{200D}\p{Extended_Pictographic}\u{FE0F}?)*)|[\u{1F1E6}-\u{1F1FF}]{2})\s*/u;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const obj = (v: unknown): Json | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : null);

/** What two emojis are compared by: a custom one by its ID, a Unicode one without the "show as a picture" mark some apps leave out. */
export const plainEmoji = (emoji: string): string => /^\w+:(\d+)$/.exec(emoji)?.[1] ?? emoji.replaceAll('\u{FE0F}', '');

/** An emoji as it is written in a text: `<:name:id>` for a custom one. */
export const emojiText = (emoji: Reaction, animated = false): string => (/^\w+:\d+$/.test(emoji) ? `<${animated ? 'a' : ''}:${emoji}>` : emoji);

/** What the body of a message shows, component by component. */
interface Row {
  buttons: { id: string; label: string; emoji: Json | null }[];
  links: { url: string; label: string; emoji: Json | null }[];
  menus: { id: string; label: string; min: number; max: number; options: MenuOption[] }[];
}

const componentEmoji = (raw: Json | null): { reaction: Reaction; animated: boolean; name: string; custom: boolean } | null => {
  if (!raw) return null;
  const name = str(raw.name);
  const id = str(raw.id);
  if (!name) return null;
  return id ? { reaction: `${name}:${id}`, animated: raw.animated === true, name, custom: true } : { reaction: name, animated: false, name, custom: false };
};

function readRow(row: Json): Row {
  const out: Row = { buttons: [], links: [], menus: [] };
  for (const c of list(row.components)) {
    if (c.type === ComponentType.Button) {
      const emoji = obj(c.emoji);
      if (c.style === ButtonStyle.Link) out.links.push({ url: str(c.url), label: str(c.label) || 'Open', emoji });
      // A button that is switched off can't be tapped, so it isn't offered.
      else if (!c.disabled && c.custom_id) out.buttons.push({ id: str(c.custom_id), label: str(c.label), emoji });
    } else if (c.type === ComponentType.StringSelect && !c.disabled) {
      const options = list(c.options).map((o): MenuOption => {
        const emoji = componentEmoji(obj(o.emoji));
        return {
          label: str(o.label),
          value: str(o.value),
          ...(o.description ? { description: str(o.description) } : {}),
          ...(emoji ? { icon: emojiText(emoji.reaction, emoji.animated) } : {}),
          ...(o.default ? { ticked: true as const } : {}),
        };
      });
      out.menus.push({ id: str(c.custom_id), label: str(c.placeholder) || 'Choose', min: typeof c.min_values === 'number' ? c.min_values : 1, max: typeof c.max_values === 'number' ? c.max_values : 1, options });
    }
  }
  return out;
}

/** Collects a message's controls and writes their legend. Every reaction under a message is used once. */
class Legend {
  readonly items: Control[] = [];
  private readonly used = new Set<string>();
  private options = 0;

  constructor(
    private readonly opts: RenderOptions,
    /** How many options all menus of the message have together: few enough get a reaction each. */
    private readonly total: number,
  ) {
    if (this.tappable) for (const k of KEYCAPS.slice(0, total)) this.used.add(plainEmoji(k));
  }

  /** A private menu that is short can be tapped as well as answered. */
  private get tappable(): boolean {
    return this.opts.direct && this.total > 0 && this.total <= KEYCAPS.length;
  }

  private take(wanted: (string | null)[]): { reaction: Reaction } {
    for (const w of [...wanted, ...KEYCAPS, ...LETTERS]) {
      if (!w || this.used.has(plainEmoji(w))) continue;
      this.used.add(plainEmoji(w));
      return { reaction: w };
    }
    return { reaction: '' };
  }

  /** The links and buttons of a row, and its menus where they are opened with a reaction. */
  row(row: Row): { links: string | null; taps: string | null } {
    const links = row.links.map((l) => {
      const emoji = componentEmoji(l.emoji);
      return `${emoji ? `${emojiText(emoji.reaction, emoji.animated)} ` : ''}[${l.label.replace(/[[\]]/g, '')}](${l.url})`;
    });
    const taps: string[] = [];
    for (const b of row.buttons) {
      const own = componentEmoji(b.emoji);
      // In a conversation only Unicode emojis can be reactions.
      const mine = own && own.custom && this.opts.direct ? this.opts.standIn(own.name) : (own?.reaction ?? null);
      const { reaction } = this.take([mine && !mine.includes('`') ? mine : null, BY_LABEL.find(([re]) => re.test(b.label))?.[1] ?? null]);
      if (!reaction) continue;
      const label = b.label || own?.name || 'Tap';
      this.items.push({ kind: 'button', id: b.id, label, emoji: reaction });
      taps.push(`${emojiText(reaction, own?.animated && own.reaction === reaction)} ${label}`);
    }
    for (const m of row.menus) {
      if (this.opts.direct) continue;
      const lead = LEADING_EMOJI.exec(m.label);
      const label = lead ? m.label.slice(lead[0].length) : m.label;
      const { reaction } = this.take([lead?.[1] ?? null, '🔽']);
      if (!reaction) continue;
      this.items.push({ kind: 'menu', ...m, label, emoji: reaction });
      taps.push(`${reaction} ${label}`);
    }
    return { links: links.length ? links.join(' · ') : null, taps: taps.length ? taps.join(' · ') : null };
  }

  /** A menu written out: its name and its options, each with the number that picks it. */
  menu(m: Row['menus'][number]): { title: string; lines: string[] } {
    this.items.push({ kind: 'menu', ...m, emoji: '' });
    const lines = m.options.map((o) => {
      const tick = m.min === 0 ? (o.ticked ? '✅ ' : '▫️ ') : '';
      return `\`${++this.options}\` ${tick}${o.icon ? `${o.icon} ` : ''}${o.label}${o.ticked && m.min > 0 ? ' ✓' : ''}${o.description ? ` · ${o.description}` : ''}`;
    });
    return { title: m.label, lines };
  }

  /** How the options are picked. */
  hint(menus: Row['menus']): string {
    const tap = this.tappable;
    if (menus.every((m) => m.min === 0)) return `-# Send a number${tap ? ' or tap it below' : ''} to tick or untick it. Several work too: \`1 3\`.`;
    if (menus.some((m) => m.max > 1)) return `-# Send the numbers you want, like \`1 3\`${tap ? ', or tap one below' : ''}.`;
    return `-# Send the number you want${tap ? ' or tap it below' : ''}.`;
  }

  controls(legend: Controls['legend']): Controls {
    return { items: this.items, numbered: this.opts.direct, legend };
  }
}

/** Cuts text at a line, so a text that is too long loses its end and not a piece of a word or a link. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const at = text.lastIndexOf('\n', max - 2);
  return `${text.slice(0, at > max / 2 ? at : max - 1).trimEnd()}…`;
}

/** Lines put together into texts of at most `max` characters. */
function pack(lines: string[], max: number): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    const line = cut(raw, max);
    const last = out[out.length - 1];
    if (last !== undefined && last.length + 1 + line.length <= max) out[out.length - 1] = `${last}\n${line}`;
    else out.push(line);
  }
  return out;
}

export function embedLength(e: Json): number {
  const fields = list(e.fields).reduce((n, f) => n + str(f.name).length + str(f.value).length, 0);
  return str(e.title).length + str(e.description).length + str(obj(e.footer)?.text).length + str(obj(e.author)?.name).length + fields;
}

/** Fluxer takes 10 embeds with 6000 characters together: more than that loses the end of the longest text. */
function withinLimits(embeds: Json[]): Json[] {
  const out = embeds.slice(0, MAX_EMBEDS).map((e) => ({ ...e }));
  for (let over = out.reduce((n, e) => n + embedLength(e), 0) - TOTAL_TEXT; over > 0; ) {
    const longest = out.reduce((a, b) => (str(b.description).length > str(a.description).length ? b : a));
    const text = str(longest.description);
    if (text.length < 200) break;
    longest.description = cut(text, Math.max(100, text.length - over));
    over = out.reduce((n, e) => n + embedLength(e), 0) - TOTAL_TEXT;
  }
  return out;
}

/** The embeds a card turns into: one, and a new one for a second picture or when the text is full. */
class Card {
  readonly embeds: Json[] = [];
  private current: Json;
  private space = '';

  constructor(private readonly colour: number | undefined) {
    this.current = this.next();
  }

  private next(): Json {
    const embed: Json = { ...(this.colour === undefined ? {} : { color: this.colour }), description: '' };
    this.embeds.push(embed);
    this.space = '';
    return (this.current = embed);
  }

  /** An empty line before what comes next. */
  gap(): void {
    if (this.current.description) this.space = '\n\n';
  }

  text(content: string): void {
    if (!content.trim()) return;
    for (const part of content.length > EMBED_TEXT ? pack(content.split('\n'), EMBED_TEXT) : [content]) {
      if (str(this.current.description).length + 2 + part.length > EMBED_TEXT && this.embeds.length < MAX_EMBEDS) this.next();
      const before = str(this.current.description);
      this.current.description = cut(before ? `${before}${this.space || '\n'}${part}` : part, EMBED_TEXT);
      this.space = '';
    }
  }

  /** A small picture beside the text that follows. */
  thumbnail(url: string): void {
    if (this.current.thumbnail && (this.current.thumbnail as Json).url !== url) {
      if (this.embeds.length >= MAX_EMBEDS) return;
      this.next();
    }
    this.current.thumbnail = { url };
  }

  image(url: string): void {
    if (this.current.image) {
      if (this.embeds.length >= MAX_EMBEDS) return;
      this.next();
    }
    this.current.image = { url };
  }

  finish(): Json[] {
    return this.embeds.filter((e) => e.description || e.image || e.thumbnail).map((e) => (e.description ? e : { ...e, description: undefined }));
  }
}

const mediaUrl = (c: Json | null): string => str(obj(c?.media)?.url);

function countOptions(components: Json[]): number {
  return components.reduce((n, c) => {
    if (c.type === ComponentType.ActionRow) return n + readRow(c).menus.reduce((m, x) => m + x.options.length, 0);
    return n + countOptions(list(c.components));
  }, 0);
}

/** A Components V2 message: its containers become embeds, with the controls named where they stand. */
function renderCards(components: Json[], opts: RenderOptions): { embeds: Json[]; controls: Controls } {
  const legend = new Legend(opts, countOptions(components));
  const embeds: Json[] = [];
  let introduced = false;

  const walk = (children: Json[], card: Card) => {
    for (const c of children) {
      if (c.type === ComponentType.TextDisplay) card.text(str(c.content));
      else if (c.type === ComponentType.Separator) card.gap();
      else if (c.type === ComponentType.Section) {
        const accessory = obj(c.accessory);
        if (accessory?.type === ComponentType.Thumbnail && mediaUrl(accessory)) card.thumbnail(mediaUrl(accessory));
        walk(list(c.components), card);
        if (accessory?.type === ComponentType.Button) walk([{ type: ComponentType.ActionRow, components: [accessory] }], card);
      } else if (c.type === ComponentType.MediaGallery) {
        for (const item of list(c.items)) if (mediaUrl(item)) card.image(mediaUrl(item));
      } else if (c.type === ComponentType.ActionRow) {
        const row = readRow(c);
        const { links, taps } = legend.row(row);
        if (links) card.text(links);
        if (taps) {
          card.text(`-# ${introduced ? '' : 'Tap below: '}${taps}`);
          introduced = true;
        }
        if (opts.direct && row.menus.length) {
          for (const m of row.menus) {
            const { title, lines } = legend.menu(m);
            card.gap();
            card.text([`**${title}**`, ...lines].join('\n'));
          }
          card.text(legend.hint(row.menus));
          card.gap();
        }
      }
    }
  };

  let loose: Card | null = null;
  for (const c of components) {
    if (c.type === ComponentType.Container) {
      if (loose) embeds.push(...loose.finish());
      loose = null;
      const card = new Card(typeof c.accent_color === 'number' ? c.accent_color : undefined);
      walk(list(c.components), card);
      embeds.push(...card.finish());
    } else walk([c], (loose ??= new Card(undefined)));
  }
  if (loose) embeds.push(...loose.finish());
  return { embeds: withinLimits(embeds), controls: legend.controls(null) };
}

const LEGEND_NAME = 'Tap a reaction below';
const LINKS_NAME = 'Open';

/** Adds the legend to the last embed as fields of its own, or in an embed below when it has no room. */
function addFields(embeds: Json[], fields: Json[]): Json[] {
  if (!fields.length) return embeds;
  const last = embeds[embeds.length - 1];
  if (last && list(last.fields).length + fields.length <= MAX_FIELDS) return [...embeds.slice(0, -1), { ...last, fields: [...list(last.fields), ...fields] }];
  return embeds.length < MAX_EMBEDS ? [...embeds, { ...(last?.color === undefined ? {} : { color: last.color }), fields }] : embeds;
}

/** The menus of a private message, written out in embeds: one list, or a column per menu when there are many options. */
function menuEmbeds(menus: Row['menus'], legend: Legend): Json[] {
  const written = menus.map((m) => legend.menu(m));
  const hint = legend.hint(menus);
  if (written.length === 1) return pack([`**${written[0]!.title}**`, ...written[0]!.lines, hint], EMBED_TEXT).map((description) => ({ description }));
  const fields = written.flatMap(({ title, lines }) => pack(lines, FIELD_TEXT).map((value, i) => ({ name: i ? '\u{200B}' : title.slice(0, 256), value, inline: true })));
  return [{ description: hint, fields: fields.slice(0, MAX_FIELDS) }];
}

/** Text with a legend under it, and the same with only its embeds or its text given again. */
function withLegend(body: Json, legend: NonNullable<Controls['legend']>): void {
  if (legend.at === 'content') {
    const text = str(body.content);
    body.content = `${text}${text ? '\n' : ''}${legend.text}`;
  } else {
    const fields = JSON.parse(legend.text) as Json[];
    body.embeds = withinLimits(addFields(list(body.embeds), fields));
  }
}

/** Buttons and menus under a plain message: a field under the last embed, or a line under the text. */
function renderRows(body: Json, rows: Json[], opts: RenderOptions): Controls {
  const read = rows.map(readRow);
  const menus = read.flatMap((r) => r.menus);
  const legend = new Legend(opts, menus.reduce((n, m) => n + m.options.length, 0));
  const parts = read.map((r) => legend.row(r));
  const links = parts.flatMap((p) => (p.links ? [p.links] : []));
  const taps = parts.flatMap((p) => (p.taps ? [p.taps] : []));
  const embeds = list(body.embeds);

  if (!embeds.length) {
    const lines = [...links, ...taps.map((t, i) => `-# ${i ? '' : 'Tap below: '}${t}`)];
    const text = lines.length ? { at: 'content' as const, text: lines.join('\n') } : null;
    if (text) withLegend(body, text);
    if (opts.direct && menus.length) body.embeds = menuEmbeds(menus, legend);
    return legend.controls(text);
  }
  const fields = [
    ...pack(links, FIELD_TEXT).map((value) => ({ name: LINKS_NAME, value, inline: false })),
    ...pack(taps, FIELD_TEXT).map((value, i) => ({ name: i ? '\u{200B}' : LEGEND_NAME, value, inline: false })),
  ];
  const text = fields.length ? { at: 'embeds' as const, text: JSON.stringify(fields) } : null;
  if (text) withLegend(body, text);
  if (opts.direct && menus.length) body.embeds = withinLimits([...list(body.embeds), ...menuEmbeds(menus, legend)]);
  return legend.controls(text);
}

/** Custom emojis in the text of a private message are taken out by Fluxer, which leaves `:name:`; their stand-ins stay. */
const withoutCustom = (text: string, standIn: RenderOptions['standIn']): string =>
  text.replace(/<a?:(\w{2,32}):\d{17,20}>( ?)/g, (_, name: string, space: string) => {
    const instead = standIn(name);
    return instead ? `${instead}${space}` : '';
  });

/** Mentions as Fluxer takes them: `parse` or lists of IDs, never both, and nothing at all when nothing may be mentioned. */
export function allowedMentions(raw: unknown, content: string): Json | undefined {
  const m = obj(raw);
  if (!m) return undefined;
  const ids = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  const users = ids(m.users);
  const roles = ids(m.roles);
  const parse = ids(m.parse);
  // Left unsaid, Discord leaves the author of the answered message alone and Fluxer pings them.
  const reply = { replied_user: m.replied_user === true };
  if (!users.length && !roles.length) return { parse, ...reply };
  // What `parse` would have allowed is written out: the people and roles the text names.
  const named = (re: RegExp) => [...content.matchAll(re)].map((x) => x[1]!);
  if (parse.includes('users')) users.push(...named(/<@!?(\d+)>/g));
  if (parse.includes('roles')) roles.push(...named(/<@&(\d+)>/g));
  return { users: [...new Set(users)].slice(0, 100), roles: [...new Set(roles)].slice(0, 100), ...reply };
}

/**
 * One message body for Discord as one for Fluxer. `kept` are the controls the message has already (an edit): their legend is put back
 * when the edit replaces the text or the embeds it stood in without naming the buttons again.
 */
export function render(message: Json, opts: RenderOptions, kept: Controls | null = null): Rendered {
  const { components, flags, allowed_mentions, attachments, poll, sticker_ids, enforce_nonce, ...rest } = message;
  void attachments;
  void enforce_nonce;
  const body: Json = { ...rest };
  const number = typeof flags === 'number' ? flags : 0;
  if (number & KEPT_FLAGS) body.flags = number & KEPT_FLAGS;
  if (poll) body.poll = poll;
  if (Array.isArray(sticker_ids) && sticker_ids.length) body.sticker_ids = sticker_ids;
  const rows = Array.isArray(components) ? list(components) : null;

  let controls: Controls | null = null;
  if (number & MessageFlags.IsComponentsV2 && rows) {
    const card = renderCards(rows, opts);
    body.content = '';
    body.embeds = card.embeds;
    controls = card.controls;
  } else {
    if (Array.isArray(body.embeds)) body.embeds = withinLimits(list(body.embeds));
    if (rows) controls = renderRows(body, rows, opts);
    else if (kept?.legend && (kept.legend.at === 'content' ? body.content !== undefined : body.embeds !== undefined)) withLegend(body, kept.legend);
  }

  if (typeof body.content === 'string' && opts.direct) body.content = withoutCustom(body.content, opts.standIn);
  const mentions = allowedMentions(allowed_mentions, str(body.content));
  if (mentions) body.allowed_mentions = mentions;
  return { body, controls };
}

/** The reactions that belong under a message with these controls, in their order. */
export function reactionsOf(controls: Controls): Reaction[] {
  const options = controls.numbered ? controls.items.reduce((n, c) => n + (c.kind === 'menu' ? c.options.length : 0), 0) : 0;
  return [...controls.items.flatMap((c) => (c.emoji ? [c.emoji] : [])), ...(options <= KEYCAPS.length ? KEYCAPS.slice(0, options) : [])];
}

/** A menu as the component it was, to put it into a message of its own. */
export function menuComponent(menu: MenuControl): Json {
  const emoji = (icon: string): Json => {
    const custom = /^<(a?):(\w+):(\d+)>$/.exec(icon);
    return custom ? { name: custom[2], id: custom[3], animated: custom[1] === 'a' } : { name: icon };
  };
  return {
    type: ComponentType.StringSelect,
    custom_id: menu.id,
    placeholder: menu.label,
    min_values: menu.min,
    max_values: menu.max,
    options: menu.options.map((o) => ({ label: o.label, value: o.value, ...(o.description ? { description: o.description } : {}), ...(o.icon ? { emoji: emoji(o.icon) } : {}), ...(o.ticked ? { default: true } : {}) })),
  };
}

/** The options of the menus written out in a private message, by the number each one has there. */
export function numberedOptions(controls: Controls): { menu: MenuControl; option: MenuOption }[] {
  if (!controls.numbered) return [];
  return controls.items.flatMap((c) => (c.kind === 'menu' ? c.options.map((option) => ({ menu: c, option })) : []));
}

/** What a reaction under the message stands for: a button, a menu to open, or an option of a menu written out. */
export function controlFor(controls: Controls, emoji: Reaction): { control: Control; option?: MenuOption } | null {
  const wanted = plainEmoji(emoji);
  const direct = controls.items.find((c) => c.emoji && plainEmoji(c.emoji) === wanted);
  if (direct) return { control: direct };
  const options = numberedOptions(controls);
  if (options.length > KEYCAPS.length) return null;
  const hit = options[KEYCAPS.findIndex((k) => plainEmoji(k) === wanted)];
  return hit ? { control: hit.menu, option: hit.option } : null;
}
