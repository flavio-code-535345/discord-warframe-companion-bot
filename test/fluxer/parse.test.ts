import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { ApplicationCommandOptionType, ChannelType } from 'discord.js';
import { COMMANDS } from '../../src/discord/bot.js';
import { ACTIVITIES } from '../../src/discord/commands/lfg.js';
import { EXAMPLES, howTo, usage } from '../../src/fluxer/help.js';
import { type CommandOption, type CommandShape, type Found, type Lookup, type Parsed, isNear, isTime, parseCommand } from '../../src/fluxer/parse.js';
import { MISSION_TYPES } from '../../src/trackers.js';

const shapes = COMMANDS.map((c) => c.data as unknown as CommandShape);
const BOB = '111111111111111111';
const ANN = '222222222222222222';
const CHANNELS: Record<string, { id: string; type: number }> = {
  general: { id: '300000000000000001', type: ChannelType.GuildText },
  'sortie-squads': { id: '300000000000000002', type: ChannelType.GuildText },
  channel: { id: '300000000000000003', type: ChannelType.GuildText },
  squads: { id: '300000000000000004', type: ChannelType.GuildCategory },
  lounge: { id: '300000000000000005', type: ChannelType.GuildVoice },
};
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

const RIVEN_WEAPONS = ['Rubico', 'Kuva Bramma', 'Karak', 'Lex', 'Arca Plasmor'];
const ITEMS = ['Nova Prime Set', 'Nova Prime Blueprint', 'Arcane Energize', 'Wisp Prime Set'];
const slug = (s: string) => s.toLowerCase().replaceAll(' ', '_');
const contains = (names: readonly string[], typed: string) => names.filter((n) => n.toLowerCase().includes(typed.toLowerCase()));

/** A server with two members, a role and a few channels, and suggestions like the real commands give. */
const look: Lookup = {
  user(text, loose): Found {
    const id = /^<@!?(\d+)>$/.exec(text)?.[1] ?? /^\d{17,20}$/.exec(text)?.[0];
    if (id) return { id };
    if (!loose && !text.startsWith('@')) return null;
    const names: Record<string, string> = { bob: BOB, member: ANN, 'ann of ash': ANN };
    const hit = names[text.replace(/^@/, '').toLowerCase()];
    return hit ? { id: hit } : text.replace(/^@/, '').toLowerCase() === 'twin' ? { problem: 'Two members are called twin.' } : null;
  },
  role(text, loose) {
    const id = /^<@&(\d+)>$/.exec(text)?.[1];
    if (id) return { id };
    return (loose || text.startsWith('@')) && plain(text) === 'role' ? { id: '400000000000000001' } : null;
  },
  channel(text, loose, types) {
    const id = /^<#(\d+)>$/.exec(text)?.[1];
    if (!id && !loose && !text.startsWith('#')) return null;
    const [name, c] = Object.entries(CHANNELS).find(([n, x]) => x.id === id || (!id && plain(n) === plain(text))) ?? [];
    if (!c) return null;
    return types?.length && !types.includes(c.type) ? { problem: `#${name} is the wrong kind of channel.` } : { id: c.id };
  },
  async suggest(option, typed) {
    if (option === 'weapon') return contains(RIVEN_WEAPONS, typed).map((n) => ({ name: n, value: slug(n) }));
    if (option === 'item' || option === 'name') return contains(option === 'name' ? [...ACTIVITIES, ...ITEMS] : ITEMS, typed).map((n) => ({ name: n, value: slug(n) }));
    if (option === 'mission' || option === 'type') return contains(MISSION_TYPES, typed).map((n) => ({ name: n, value: n }));
    if (option === 'activity') {
      const known = contains(ACTIVITIES, typed);
      return (typed && !known.some((k) => k.toLowerCase() === typed.toLowerCase()) ? [typed, ...known] : known).map((n) => ({ name: n, value: n }));
    }
    if (option === 'reminder') return [{ name: '#3 · feed the kubrow', value: 3 }, { name: '#4 · feed the kavat', value: 4 }].filter((c) => c.name.includes(typed) || String(c.value) === typed);
    if (option === 'user') return contains([`bob (${BOB})`, `bobby (${ANN})`], typed).map((n) => ({ name: n, value: /\d+/.exec(n)![0] }));
    return [];
  },
};

