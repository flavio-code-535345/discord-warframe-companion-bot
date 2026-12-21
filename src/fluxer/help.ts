import { ApplicationCommandOptionType as Type } from 'discord.js';
import type { Json } from './render.js';
import { type CommandOption, type CommandShape, onlyCategories } from './parse.js';

/**
 * What Discord's command menu shows, as a message: which commands there are, what goes after each one and an example. The names and
 * descriptions come from the commands themselves; only the examples are written here (test/fluxer/parse.test.ts reads every one).
 */

/** The commands by what they are for. One that is in no list is shown under "More". */
const GROUPS: [string, string[]][] = [
  ['Warframe', ['now', 'wf', 'price', 'item', 'drops', 'wiki', 'ask', 'relics', 'riven']],
  ['For you', ['track', 'wishlist', 'remindme', 'alecaframe', 'birthday', 'rank']],
  ['The clan', ['clan', 'event', 'lfg', 'giveaway', 'leaderboard', 'vc']],
];

export const EXAMPLES: Record<string, string> = {
  now: '/now',
  'wf fissures': '/wf fissures axi steel path',
  'wf bounties': '/wf bounties ostrons',
  item: '/item wisp prime',
  price: '/price nova prime set',
  relics: '/relics radiant axi',
  'wishlist add': '/wishlist add saryn prime',
  'wishlist show': '/wishlist show saryn prime',
  'wishlist remove': '/wishlist remove saryn prime',
  'riven grade': '/riven grade rubico cc cd ms -zoom',
  'riven scan': '/riven scan',
  'riven find': '/riven find rubico cc cd 300p',
  'riven watch': '/riven watch rubico cc cd 300',
  'riven top': '/riven top rubico',
  'alecaframe link': '/alecaframe link https://stats.alecaframe.com/…',
  'alecaframe stats': '/alecaframe stats 30d',
  'alecaframe relics': '/alecaframe relics share',
  drops: '/drops orokin cell',
  wiki: '/wiki helminth',
  ask: '/ask where does neo n16 drop?',
  'track reward': '/track reward forma',
  'track fissure': '/track fissure axi capture steel path',
  'track cycle': '/track cycle cetus night',
  'track incarnon': '/track incarnon latron',
  'track pick': '/track pick incarnon',
  'track arbitration': '/track arbitration A defense',
  'track sortie': '/track sortie spy',
  'track squads': '/track squads eidolon hunt',
  'track price': '/track price arcane energize 100',
  'track crack': '/track crack 15',
  'track remove': '/track remove 3',
  'clan register': '/clan register Excalibur 25 PC',
  'clan whois': '/clan whois @member',
  'event create': '/event create Eidolon hunt 2h',
  'event cancel': '/event cancel 5',
  'event repeat': '/event repeat 5 every week',
  lfg: '/lfg eidolon hunt',
  'activity set': '/activity set Sortie #sortie-squads',
  'activity clear': '/activity clear Sortie picture',
  'giveaway start': '/giveaway start 100 platinum 2d',
  'giveaway end': '/giveaway end 3',
  'giveaway reroll': '/giveaway reroll 3',
  'birthday set': '/birthday set 12 march',
  'remindme set': '/remindme set 2h feed the kubrow',
  'remindme cancel': '/remindme cancel 3',
  'roles add': '/roles add @role Platform',
  'roles remove': '/roles remove @role',
  'roles post': '/roles post #channel',
  inactive: '/inactive 30',
  'vc rename': '/vc rename Relic room',
  'vc limit': '/vc limit 4',
  'sticky set': '/sticky set #channel clean',
  'sticky edit': '/sticky edit #channel',
  'sticky remove': '/sticky remove #channel',
  ailog: '/ailog 10',
  rank: '/rank @member',
  leaderboard: '/leaderboard 2',
  'xp give': '/xp give @member 500',
  'xp setlevel': '/xp setlevel @member 5',
  'xp reset': '/xp reset @member',
  'xp ignore': '/xp ignore #channel',
  'setup feed': '/setup feed fissures #channel',
  'setup ssreset': '/setup ssreset',
  'setup honeypot': '/setup honeypot #channel softban',
  'setup lfgvoice': '/setup lfgvoice Squads 5',
  'setup off': '/setup off welcome',
  purge: '/purge 50',
  warn: '/warn @member spamming the chat',
  warnings: '/warnings @member',
  timeout: '/timeout @member 10m spamming',
  untimeout: '/untimeout @member',
  kick: '!kick @member spamming',
  ban: '!ban @member spamming',
  unban: '/unban 123456789012345678',
  slowmode: '/slowmode 10s',
  lock: '/lock #channel',
  unlock: '/unlock #channel',
  'backup create': '/backup create before the event',
  'backup info': '/backup info 3',
  'backup download': '/backup download 3',
  'backup import': '/backup import',
  'backup load': '/backup load 3 missing',
  'backup delete': '/backup delete 3',
};

/** Fluxer's app runs these itself, so Ordis only hears them behind a `!`. */
const TAKEN_BY_THE_APP: ReadonlySet<string> = new Set(['kick', 'ban']);

export const typedName = (name: string): string => `${TAKEN_BY_THE_APP.has(name) ? '!' : '/'}${name}`;

