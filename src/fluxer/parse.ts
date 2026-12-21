import { ChannelType, ApplicationCommandOptionType as Type } from 'discord.js';
import { parseLength, parseReminderTime } from '../reminders/parse.js';
import type { Choice } from './interactions.js';

/**
 * Reads a typed command. Discord's app fills in a form for a slash command; on Fluxer it is a line of text, so this turns the text into
 * the same options: "/track price nova prime set 100" into item and below. The definitions of the commands say what there is to fill in.
 *
 * Every option can be named ("item:nova prime set below:100"), in any order. Without names:
 * - an option with a shape of its own (a number, a choice, a member, a channel, a length of time, a switch) is found by that shape;
 * - what is left is the free text (a title, a reason, a question).
 * A word that fits nowhere is an error, never silently dropped: a command that did something else than what was typed is worse than one
 * that asks again.
 */
export interface CommandOption {
  name: string;
  description: string;
  type: number;
  required?: boolean;
  choices?: { name: string; value: string | number }[];
  autocomplete?: boolean;
  min_value?: number;
  max_value?: number;
  min_length?: number;
  max_length?: number;
  channel_types?: number[];
  options?: CommandOption[];
}

export interface CommandShape {
  name: string;
  description: string;
  options?: CommandOption[];
}

export interface Value {
  name: string;
  type: number;
  value: string | number | boolean;
}

/** Someone or something a text names: its ID, or why it can't be used. Null when the text names nothing. */
export type Found = { id: string } | { problem: string } | null;

export interface Lookup {
  /** `loose`: a plain name counts too, not only a mention, an ID or "@name". */
  user(text: string, loose: boolean): Found;
  role(text: string, loose: boolean): Found;
  channel(text: string, loose: boolean, types?: readonly number[]): Found;
  /** What the command suggests for an option while it is typed. */
  suggest(option: string, typed: string, given: Value[], sub: string | null): Promise<Choice[]>;
}

export type Parsed = { ok: true; sub: string | null; values: Value[] } | { ok: false; sub: string | null; problem: string };

interface Word {
  text: string;
  quoted: boolean;
  start: number;
  end: number;
  /** Words with the same number stand next to each other in the message. */
  run: number;
  line: number;
}

interface Hit {
  words: number;
  value: string | number | boolean;
}

// --- which part of a command is meant ---

/** What a command does when only its name was typed. */
const ALONE: Record<string, string> = { track: 'list', wishlist: 'list', event: 'list', giveaway: 'list', birthday: 'list', clan: 'info', remindme: 'list', roles: 'list', sticky: 'list', activity: 'list', setup: 'show', backup: 'list', alecaframe: 'stats' };
/** The part meant when a text follows that names none. */
const WITH_TEXT: Record<string, string> = { remindme: 'set', riven: 'grade', clan: 'whois' };
const WITH_FILE: Record<string, string> = { riven: 'scan', backup: 'import' };

/** Options that are one word or a length of time, although Discord calls them text. */
const TOKENS: ReadonlySet<string> = new Set(['duration', 'interval', 'expires', 'amount', 'ign', 'emoji', 'token', 'image']);
const TIMES: ReadonlySet<string> = new Set(['when', 'ends']);
/** The text that may go on over several lines, below a title in the first one. */
const LONG: ReadonlySet<string> = new Set(['description', 'details']);
/** Prices in platinum: "300p" is one wherever it stands at the end. */
const PRICES: ReadonlySet<string> = new Set(['below', 'max_price', 'worth']);
/** Other words for a switch. */
const SWITCHES: Record<string, string[]> = { bots_only: ['bots'], include_pinned: ['pinned'], steel_path: ['steel', 'sp'], storm: ['storms'], in_game: ['ingame'], keep_example: ['example'] };
/** Other words for a choice, tried when nothing is called what was typed. */
const CHOICES: Record<string, string> = { daily: 'every day', weekly: 'every week', biweekly: 'every 2 weeks', monthly: 'every 4 weeks', holdfasts: 'the holdfasts', hex: 'the hex' };
/** Words that say nothing between the options of a command without free text. */
const FILLER = /^(?:the|of|for|in|on|at|to|from|with|and|a|by|as|last|messages?|please)$/i;
/** Texts with a grammar of their own: a choice or a switch beside them stands out. In someone's own words it could be part of them. */
const LISTS: ReadonlySet<string> = new Set(['bonuses', 'curse']);
/** What a weapon's variants add to its name. A riven or an Incarnon form belongs to the whole family. */
const VARIANT = /^(?:prime|wraith|vandal|prisma|umbra|kuva|tenet|coda|dex|mara|mk1|synoid|vaykor|sancti|telos|rakta|secura)$/i;