async function read(line: string, files: string[] = []): Promise<Parsed> {
  const [, name, rest] = /^[/!](\w+)\s*([\s\S]*)$/.exec(line)!;
  const command = shapes.find((c) => c.name === name);
  assert.ok(command, `no command ${name}`);
  return parseCommand(command, rest!, files, look);
}

/** The options a line gives, with the part of the command in front: "remove id=3". */
async function given(line: string, files: string[] = []): Promise<string> {
  const p = await read(line, files);
  if (!p.ok) return `✗ ${p.problem}`;
  return [p.sub, ...p.values.map((v) => `${v.name}=${String(v.value)}`)].filter(Boolean).join(' | ');
}

const reads = (cases: [string, string][]) => async () => {
  for (const [line, wanted] of cases) assert.equal(await given(line), wanted, line);
};

describe('typed commands: one text', () => {
  it(
    'takes everything after the command, as it is written',
    reads([
      ['/price nova prime set', 'item=nova_prime_set'],
      ['/price Nova Prime Set', 'item=nova_prime_set'],
      ['/price item: nova prime set', 'item=nova_prime_set'],
      ['/price "Nova Prime Set"', 'item=nova_prime_set'],
      ['/price nova', 'item=nova'],
      ['/drops orokin cell', 'item=orokin cell'],
      ['/ask what is a riven: a mod?\nor a card?', 'question=what is a riven: a mod?\nor a card?'],
      ['/wiki query:helminth', 'query=helminth'],
      ['/vc rename Bob\'s "chill" room', 'rename | name=Bob\'s "chill" room'],
      ['/backup create before the event', 'create | label=before the event'],
      ['/track reward orokin catalyst', 'reward | keyword=orokin catalyst'],
    ]),
  );

  it(
    'uses what the command suggests when only one thing fits',
    reads([
      ['/track sortie exterm', 'sortie | mission=Extermination'],
      ['/track sortie spy', 'sortie | mission=Spy'],
      ['/riven top rubico prime', 'top | weapon=rubico'],
      ['/riven top kuva karak', 'top | weapon=karak'],
    ]),
  );
});