export const isStaff = (command: { default_member_permissions?: string | null | undefined }): boolean => Boolean(command.default_member_permissions);

const PLACEHOLDER: Record<number, string> = { [Type.User]: '@', [Type.Role]: '@', [Type.Channel]: '#' };

/** One option in the line that shows how a command is written: `<needed>`, `[as you like]`. */
function slot(o: CommandOption): string {
  if (o.type === Type.Attachment) return o.required ? '+ a file' : '[+ a file]';
  const name = `${onlyCategories(o) ? '' : (PLACEHOLDER[o.type] ?? '')}${o.name}`;
  return o.required ? `<${name}>` : `[${name}]`;
}

/** "/track price <item> <below>" */
export const usage = (command: CommandShape, sub: CommandOption | null): string => [`${typedName(command.name)}${sub ? ` ${sub.name}` : ''}`, ...((sub ?? command).options ?? []).filter((o) => o.type !== Type.Subcommand).map(slot)].join(' ');

/** How a command is written, for a message that says something is missing. */
export function howTo(command: CommandShape, subName: string | null): string {
  const sub = subName ? (command.options ?? []).find((o) => o.name === subName) ?? null : null;
  const example = EXAMPLES[subName ? `${command.name} ${subName}` : command.name];
  const line = usage(command, sub);
  if (!sub && (command.options ?? []).some((o) => o.type === Type.Subcommand)) return `-# More about it: \`/help ${command.name}\``;
  return `-# \`${line}\`${example && example !== line ? `, for example \`${example}\`` : ''}`;
}

const pages = (lines: string[], max = 3900): string[] => {
  const out: string[] = [];
  for (const line of lines) {
    const last = out.at(-1);
    if (last !== undefined && last.length + line.length + 1 <= max) out[out.length - 1] = `${last}\n${line}`;
    else out.push(line);
  }
  return out;
};

const HOW = [
  'Write a command like any other message, with what you want after it: `/price nova prime set`.',
  'You can name what you fill in, in any order: `/track price item:nova prime set below:100`.',
  'Under a message, tap a reaction to use a button. A list with numbers is answered with a number.',
  '`!` works like `/`, and so does `@Ordis /…`. `/help track` explains one command.',
];

/** The overview: every command the member can use, by what it is for. */
export function helpBody(commands: readonly CommandShape[], opts: { staff: boolean; direct: boolean; colour: number; botName: string }): Json {
  const byName = new Map(commands.map((c) => [c.name, c]));
  const line = (c: CommandShape) => `\`${typedName(c.name)}\` ${c.description}`;
  const usable = commands.filter((c) => opts.staff || !isStaff(c as { default_member_permissions?: string }));
  const listed = new Set(GROUPS.flatMap(([, names]) => names));
  const sections: [string, CommandShape[]][] = [
    ...GROUPS.map(([title, names]): [string, CommandShape[]] => [title, names.map((n) => byName.get(n)).filter((c): c is CommandShape => c !== undefined && usable.includes(c))]),
    ['More', usable.filter((c) => !listed.has(c.name) && !isStaff(c as { default_member_permissions?: string }))],
    ['For staff', usable.filter((c) => isStaff(c as { default_member_permissions?: string }))],
  ];
  const lines = sections.filter(([, list]) => list.length).flatMap(([title, list], i) => [`${i ? '\n' : ''}**${title}**`, ...list.map(line)]);
  const notes = [
    ...(opts.direct ? ['Commands for the clan and the staff work in the server only.'] : []),
    ...(opts.staff && !opts.direct ? ['`/kick` and `/ban` belong to the app. `!kick` and `!ban` are the ones Ordis logs.'] : []),
  ];
  return {
    embeds: [
      { title: `What ${opts.botName} can do`, description: HOW.join('\n'), color: opts.colour },
      ...pages([...lines, ...(notes.length ? ['', ...notes.map((n) => `-# ${n}`)] : [])]).map((description) => ({ description, color: opts.colour })),
    ],
  };
}

/** One command: its parts, how each is written, what goes in, and an example. */
export function commandHelp(command: CommandShape, colour: number): Json {
  const subs = (command.options ?? []).filter((o) => o.type === Type.Subcommand);
  const example = (path: string) => (EXAMPLES[path] ? `-# For example: \`${EXAMPLES[path]}\`` : null);
  const details = (options: readonly CommandOption[]) => options.map((o) => `-# **${o.name}**${o.required ? '' : ' (optional)'}: ${o.description}${o.choices?.length ? `. One of: ${o.choices.slice(0, 12).map((c) => c.name).join(', ')}${o.choices.length > 12 ? '…' : ''}` : ''}`);
  const lines = subs.length
    ? subs.flatMap((s) => [`\`${usage(command, s)}\`\n${s.description}`, ...(subs.length <= 6 ? details(s.options ?? []) : []), ...(example(`${command.name} ${s.name}`) ? [example(`${command.name} ${s.name}`)!] : [])])
    : [`\`${usage(command, null)}\``, ...details(command.options ?? []), ...(example(command.name) ? [example(command.name)!] : [])];
  const [first, ...rest] = pages([command.description, '', ...lines]);
  return { embeds: [{ title: typedName(command.name), description: first, color: colour }, ...rest.map((description) => ({ description, color: colour }))] };
}