const letters = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');
const spaced = (s: string): string => s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const joined = (words: readonly Word[]): string => words.map((w) => w.text).join(' ');

const isText = (o: CommandOption): boolean => o.type === Type.String && !o.choices?.length && !TOKENS.has(o.name) && !TIMES.has(o.name);

/** Whether two words are the same but for one letter (two in a long word): a typing mistake. */
export function isNear(a: string, b: string): boolean {
  const most = Math.min(a.length, b.length) >= 7 ? 2 : 1;
  if (a === b || Math.abs(a.length - b.length) > most || Math.min(a.length, b.length) < 3) return false;
  const rows: number[][] = [Array.from({ length: b.length + 1 }, (_, i) => i)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(rows[i - 1]![j]! + 1, row[j - 1]! + 1, rows[i - 1]![j - 1]! + same);
      // Two letters the wrong way round are one mistake.
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j]!, rows[i - 2]![j - 2]! + 1);
    }
    rows.push(row);
  }
  return rows[a.length]![b.length]! <= most;
}

// --- what a word can be ---

/** Clock and calendar words. parseReminderTime takes any word that starts like a weekday ("wedding"); a title must not be read as one. */
const TIME_WORDS =
  /^(?:in|on|at|next|and|t|z|am|pm|uhr|today|tomorrow|tmrw|sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:s|nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|weeks?|wks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)$/;

/** Whether a text is a moment or a length of time, all of it. */
export function isTime(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (/^\d{9,11}$/.test(t)) return true;
  if ((t.match(/[a-zäöüß]+/g) ?? []).some((w) => !TIME_WORDS.test(w))) return false;
  return parseReminderTime(t, Date.now(), 'UTC') !== null;
}

/** "2 days 12 hours" as the commands read it: "2d 12h". */
const compactLength = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/^in\s+/, '')
    .replace(/(\d)\s*(weeks?|wks?|days?|hours?|hrs?|minutes?|mins?|seconds?|secs?|[wdhms])\b/g, (_, n: string, unit: string) => `${n}${unit[0]!}`)
    .replace(/\s*(?:,|and|&)\s*/g, ' ')
    .replace(/\s+/g, ' ');

const YES = /^(?:yes|y|true|on|1|ja)$/i;
const NO = /^(?:no|n|false|off|0|nein)$/i;
const yesNo = (text: string): boolean | null => (YES.test(text) ? true : NO.test(text) ? false : null);

/** "5", "#5", "1,000", "300p", "12th", "MR25". */
function readInteger(text: string): number | null {
  const m = /^#?(?:mr)?([+-]?(?:\d{1,3}(?:[.,]\d{3})+|\d+))(?:p|pl|plat|platinum|st|nd|rd|th|\.)?$/i.exec(text);
  return m ? Number(m[1]!.replace(/[.,]/g, '')) : null;
}

interface ChoiceReading {
  /** A number may be the value of a choice. */
  byValue: boolean;
  /** Any words of the name do. */
  fuzzy: boolean;
  /** Only the whole name does. */
  whole?: boolean;
}

/** The choice a text means: by its name or value, by the start of one, or by the words in one, as long as only one fits. */
function choiceOf(o: CommandOption, text: string, how: ChoiceReading): string | number | null {
  const typed = spaced(text);
  const other = CHOICES[typed];
  return (typed ? choiceCalled(o, typed, how) : null) ?? (other ? choiceCalled(o, other, how) : null);
}

function choiceCalled(o: CommandOption, t: string, how: ChoiceReading): string | number | null {
  const choices = o.choices ?? [];
  // A number for a choice with a name is a guess (12 March or 3 December?), so it only counts when the option was named.
  const values = (c: { value: string | number }) => (typeof c.value === 'string' || how.byValue ? spaced(String(c.value)) : null);
  const exact = choices.find((c) => spaced(c.name) === t || values(c) === t);
  if (exact) return exact.value;
  if (how.whole) return null;
  const only = (list: typeof choices) => (list.length === 1 ? list[0]!.value : null);
  const starts = only(choices.filter((c) => spaced(c.name).startsWith(`${t} `) || (t.length >= 3 && spaced(c.name).startsWith(t))));
  if (starts !== null || !how.fuzzy) return starts;
  const typed = t.split(' ');
  return only(
    choices.filter((c) => {
      const has = [...spaced(c.name).split(' '), ...(values(c)?.split(' ') ?? [])];
      return typed.every((w) => has.some((h) => (w.length >= 3 ? h.startsWith(w) : h === w)));
    }),
  );
}