describe('typed commands: options with a shape', () => {
  it(
    'finds numbers, choices, switches, members and channels in any order',
    reads([
      ['/now', ''],
      ['/now share', 'share=true'],
      ['/now share:no', 'share=false'],
      ['/wf fissures', 'fissures'],
      ['/wf fissures axi steel path', 'fissures | tier=Axi | steel_path=true'],
      ['/wf fissures steel-path axi no storm', 'fissures | tier=Axi | steel_path=true | storm=false'],
      ['/wf fissure tier:neo', 'fissures | tier=Neo'],
      ['/wf bounties holdfasts', 'bounties | syndicate=The Holdfasts'],
      ['/wf bounties solaris', 'bounties | syndicate=Solaris United'],
      ['/relics radiant axi solo', 'refinement=Radiant | squad=solo | tier=Axi'],
      ['/relics only', 'vaulted=only'],
      ['/birthday set 12 march', 'set | month=3 | day=12'],
      ['/birthday set march 12th', 'set | month=3 | day=12'],
      ['/birthday set the 1st of may', 'set | month=5 | day=1'],
      ['/birthday set month:3 day:12', 'set | month=3 | day=12'],
      ['/track cycle cetus night', 'cycle | which=cetus:night'],
      ['/track cycle which:Cetus night', 'cycle | which=cetus:night'],
      ['/track crack 15 12', 'crack | worth=15 | quiet=12'],
      ['/track crack 15p 12 hours', 'crack | worth=15 | quiet=12'],
      ['/track remove #3', 'remove | id=3'],
      ['/clan register Excalibur 25 PC', 'register | ign=Excalibur | mastery_rank=25 | platform=PC'],
      ['/clan register Excalibur MR25', 'register | ign=Excalibur | mastery_rank=25'],
      ['/clan register pc Excalibur', 'register | ign=Excalibur | platform=PC'],
      ['/event repeat 5 every 2 weeks', 'repeat | id=5 | every=14'],
      ['/event repeat 5 weekly', 'repeat | id=5 | every=7'],
      ['/event repeat id:5 every:Never', 'repeat | id=5 | every=0'],
      ['/event cancel 5 series:True', 'cancel | id=5 | series=true'],
      [`/rank <@${BOB}>`, `member=${BOB}`],
      ['/rank ann of ash', `member=${ANN}`],
      ['/leaderboard 2', 'page=2'],
      ['/inactive 30', 'days=30'],
      ['/alecaframe stats 30d share', 'stats | period=30d | share=true'],
      ['/alecaframe stats 30 days', 'stats | period=30d'],
      [`/xp give <@${BOB}> 1,000`, `give | member=${BOB} | amount=1000`],
      ['/xp give @bob -500', `give | member=${BOB} | amount=-500`],
    ]),
  );

  it(
    'reads the staff commands',
    reads([
      ['/setup feed fissures #channel', 'feed | board=fissures | channel=300000000000000003'],
      ['/setup feed fissures in <#300000000000000001>', 'feed | board=fissures | channel=300000000000000001'],
      ['/setup feed channel:#general board:void fissures', 'feed | board=fissures | channel=300000000000000001'],
      ['/setup off welcome', 'off | feature=welcome'],
      ['/setup off fissures', 'off | feature=feed:fissures'],
      ['/setup off feature:feed:fissures', 'off | feature=feed:fissures'],
      ['/setup lfgvoice Squads 5', 'lfgvoice | category=300000000000000004 | grace_minutes=5'],
      ['/setup honeypot #general ban', 'honeypot | channel=300000000000000001 | action=ban'],
      ['/purge 50', 'amount=50'],
      ['/purge last 50 messages from @bob', `amount=50 | user=${BOB}`],
      ['/purge ALL bots', 'amount=all | bots_only=true'],
      ['/purge 100 pinned', 'amount=100 | include_pinned=true'],
      ['/slowmode 10s', 'interval=10s'],
      ['/slowmode 2 minutes #general', 'interval=2m | channel=300000000000000001'],
      ['/slowmode off', 'interval=off'],
      ['/backup load 3 missing bans', 'load | id=3 | mode=missing | bans=true'],
      ['/backup load id:3', 'load | id=3'],
      ['/ailog 10 @bob', `count=10 | member=${BOB}`],
      ['/sticky set #general clean', 'set | channel=300000000000000001 | clean=true'],
      ['/sticky edit #general clean:off', 'edit | channel=300000000000000001 | clean=false'],
    ]),
  );
});