interface Reading {
  look: Lookup;
  /** Nothing in the command is free text: names without a mention count, and a choice may be described loosely. */
  loose: boolean;
  /** The option was named, so this can only be its value. */
  named: boolean;
  /** Why something that was clearly meant for an option doesn't fit it. */
  problems: string[];
}

/** How many words an option's value can have at most. */
const mostWords = (o: CommandOption): number => Math.max(8, ...(o.choices ?? []).map((c) => c.name.split(/\s+/).length));

/** What an option can take from the words that begin at `i`, the longest first. */
function hitsAt(o: CommandOption, words: readonly Word[], i: number, how: Reading): Hit[] {
  const left = words.length - i;
  const out: Hit[] = [];
  const upTo = (max: number, read: (text: string, n: number) => Hit['value'] | null) => {
    for (let n = Math.min(max, left); n >= 1; n--) {
      const value = read(joined(words.slice(i, i + n)), n);
      if (value !== null) out.push({ words: n, value });
    }
  };
  const found = (f: Found): string | null => {
    if (!f) return null;
    if ('id' in f) return f.id;
    how.problems.push(f.problem);
    return null;
  };
  const loose = how.loose || how.named;

  if (o.choices?.length) upTo(mostWords(o), (text) => choiceOf(o, text, { byValue: how.named, fuzzy: loose }));
  else if (o.type === Type.Boolean) {
    if (how.named) {
      const yn = left ? yesNo(words[i]!.text) : null;
      return yn === null ? [{ words: 0, value: true }] : [{ words: 1, value: yn }];
    }
    const not = left && /^(?:no|not|without)$/i.test(words[i]!.text) ? 1 : 0;
    const names = [letters(o.name), ...(SWITCHES[o.name] ?? [])];
    for (let n = Math.min(3, left - not); n >= 1; n--) {
      if (!names.includes(letters(joined(words.slice(i + not, i + not + n))))) continue;
      const after = words[i + not + n];
      const yn = !not && after ? yesNo(after.text) : null;
      if (yn !== null) out.push({ words: n + 1, value: yn });
      out.push({ words: not + n, value: !not });
    }
  } else if (o.type === Type.Integer || o.type === Type.Number) upTo(1, readInteger);
  else if (o.type === Type.User) upTo(4, (text) => found(how.look.user(text, loose)));
  else if (o.type === Type.Role) upTo(5, (text) => found(how.look.role(text, loose)));
  else if (o.type === Type.Channel) upTo(5, (text) => found(how.look.channel(text, loose, o.channel_types)));
  else if (TIMES.has(o.name)) upTo(8, (text) => (isTime(text) ? text.trim() : null));
  else if (o.name === 'duration' || o.name === 'interval' || o.name === 'expires') {
    upTo(6, (text) => (parseLength(text) !== null ? compactLength(text) : /^(?:off|0)$/i.test(text) && o.name === 'interval' ? 'off' : null));
  } else if (o.name === 'amount') upTo(1, (text) => (/^(?:all|everything)$/i.test(text) ? 'all' : /^\d+$/.test(text) ? text : null));
  else if (o.name === 'emoji') upTo(1, (text) => (/^(?:<a?:\w+:\d+>|(?:\p{Extended_Pictographic}|\p{Regional_Indicator}).*)$/u.test(text) ? text : null));
  else if (o.name === 'image') upTo(1, (text) => (/^https?:\/\/\S+$/i.test(text) ? text : null));
  else if (TOKENS.has(o.name)) upTo(1, (text) => (/^<[@#]/.test(text) ? null : text));
  return out;
}

// --- the text, word by word ---

const QUOTES: Record<string, string> = { '"': '"', '“': '”', '„': '“', '«': '»' };

interface Scan {
  words: Word[];
  /** Named options with the words that follow each. */
  named: { option: CommandOption; words: Word[] }[];
}

function scan(text: string, options: readonly CommandOption[]): Scan {
  const byName = new Map(options.map((o) => [letters(o.name), o]));
  const out: Scan = { words: [], named: [] };
  let into = out.words;
  let run = 0;
  let line = 0;
  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      if (c === '\n') line++;
      i++;
      continue;
    }
    const name = /^(\p{L}[\p{L}\d_-]*):/u.exec(text.slice(i, i + 40));
    const option = name ? byName.get(letters(name[1]!)) : undefined;
    if (name && option && !out.named.some((x) => x.option === option)) {
      into = [];
      run++;
      out.named.push({ option, words: into });
      i += name[0].length;
      continue;
    }
    const close = QUOTES[c];
    const end = close ? text.indexOf(close, i + 1) : -1;
    if (end > i + 1 && (end + 1 === text.length || /\s/.test(text[end + 1]!))) {
      into.push({ text: text.slice(i + 1, end), quoted: true, start: i, end: end + 1, run, line });
      i = end + 1;
      continue;
    }
    let stop = i;
    while (stop < text.length && !/\s/.test(text[stop]!)) stop++;
    into.push({ text: text.slice(i, stop), quoted: false, start: i, end: stop, run, line });
    i = stop;
  }
  return out;
}

/** Words as they were written, line breaks and all; a text that is one quotation loses its quotes. */
function raw(source: string, words: readonly Word[]): string {
  if (words.length === 1) return words[0]!.text;
  const parts: string[] = [];
  for (let i = 0; i < words.length; ) {
    let j = i;
    while (j + 1 < words.length && words[j + 1]!.run === words[j]!.run) j++;
    parts.push(source.slice(words[i]!.start, words[j]!.end));
    i = j + 1;
  }
  return parts.join(' ');
}

const code = (s: string): string => `\`${s.replaceAll('`', "'").slice(0, 80)}\``;
const titled = (o: CommandOption): string => `**${o.name}**`;

function choiceList(o: CommandOption): string {
  const names = (o.choices ?? []).map((c) => c.name);
  return names.length > 14 ? `${names.slice(0, 14).join(', ')}…` : names.join(', ');
}

/** Whether an option takes the categories of the channel list and nothing else: they can't be written with a #. */
export const onlyCategories = (o: CommandOption): boolean => o.channel_types?.length === 1 && o.channel_types[0] === ChannelType.GuildCategory;

/** What an option expects, for a text that says it got something else. */
function expects(o: CommandOption): string {
  if (o.choices?.length) return `one of: ${choiceList(o)}`;
  if (o.type === Type.Integer || o.type === Type.Number) return 'a number';
  if (o.type === Type.User) return 'a member, like @name';
  if (o.type === Type.Role) return 'a role, like @role';
  if (o.type === Type.Channel) return onlyCategories(o) ? 'a category: write its name' : 'a channel, like #name';
  if (o.type === Type.Attachment) return 'a file: attach it to the message with the command';
  if (o.type === Type.Boolean) return 'yes or no';
  return `${o.description.charAt(0).toLowerCase()}${o.description.slice(1)}`;
}

/** Whether a value keeps to the limits Discord's app would hold it to. */
function overLimits(o: CommandOption, value: Value['value']): string | null {
  if (typeof value === 'number' && !o.choices?.length) {
    const { min_value: min, max_value: max } = o;
    if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
      return `${titled(o)} must be ${min !== undefined && max !== undefined ? `between ${min.toLocaleString('en-US')} and ${max.toLocaleString('en-US')}` : min !== undefined ? `at least ${min}` : `at most ${max}`}.`;
    }
  }
  if (typeof value === 'string' && o.type === Type.String) {
    if (o.max_length !== undefined && value.length > o.max_length) return `${titled(o)} can have at most ${o.max_length} characters (this is ${value.length}).`;
    if (o.min_length !== undefined && value.length < o.min_length) return `${titled(o)} needs at least ${o.min_length} characters.`;
  }
  return null;
}

// --- commands without free text ---

type Taken = { option: CommandOption; value: Value['value'] };

/** Options that are looked up by a name, which could be any word: a switch or a choice of the same name is meant first. */
const isLookup = (o: CommandOption): boolean => o.type === Type.User || o.type === Type.Role || o.type === Type.Channel;

/** Finds what each word belongs to so that every word is used, trying the options in their order. */
function solve(words: readonly Word[], options: readonly CommandOption[], how: Reading): { taken: Taken[] } | { stuckAt: number } {
  let far = 0;
  let partial: Taken[] | null = null;
  const search = (i: number, left: readonly CommandOption[], taken: Taken[]): Taken[] | null => {
    far = Math.max(far, i);
    if (i === words.length) {
      if (!left.some((o) => o.required)) return taken;
      partial ??= taken;
      return null;
    }
    for (const o of left) {
      const others = left.filter((x) => x !== o);
      // "tier axi": the option's name in front of its value.
      for (let n = 0; n <= 2; n++) {
        if (n && (o.type === Type.Boolean || i + n >= words.length || letters(joined(words.slice(i, i + n))) !== letters(o.name))) continue;
        for (const h of hitsAt(o, words, i + n, how)) {
          const done = search(i + n + h.words, others, [...taken, { option: o, value: h.value }]);
          if (done) return done;
        }
      }
    }
    return FILLER.test(words[i]!.text) ? search(i + 1, left, taken) : null;
  };
  const taken = search(0, [...options.filter((o) => !isLookup(o)), ...options.filter(isLookup)], []) ?? partial;
  return taken ? { taken } : { stuckAt: far };
}

// --- commands with free text ---