describe('typed commands: a text beside other options', () => {
  it(
    'keeps the text whole and finds the rest around it',
    reads([
      ['/track price nova prime set 100', 'price | item=nova_prime_set | below=100'],
      ['/track price nova prime set below 100p', 'price | item=nova_prime_set | below=100'],
      ['/track price below:100 item:nova prime set', 'price | item=nova_prime_set | below=100'],
      ['/track price item:nova prime set below:1.000', 'price | item=nova_prime_set | below=1000'],
      ['/track fissure axi capture steel path', 'fissure | tier=Axi | mission=Capture | steel_path=true'],
      ['/track fissure capture axi', 'fissure | tier=Axi | mission=Capture'],
      ['/track fissure mobile defense', 'fissure | mission=Mobile Defense'],
      ['/track fissure neo', 'fissure | tier=Neo'],
      ['/track fissure storm', 'fissure | storm=true'],
      ['/track arbitration A defense', 'arbitration | min_tier=A | type=Defense'],
      ['/track arbitration S tier', 'arbitration | min_tier=S'],
      ['/track arbitration survival', 'arbitration | type=Survival'],
      ['/riven grade rubico cc cd ms -zoom', 'grade | weapon=rubico | bonuses=cc cd ms | curse=zoom'],
      ['/riven grade rubico prime +120.5% cc, +90 ms, -40% zoom', 'grade | weapon=rubico | bonuses=+120.5% cc, +90 ms | curse=-40% zoom'],
      ['/riven grade rubico cc 180, cd 90, zoom -40', 'grade | weapon=rubico | bonuses=cc 180, cd 90 | curse=zoom -40'],
      ['/riven grade rubico cc cd -recoil', 'grade | weapon=rubico | bonuses=cc cd -recoil'],
      ['/riven grade kuva bramma cc cd', 'grade | weapon=kuva_bramma | bonuses=cc cd'],
      ['/riven grade weapon:Rubico bonuses:cc cd curse:zoom', 'grade | weapon=rubico | bonuses=cc cd | curse=zoom'],
      ['/riven find rubico cc cd 300p in game', 'find | weapon=rubico | bonuses=cc cd | max_price=300 | in_game=true'],
      ['/riven find rubico cc cd max_price:300', 'find | weapon=rubico | bonuses=cc cd | max_price=300'],
      ['/riven watch rubico cc cd -zoom 300', 'watch | weapon=rubico | bonuses=cc cd | max_price=300 | curse=zoom'],
      ['/lfg eidolon hunt', 'activity=Eidolon hunt'],
      ['/lfg eidolon hunt need a healer', 'activity=Eidolon hunt | details=need a healer'],
      ['/lfg kuva survival', 'activity=kuva survival'],
      ['/lfg kuva survival\nbring nekros', 'activity=kuva survival | details=bring nekros'],
      ['/lfg sortie size 3 expires 2h', 'activity=Sortie | size=3 | expires=2h'],
      ['/lfg activity:Kuva survival details:bring nekros size:3', 'activity=Kuva survival | details=bring nekros | size=3'],
      ['/remindme set 2h feed the kubrow', 'set | when=2h | message=feed the kubrow'],
      ['/remindme 2h feed the kubrow', 'set | when=2h | message=feed the kubrow'],
      ['/remindme set tomorrow 9am check the 2h timer', 'set | when=tomorrow 9am | message=check the 2h timer'],
      ['/remindme set 24.12.2026 20:00 christmas', 'set | when=24.12.2026 20:00 | message=christmas'],
      ['/remindme set feed the kubrow in 2h', 'set | when=in 2h | message=feed the kubrow'],
      ['/remindme set wedding tomorrow', 'set | when=tomorrow | message=wedding'],
      ['/remindme set message: feed it when: 3 days', 'set | when=3 days | message=feed it'],
      ['/giveaway start 100 platinum 2d', 'start | prize=100 platinum | duration=2d'],
      ['/giveaway start 100 platinum 1 day 12 hours #general', 'start | prize=100 platinum | duration=1d 12h | channel=300000000000000001'],
      ['/giveaway start Wisp Prime set 2d 3 winners', 'start | prize=Wisp Prime set | duration=2d | winners=3'],
      ['/event create Eidolon hunt 2h', 'create | title=Eidolon hunt | when=2h'],
      ['/event create Raid night 2026-12-24 20:00 #general', 'create | title=Raid night | when=2026-12-24 20:00 | channel=300000000000000001'],
      ['/event create Raid night 2h\nBring your best frames.\nBe on time.', 'create | title=Raid night | when=2h | description=Bring your best frames.\nBe on time.'],
      ['/event create "Raid 2h" 1d', 'create | title=Raid 2h | when=1d'],
      ['/event create title:Raid when:2h ends:90m repeat:weekly', 'create | title=Raid | when=2h | ends=90m | repeat=7'],
      ['/activity set Sortie #sortie-squads', 'set | name=sortie | channel=300000000000000002'],
      ['/activity set Sortie https://example.com/a.png', 'set | name=sortie | image=https://example.com/a.png'],
      ['/activity clear Sortie picture', 'clear | name=sortie | what=image'],
      ['/clan whois Excalibur', 'whois | ign=Excalibur'],
      [`/clan <@${BOB}>`, `whois | user=${BOB}`],
      ['/roles add @role Platform', 'add | role=400000000000000001 | group=Platform'],
      ['/roles add @role "Ping me" "Event pings" 🔔', 'add | role=400000000000000001 | group=Ping me | label=Event pings | emoji=🔔'],
    ]),
  );

  it(
    'reads warnings, bans and locks without mistaking the reason',
    reads([
      [`/warn <@${BOB}> please read #general`, `user=${BOB} | reason=please read #general`],
      [`/timeout <@${BOB}> 10m spamming 5 times`, `user=${BOB} | duration=10m | reason=spamming 5 times`],
      [`/timeout <@${BOB}> 1 hour`, `user=${BOB} | duration=1h`],
      [`!ban <@${BOB}> last 7 days of spam`, `user=${BOB} | reason=last 7 days of spam`],
      [`!ban <@${BOB}> spam delete_messages:Last 7 days`, `user=${BOB} | reason=spam | delete_messages=604800`],
      ['!kick @bob spam', `user=${BOB} | reason=spam`],
      ['/lock because of spam in #general', 'reason=because of spam in #general'],
      ['/lock #general because of spam', 'channel=300000000000000001 | reason=because of spam'],
      ['/unban bobby he said sorry', `user=${ANN} | reason=he said sorry`],
      [`/unban ${BOB}`, `user=${BOB}`],
    ]),
  );
});