/** The words between the options with a shape, and what those options are. */
function takeShaped(words: Word[], options: readonly CommandOption[], how: Reading): { rest: Word[]; taken: Taken[] } {
  const taken: Taken[] = [];
  const open = (o: CommandOption) => !taken.some((t) => t.option === o);
  const firstText = options.findIndex(isText);
  const texts = options.filter(isText);
  const lookedUp = texts.every((o) => o.autocomplete || LISTS.has(o.name));
  let rest = words;

  const front = (o: CommandOption): boolean => {
    const hit = hitsAt(o, rest, 0, how)[0];
    if (!hit || (hit.words === rest.length && texts.some((t) => t.required) && !o.required)) return false;
    taken.push({ option: o, value: hit.value });
    rest = rest.slice(hit.words);
    return true;
  };
  const back = (o: CommandOption, max = mostWords(o)): boolean => {
    for (let n = Math.min(max, rest.length); n >= 1; n--) {
      const from = rest.length - n;
      const hit = hitsAt(o, rest, from, how).find((h) => h.words === n);
      if (!hit) continue;
      taken.push({ option: o, value: hit.value });
      rest = rest.slice(0, from);
      return true;
    }
    return false;
  };
  /** "size 3" or "3 winners": a number at the end with its option's name beside it, or a price with its unit. "expires 2h" works too. */
  const labelled = (o: CommandOption): boolean => {
    const [a, b] = [rest.at(-2), rest.at(-1)];
    if (TOKENS.has(o.name) || TIMES.has(o.name)) {
      for (let n = Math.min(5, rest.length - 1); n >= 1; n--) {
        const at = rest.length - n;
        const hit = letters(rest[at - 1]!.text) === letters(o.name) ? hitsAt(o, rest, at, how).find((h) => h.words === n) : undefined;
        if (!hit) continue;
        taken.push({ option: o, value: hit.value });
        rest = rest.slice(0, at - 1);
        return true;
      }
      return false;
    }
    if (!b || o.type !== Type.Integer || o.choices?.length) return false;
    const is = (w: Word) => letters(w.text) === letters(o.name) || `${letters(w.text)}s` === letters(o.name);
    const [n, words] = a && is(a) ? [readInteger(b.text), 2] : a && is(b) ? [readInteger(a.text), 2] : PRICES.has(o.name) && /^\d+(?:p|pl|plat|platinum)$/i.test(b.text) ? [readInteger(b.text), 1] : [null, 0];
    if (n === null) return false;
    taken.push({ option: o, value: n });
    rest = rest.slice(0, rest.length - words);
    return true;
  };

  /**
   * "every week" beside the time of an event, or "weekly" behind it. Any other choice could be part of someone's own words, so beside a
   * free text it has to be named.
   */
  const repeats = (): boolean => {
    const o = options.find((x) => x.name === 'repeat' && x.choices?.length && open(x));
    if (!o || lookedUp) return false;
    const time = taken.find((t) => TIMES.has(t.option.name));
    const take = (n: number, name: string): boolean => {
      const value = choiceOf(o, name, { byValue: false, fuzzy: false, whole: true });
      if (value === null) return false;
      taken.push({ option: o, value });
      rest = rest.slice(0, -n);
      return true;
    };
    // "Raid night every friday 20:00"
    if (time && rest.length > 1 && /^every$/i.test(rest.at(-1)!.text) && /^(?:sun|mon|tue|wed|thu|fri|sat)/i.test(String(time.value))) return take(1, 'every week');
    for (let n = Math.min(4, rest.length - 1); n >= 1; n--) {
      const text = joined(rest.slice(-n));
      if ((!time || /^every\s/i.test(text)) && take(n, text)) return true;
    }
    return false;
  };

  for (let again = true; again && rest.length; ) {
    again = options.some((o, i) => i < firstText && open(o) && !isText(o) && o.type !== Type.Boolean && front(o));
  }
  for (let again = true; again && rest.length; ) {
    again = repeats() || options.some((o, i) => {
      if (!open(o) || isText(o) || !rest.length) return false;
      if (o.type === Type.Boolean) return lookedUp && back(o, 4);
      if (labelled(o)) return true;
      if (o.choices?.length) return lookedUp && back(o);
      const isInteger = o.type === Type.Integer || o.type === Type.Number;
      if (isInteger && !o.required) return false;
      const wanted = isInteger || TOKENS.has(o.name) ? Boolean(o.required) || o.name === 'image' || o.name === 'emoji' : o.name === 'when' || o.type === Type.Channel || o.type === Type.Role || o.type === Type.User;
      if (!wanted || (i < firstText && !o.required)) return false;
      if (!back(o)) return false;
      if (PRICES.has(o.name) && /^(?:below|under|for|max|at|<|<=|≤)$/i.test(rest.at(-1)?.text ?? '')) rest = rest.slice(0, -1);
      return true;
    });
  }
  // Something needed that stands at the other end than usual: "2h Raid night".
  for (const o of options) if (o.required && open(o) && !isText(o) && o.type !== Type.Boolean && rest.length) front(o);
  return { rest, taken };
}