describe('typed commands: files and defaults', () => {
  it('puts the files of the message into the options for files', async () => {
    assert.equal(await given('/riven scan', ['a']), 'scan | image=a');
    assert.equal(await given('/riven', ['a', 'b']), 'scan | image=a | compare=b');
    assert.equal(await given('/setup ssroles #general', ['a']), 'ssroles | channel=300000000000000001 | reference=a');
    assert.equal(await given('/backup import', ['f']), 'import | file=f');
    assert.match(await given('/riven scan'), /needs \*\*image\*\*: a file/);
  });

  it('does something useful when only the name is typed', reads([
    ['/track', 'list'],
    ['/remindme', 'list'],
    ['/clan', 'info'],
    ['/setup', 'show'],
  ]));

  it('looks a reminder up by its text', async () => {
    assert.equal(await given('/remindme cancel kubrow'), 'cancel | reminder=3');
    assert.equal(await given('/remindme cancel 4'), 'cancel | reminder=4');
    assert.match(await given('/remindme cancel feed the'), /Which one\?[\s\S]*`3`[\s\S]*`4`/);
    assert.match(await given('/remindme cancel dentist'), /found nothing called `dentist`/);
  });
});

describe('typed commands: what does not fit', () => {
  const fails = async (line: string, why: RegExp) => {
    const p = await read(line);
    assert.equal(p.ok, false, `${line} → ${await given(line)}`);
    assert.match((p as { problem: string }).problem, why, line);
  };

  it('says what is missing', async () => {
    await fails('/price', /`\/price` needs \*\*item\*\*/);
    await fails('/track price nova prime set', /needs \*\*below\*\*: a number/);
    await fails('/remindme set feed the kubrow', /needs \*\*when\*\*/);
    await fails('/remindme set tomorrow 9am', /needs \*\*message\*\*/);
    await fails(`/warn <@${BOB}>`, /needs \*\*reason\*\*/);
    await fails('/warn bob spam', /needs \*\*user\*\*: a member, like @name/);
    await fails('/timeout @bob spamming', /needs \*\*duration\*\*/);
    await fails('/event create Raid night', /needs \*\*when\*\*/);
  });

  it('never drops a word it does not understand', async () => {
    await fails('/wf fissures axi foo', /`foo`/);
    await fails('/birthday set 12 3', /`3`.*month|month.*one of/s);
    await fails(`/birthday remove <@${BOB}>`, /needs nothing after it/);
    await fails('/purge ten', /`ten`/);
    await fails('/leaderboard 2 3', /`3`/);
    await fails('/purge 50 50', /`50`/);
  });

  it('keeps to the limits of an option', async () => {
    await fails('/vc limit 120', /between 0 and 99/);
    await fails('/track price nova prime set 0', /between 1 and 100,000/);
    await fails(`/warn <@${BOB}> ${'x'.repeat(501)}`, /at most 500 characters/);
    await fails('/setup feed fissures lounge', /wrong kind of channel/);
    await fails('/rank twin', /Two members are called twin/);
    await fails('/wf bounties foo', /one of: Ostrons/);
    await fails('/wf bounties syndicate:foo', /`foo` doesn't fit \*\*syndicate\*\*/);
  });

  it('points to the part of a command that was meant', async () => {
    await fails('/wf', /cycles.*fissures/);
    await fails('/wf arch', /`archon`, .*`archimedea`/);
    await fails('/remindme cancle 3', /Did you mean `\/remindme cancel`/);
    await fails('/clan rooster', /Did you mean `\/clan roster`/);
    await fails('/clan foo', /`\/clan` has no `foo`/);
  });
});

describe('typed commands: examples', () => {
  const paths = shapes.flatMap((c): { command: CommandShape; sub: CommandOption | null; path: string }[] => {
    const subs = (c.options ?? []).filter((o) => o.type === ApplicationCommandOptionType.Subcommand);
    return subs.length ? subs.map((sub) => ({ command: c, sub, path: `${c.name} ${sub.name}` })) : [{ command: c, sub: null, path: c.name }];
  });

  it('has an example for every command that needs something, and each one works', async () => {
    for (const { command, sub, path } of paths) {
      const needs = ((sub ?? command).options ?? []).some((o) => o.required);
      const example = EXAMPLES[path];
      // The setup commands that only name a channel explain themselves.
      if (!example) {
        assert.ok(!needs || command.name === 'setup', `${path} needs an example`);
        continue;
      }
      const files = /scan|import/.test(path) ? ['file'] : [];
      const p = await read(example.replace('…', 'x'), files);
      assert.ok(p.ok, `${example}: ${p.ok ? '' : p.problem}`);
      assert.equal(`${command.name}${p.sub ? ` ${p.sub}` : ''}`, path, example);
    }
    for (const path of Object.keys(EXAMPLES)) assert.ok(paths.some((p) => p.path === path), `${path} is no command`);
  });

  it('shows how a command is written', () => {
    const track = shapes.find((c) => c.name === 'track')!;
    assert.equal(usage(track, track.options!.find((o) => o.name === 'price')!), '/track price <item> <below>');
    assert.match(howTo(track, 'price'), /`\/track price <item> <below>`, for example `\/track price arcane energize 100`/);
    assert.match(howTo(track, null), /\/help track/);
    assert.equal(usage(shapes.find((c) => c.name === 'ban')!, null), '!ban <@user> [reason] [delete_messages]');
  });

  it('understands every command that a text of Ordis tells people to type', async () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
    const names = new Set(shapes.map((c) => c.name));
    let checked = 0;
    for (const file of files('src')) {
      if (/[\\/]fluxer[\\/]/.test(file)) continue;
      const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
      for (const m of source.matchAll(/\\?`(\/([a-z]+)(?: [^`\\]*)?)\\?`/g)) {
        if (!names.has(m[2]!)) continue;
        const line = m[1]!.replace(/\$\{[^}]*(?:id|ID)\}/g, '3').replace(/\$\{[^}]*\}/g, 'Nova Prime Set');
        const p = await read(line);
        // A hint that only names the command may leave out what goes after it, and one may end with the option to fill in.
        if (!p.ok) assert.match(p.problem, /needs \*\*|Say what you need/, `${file}: ${line} → ${p.problem}`);
        checked++;
      }
    }
    assert.ok(checked > 60, `only ${checked} found`);
  });
});

describe('typed commands: choices', () => {
  type Shape = CommandOption & { options?: CommandOption[] };
  const T = ApplicationCommandOptionType;
  const parts = shapes.flatMap((c) => {
    const subs = (c.options ?? []).filter((o) => o.type === T.Subcommand);
    return (subs.length ? subs : [null]).map((sub: Shape | null) => ({ command: c, sub, options: (sub ?? c).options ?? [] }));
  });
  /** Something that fits an option, to fill in what a command needs besides the choice. */
  const fill = (o: CommandOption): string =>
    o.choices?.length ? o.choices[0]!.name : o.type === T.User ? `<@${BOB}>` : o.type === T.Role ? '<@&400000000000000001>' : o.type === T.Channel ? '<#300000000000000001>' : o.type === T.Integer ? String(Math.max(1, o.min_value ?? 1)) : o.name === 'when' ? '2h' : 'something';

  it('takes every choice of every command by its name and by its value', async () => {
    let checked = 0;
    for (const { command, sub, options } of parts) {
      const files = options.filter((o) => o.type === T.Attachment && o.required).map(() => 'file');
      const freeText = options.some((o) => o.type === T.String && !o.choices?.length && !o.autocomplete);
      for (const o of options) {
        const others = options.filter((x) => x !== o && x.required && x.type !== T.Attachment);
        for (const choice of o.choices ?? []) {
          for (const word of [choice.name, String(choice.value)]) {
            const named = [...others.map((x) => `${x.name}:${fill(x)}`), `${o.name}:${word}`].join(' ');
            // Beside a free text a choice has to be named, and a bare number says nothing about which option it is for.
            const bare = freeText || (typeof choice.value === 'number' && word !== choice.name) ? null : options.filter((x) => x === o || others.includes(x)).map((x) => (x === o ? word : fill(x))).join(' ');
            for (const line of [named, bare]) {
              if (line === null) continue;
              const p = await parseCommand(command, `${sub ? `${sub.name} ` : ''}${line}`, files, look);
              const got = p.ok ? p.values.find((v) => v.name === o.name)?.value : p.problem;
              assert.equal(got, choice.value, `/${command.name} ${sub?.name ?? ''} ${line}`);
              checked++;
            }
          }
        }
      }
    }
    assert.ok(checked > 200, `only ${checked} checked`);
  });

  it(
    'reads how often an event repeats beside its time',
    reads([
      ['/event create Raid night 2h every week', 'create | title=Raid night | when=2h | repeat=7'],
      ['/event create Raid night 2h Every 2 weeks', 'create | title=Raid night | when=2h | repeat=14'],
      ['/event create Raid night 2h weekly', 'create | title=Raid night | when=2h | repeat=7'],
      ['/event create Raid night 2h weekly #general', `create | title=Raid night | when=2h | repeat=7 | channel=${CHANNELS.general!.id}`],
      ['/event create Raid night every day 20:00', 'create | title=Raid night | when=20:00 | repeat=1'],
      ['/event create Raid night every friday 20:00', 'create | title=Raid night | when=friday 20:00 | repeat=7'],
      ['/event create Raid night every 4 weeks friday 20:00', 'create | title=Raid night | when=friday 20:00 | repeat=28'],
      ['/event create Sortie weekly friday 20:00', 'create | title=Sortie weekly | when=friday 20:00'],
      ['/event create Daily 2h', 'create | title=Daily | when=2h'],
      ['/event create Raid night 2h', 'create | title=Raid night | when=2h'],
    ]),
  );

  it(
    'leaves the words of a reason alone',
    reads([
      [`!ban <@${BOB}> spamming the last 24 hours`, `user=${BOB} | reason=spamming the last 24 hours`],
      [`!ban <@${BOB}> spamming delete_messages:last 24 hours`, `user=${BOB} | reason=spamming | delete_messages=86400`],
    ]),
  );
});

describe('typed commands: times and typing mistakes', () => {
  it('tells a time from a title', () => {
    for (const t of ['2h', '1d 4h', 'in 45m', '3 days', 'tomorrow', 'tomorrow 9am', 'friday 20:00', 'next monday 8pm', '2026-12-24 20:00', '24.12. 20:00'.replace('. 20', '.2026 20'), '21:00', '1798142400']) assert.ok(isTime(t), t);
    for (const t of ['wedding', 'sunset', 'monster', 'raid', '5', 'raid 2h', 'Eidolon hunt 5', 'friday raid']) assert.ok(!isTime(t), t);
  });

  it('knows a typing mistake from another word', () => {
    for (const [a, b] of [['prise', 'price'], ['remidnme', 'remindme'], ['trakc', 'track'], ['alecafraem', 'alecaframe']]) assert.ok(isNear(a!, b!), `${a} ${b}`);
    for (const [a, b] of [['price', 'price'], ['wf', 'vc'], ['item', 'now'], ['play', 'purge'], ['lock', 'clan']]) assert.ok(!isNear(a!, b!), `${a} ${b}`);
  });
});