/** A riven's curse in "cc cd -zoom" or "cc 180, zoom -40"; a minus on recoil is a bonus. */
function splitCurse(text: string): { bonuses: string; curse: string } | null {
  const minus = text.replaceAll(/[−–]/g, '-');
  const parts = minus.split(/[,;\n]+/);
  const last = parts.at(-1)!.trim();
  if (parts.length > 1 && /(?:^|\s)-\s?[a-z\d]/i.test(last) && /^-|\s-\s?\d[\d.,]*\s*%?$/.test(last) && !/recoil/i.test(last)) {
    return { bonuses: parts.slice(0, -1).map((p) => p.trim()).join(', '), curse: last.replace(/^-\s?(?=\D)/, '') };
  }
  const m = /^(.*\S)\s+-\s?((?:\d[\d.,]*\s*%?\s*)?[a-z][a-z ]*)$/is.exec(minus.trim());
  return m && !/recoil/i.test(m[2]!) ? { bonuses: m[1]!, curse: /^\d/.test(m[2]!) ? `-${m[2]!.trim()}` : m[2]!.trim() } : null;
}

// --- all of it ---

/** Which part of the command the text begins with, and the text after it. */
function subcommand(command: CommandShape, text: string, files: number): { sub: CommandOption; text: string } | { problem: string } | null {
  const subs = (command.options ?? []).filter((o) => o.type === Type.Subcommand);
  if (!subs.length) return null;
  const byName = (name: string | undefined) => subs.find((s) => s.name === name);
  const first = /^\S+/.exec(text)?.[0] ?? '';
  const word = letters(first);
  if (word) {
    const starts = subs.filter((s) => word.length >= 3 && (s.name.startsWith(word) || word === `${s.name}s`));
    const sub = byName(word) ?? (starts.length === 1 ? starts[0] : undefined);
    if (sub) return { sub, text: text.slice(first.length).trim() };
  }
  const typo = word ? subs.find((s) => isNear(word, s.name)) : undefined;
  if (typo) return { problem: `${code(`/${command.name}`)} has no ${code(first)}. Did you mean ${code(`/${command.name} ${typo.name}`)}?` };
  const meant = byName(text ? WITH_TEXT[command.name] : files ? WITH_FILE[command.name] : ALONE[command.name]);
  // Asking about someone needs someone: "/clan rooster" is a mistake, not a name to look up.
  if (meant && !(command.name === 'clan' && text && !/^<@/.test(text))) return { sub: meant, text };
  const names = subs.map((s) => `\`${s.name}\``).join(', ');
  return { problem: first ? `${code(`/${command.name}`)} has no ${code(first)}. It has: ${names}.` : `Say what you need after ${code(`/${command.name}`)}: ${names}.` };
}

type Suggest = (option: string, typed: string, given: Value[]) => Promise<Choice[]>;

export async function parseCommand(command: CommandShape, input: string, files: readonly string[], look: Lookup): Promise<Parsed> {
  const chosen = subcommand(command, input.trim(), files.length);
  if (chosen && 'problem' in chosen) return { ok: false, sub: null, problem: chosen.problem };
  const sub = chosen?.sub.name ?? null;
  const suggest: Suggest = (option, typed, given) => look.suggest(option, typed, given, sub);
  const text = chosen ? chosen.text : input.trim();
  const options = (chosen ? chosen.sub.options : command.options) ?? [];
  const fail = (problem: string): Parsed => ({ ok: false, sub, problem });
  const path = `/${command.name}${sub ? ` ${sub}` : ''}`;
  const taken: Taken[] = [];
  const open = () => options.filter((o) => !taken.some((t) => t.option === o));

  // The files of the message, in their order.
  const slots = options.filter((o) => o.type === Type.Attachment);
  for (const [i, id] of files.slice(0, slots.length).entries()) taken.push({ option: slots[i]!, value: id });

  const writable = options.filter((o) => o.type !== Type.Attachment);
  const texts = writable.filter(isText);
  // One text and nothing else: all of it, however it is written ("what is a riven: a mod?").
  const sole = writable.length === 1 && texts.length === 1 ? texts[0]! : null;
  const colon = sole ? new RegExp(`^${sole.name}\\s*:\\s*`, 'i') : null;
  if (sole && colon) {
    const all = text.replace(colon, '').trim();
    const quoted = /^(?:"([^"]+)"|“([^”]+)”|„([^“]+)“)$/.exec(all);
    if (all) taken.push({ option: sole, value: quoted ? (quoted[1] ?? quoted[2] ?? quoted[3])! : all });
  } else {
    const { words, named } = scan(text, writable);
    if (words.length > 400) return fail('That is too long for a command.');
    const how: Reading = { look, loose: texts.length === 0, named: false, problems: [] };

    // Named options first. What doesn't belong to the value goes back to the rest.
    for (const { option: o, words: given } of named) {
      if (isText(o)) {
        if (given.length) taken.push({ option: o, value: raw(text, given) });
        continue;
      }
      const problems: string[] = [];
      const hit = hitsAt(o, given, 0, { ...how, named: true, problems })[0];
      if (!hit) {
        if (TIMES.has(o.name) || (TOKENS.has(o.name) && given.length)) {
          // The command itself says best what is wrong with a time or a length.
          if (given.length) taken.push({ option: o, value: joined(given) });
          continue;
        }
        return fail(problems[0] ?? `${given.length ? `${code(joined(given))} doesn't fit ${titled(o)}. It needs` : `${titled(o)} needs`} ${expects(o)}.`);
      }
      taken.push({ option: o, value: hit.value });
      words.push(...given.slice(hit.words));
    }
    words.sort((a, b) => a.start - b.start);

    if (!texts.length) {
      if (words.length) {
        if (!open().length) return fail(`${options.length ? `I don't know what ${code(joined(words))} is for` : `${code(path)} needs nothing after it, but there is ${code(joined(words))}`}.`);
        // One number to pick from a list, given by what it is called ("/remindme cancel feed the kubrow").
        const only = open().length === 1 ? open()[0]! : null;
        const solved = solve(words.slice(0, 30), open().filter((o) => o.type !== Type.Attachment), how);
        if ('taken' in solved) taken.push(...solved.taken);
        else if (only?.autocomplete && only.type === Type.Integer) taken.push({ option: only, value: joined(words) });
        else return fail(how.problems[0] ?? stuck(words, solved.stuckAt, open()));
      }
    } else if (words.length) {
      // Below a first line with the title, the rest is the long text.
      const long = open().find((o) => LONG.has(o.name));
      const top = words[0]!.line;
      const below = long ? words.filter((w) => w.line > top) : [];
      if (long && below.length && below.length < words.length) taken.push({ option: long, value: raw(text, below) });
      const first = below.length && below.length < words.length ? words.filter((w) => w.line === top) : words;

      const shaped = takeShaped(first, open().filter((o) => o.type !== Type.Attachment), how);
      taken.push(...shaped.taken);
      const wrong = await assignTexts(text, shaped.rest, open().filter(isText), taken, suggest);
      if (wrong) return fail(how.problems[0] ?? wrong);
    }
    if (!taken.length && how.problems.length) return fail(how.problems[0]!);
    const missing = open().find((o) => o.required);
    if (missing && how.problems.length) return fail(how.problems[0]!);
  }

  const missing = open().find((o) => o.required);
  if (missing) return fail(`${code(path)} needs ${titled(missing)}: ${expects(missing)}.`);

  const values: Value[] = [];
  for (const { option: o, value } of taken) {
    let final = value;
    if (o.autocomplete && !TOKENS.has(o.name) && typeof value === 'string') {
      const settled = await settle(o, value, values, suggest);
      if ('problem' in settled) return fail(settled.problem);
      final = settled.value;
    }
    const problem = overLimits(o, final);
    if (problem) return fail(problem);
    values.push({ name: o.name, type: o.type, value: final });
  }
  // In the order the command lists them, as Discord sends them.
  const place = (v: Value) => options.findIndex((o) => o.name === v.name);
  return { ok: true, sub, values: values.sort((a, b) => place(a) - place(b)) };
}

function stuck(words: readonly Word[], at: number, open: readonly CommandOption[]): string {
  const word = words[Math.min(at, words.length - 1)]!.text;
  const wanted = open.filter((o) => o.type !== Type.Attachment);
  const only = wanted.length === 1 ? wanted[0]! : wanted.find((o) => o.required) ?? null;
  return `I don't know what ${code(word)} means here.${only ? ` ${titled(only)} is ${expects(only)}.` : ''}`;
}

/** Gives the free text to the options that take it. Returns what is wrong, or null. */
async function assignTexts(source: string, words: Word[], texts: CommandOption[], taken: Taken[], suggest: Suggest): Promise<string | null> {
  if (!words.length) return null;
  const [first, second] = texts;
  if (!first) return `I don't know what ${code(joined(words))} is for.`;
  const give = (o: CommandOption, value: string) => taken.push({ option: o, value });
  // "…" "…": one quotation per option.
  if (words.length > 1 && words.length <= texts.length && words.every((w) => w.quoted)) {
    for (const [i, w] of words.entries()) give(texts[i]!, w.text);
    return null;
  }
  if (first.autocomplete && second && words.length > 1) {
    const at = words[0]!.quoted || first.name === 'user' ? 1 : await nameLength(first, words, taken, suggest, Boolean(second.required));
    give(first, raw(source, words.slice(0, at)));
    if (at < words.length) giveRest(second, raw(source, words.slice(at)));
    return null;
  }
  // Text that goes on after a quoted title belongs to the next option, if there is one.
  if (words[0]!.quoted && second && words.length > 1) {
    give(first, words[0]!.text);
    giveRest(second, raw(source, words.slice(1)));
    return null;
  }
  giveRest(texts.find((o) => o.required) ?? first, raw(source, words));
  return null;

  function giveRest(o: CommandOption, value: string): void {
    const curse = o.name === 'bonuses' ? texts.find((x) => x.name === 'curse') : undefined;
    const split = curse ? splitCurse(value) : null;
    give(o, split ? split.bonuses : value);
    if (split && curse) give(curse, split.curse);
  }
}

/** How many words at the start are the name of something the option suggests ("rubico cc cd": one). */
async function nameLength(o: CommandOption, words: readonly Word[], taken: readonly Taken[], suggest: Suggest, needsRest: boolean): Promise<number> {
  const given = taken.map((t): Value => ({ name: t.option.name, type: t.option.type, value: t.value }));
  const most = Math.min(6, words.length - (needsRest ? 1 : 0));
  const ask = async (typed: string) => (await suggest(o.name, typed, given)).map((c) => c.name);
  // "rubico prime cc cd": the variant belongs to the name although the list only has the weapon.
  const withVariant = (n: number): number => {
    let end = n;
    while (o.name === 'weapon' && end < most && VARIANT.test(words[end]!.text)) end++;
    return end;
  };
  let begins = 0;
  for (let n = most; n >= 1; n--) {
    const typed = joined(words.slice(0, n));
    // A command may offer back what was typed: a name of its own keeps its spelling whichever way it is typed.
    for (const spelling of [typed.toLowerCase(), typed.toUpperCase()]) {
      if ((await ask(spelling)).some((name) => name !== spelling && name.toLowerCase() === typed.toLowerCase())) return withVariant(n);
    }
    if (!begins && (await ask(typed.toLowerCase())).some((name) => name.toLowerCase() !== typed.toLowerCase() && name.toLowerCase().startsWith(typed.toLowerCase()))) begins = n;
  }
  if (!needsRest) return words.length;
  // "kuva karak cc cd", when the list only knows the Karak.
  if (o.name === 'weapon' && words.length > 2 && VARIANT.test(words[0]!.text)) return 1 + (await nameLength(o, words.slice(1), taken, suggest, true));
  const number = words.findIndex((w) => /^[+−–-]?\d/.test(w.text) || /^[+−–-]\p{L}/u.test(w.text));
  return begins || (number > 0 ? number : 1);
}

/** Turns what was typed into the value of what the command suggests for it. */
async function settle(o: CommandOption, typed: string, given: Value[], suggest: Suggest): Promise<{ value: string | number } | { problem: string }> {
  const mention = /^<@!?(\d+)>$/.exec(typed)?.[1];
  if (mention) return { value: mention };
  let choices = await suggest(o.name, typed, given);
  let t = typed.toLowerCase();
  if (!choices.length && o.name === 'weapon') {
    const family = typed.split(/\s+/).filter((w) => !VARIANT.test(w)).join(' ');
    if (family && family !== typed) [choices, t] = [await suggest(o.name, family, given), family.toLowerCase()];
  }
  const exact = choices.find((c) => c.name.toLowerCase() === t) ?? choices.find((c) => String(c.value).toLowerCase() === t);
  if (exact) return { value: exact.value };
  // A list of things with a number (a reminder, a backup, a banned member): the number has to come from the list.
  const numbered = o.type === Type.Integer || (choices.length > 0 && choices.every((c) => /^\d{15,20}$/.test(String(c.value))));
  if (!numbered) return { value: choices.length === 1 ? choices[0]!.value : typed };
  if (choices.length === 1) return { value: choices[0]!.value };
  if (!choices.length) return { problem: `I found nothing called ${code(typed)}.` };
  return { problem: `Which one? Use its number:\n${choices.slice(0, 8).map((c) => `${code(String(c.value))} ${c.name}`).join('\n')}` };
}
