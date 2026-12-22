import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it, mock } from 'node:test';
import { MessageReferenceType, PermissionFlagsBits as P } from 'discord.js';
import { SS_EXAMPLE_PATH } from '../../src/discord/identity.js';
import { ocr } from '../../src/ssroles/ocr.js';
import { exampleCard } from '../example-card.js';
import { type Ordis, answerTo, startOrdis, textOf, written } from './ordis.js';
import { type Channel, FluxerServer, type Message, type Role, type User, sleep, until } from './server.js';

/** What people type, and what the real bot does with it on a simulated Fluxer server. */
describe('commands on Fluxer', () => {
  let server: FluxerServer;
  let ordis: Ordis;
  let general: Channel;
  let staffRoom: Channel;
  let owner: User;
  let mia: User;
  let mod: User;
  let modRole: Role;

  before(async () => {
    server = await FluxerServer.start();
    owner = server.owner;
    general = server.addChannel('general');
    staffRoom = server.addChannel('staff-room');
    modRole = server.addRole('Moderator', { permissions: P.ManageMessages | P.ModerateMembers | P.KickMembers });
    mia = server.addMember('mia', { user: { global_name: 'Mia' } });
    mod = server.addMember('mod', { roles: [modRole.id] });
    server.members.get(server.bot.id)!.roles.forEach((r) => (server.roles.get(r)!.position = 50));
    ordis = await startOrdis(server);
  });
  after(async () => {
    await ordis?.stop();
    await server?.close();
  });

  const isThere = (m: Message): boolean => server.of(m.channel_id).some((x) => x.id === m.id);
  /** Time for something that must not happen. */
  const quiet = () => sleep(150);
  const asks = (user: User, text: string, where: Channel | null = general, more?: { files?: string[]; reply?: Message }) => () => server.say(user, where, text, more);

  it('sends the help as a private message and marks the command', async () => {
    let command!: Message;
    const help = await answerTo(server, mia, () => (command = server.say(mia, general, '/help')));
    const text = textOf(help);
    assert.match(text, /\/price/);
    assert.match(text, /\/remindme/);
    assert.doesNotMatch(text, /\/setup|\/purge|\/backup/, 'a member sees no staff commands');
    await until(() => server.under(command).includes('📬'), 'the mark on the command');

    const forStaff = textOf(await answerTo(server, owner, asks(owner, '/help')));
    assert.match(forStaff, /\/setup/);
    assert.match(forStaff, /!ban/);
  });

  it('explains one command with its options and an example', async () => {
    const help = textOf(await answerTo(server, mia, asks(mia, '/help track')));
    assert.match(help, /\/track price <item> <below>/);
    assert.match(help, /arcane energize/i);
  });

  it('answers in the channel with a reply when everybody may read it', async () => {
    let command!: Message;
    const event = await answerTo(server, general, () => (command = server.say(owner, general, '/event create Eidolon hunt 2h')));
    assert.equal(event.author.id, server.bot.id);
    // The post of the event stands for itself; the answer to the command is the reply below it.
    const reply = await until(() => written(server, general).find((m) => m.message_reference?.message_id === command.id), 'the reply');
    assert.equal(reply.message_reference!.type ?? MessageReferenceType.Default, 0);
    assert.ok(!reply.mentions?.length, 'the reply pings nobody');
  });

  it('shows a short answer for one member as a note that goes away by itself', async () => {
    let command!: Message;
    const note = await answerTo(server, general, () => (command = server.say(mia, general, '/remindme 2h feed the kubrow')));
    assert.match(textOf(note), /feed the kubrow/);
    assert.equal(note.message_reference?.message_id, command.id);
    assert.equal(note.flags & (1 << 12), 1 << 12, 'nobody gets a sound for it');
    await ordis.fluxer.api.settled(general.id);
    await ordis.fluxer.tidy(Date.now() + 5 * 60_000);
    assert.ok(!isThere(note));
    assert.ok(isThere(command), 'the command of a member stays');
  });

  it('sends a longer answer for one member privately', async () => {
    const before = written(server, general).length;
    const card = await answerTo(server, mia, asks(mia, '/track list'));
    assert.match(textOf(card), /Your trackers/);
    assert.equal(written(server, general).length, before);
  });

  it('takes a staff command out of the channel and answers it privately', async () => {
    let command!: Message;
    const settings = await answerTo(server, owner, () => (command = server.say(owner, staffRoom, '/setup show')));
    assert.match(textOf(settings), /Bot settings/);
    assert.ok(!isThere(command));
    assert.equal(server.of(staffRoom).length, 0);
  });

  it('sets up the screenshot roles, and says which clan card he compares with', async () => {
    const reader = mock.method(ocr, 'recognize', async () => exampleCard);
    const shots = server.addChannel('screenshots');
    await until(() => ordis.client.channels.cache.has(shots.id), 'the channel');
    const setup = async (files: { name: string; bytes: Uint8Array; type: string }[] = []) => textOf(await answerTo(server, owner, () => server.say(owner, staffRoom, `/setup ssroles <#${shots.id}>`, { files })));

    assert.match(await setup(), /^You gave me no profile card, so I learned the emblem of \*\*The Rats Den 69#043\*\* from the example card in the guide\. /);
    assert.match(await setup(), /^I go on comparing with the clan card of \*\*The Rats Den 69#043\*\* I learned before\.\n/);
    const shown = await setup([{ name: 'card.png', bytes: readFileSync(SS_EXAMPLE_PATH), type: 'image/png' }]);
    assert.match(shown, /^Learned the clan card of \*\*The Rats Den 69#043\*\* from 1 screenshot: .*\nNo screenshot is saved\.\n/);
    assert.equal(reader.mock.callCount(), 2, 'the example once, and the picture he was given');
    assert.deepEqual(written(server, shots).map((m) => m.embeds[0]!.title), ['🖼️ Get your roles from a screenshot']);
    reader.mock.restore();
  });

  it('refuses a staff command to a member and names the permission', async () => {
    let command!: Message;
    const note = await answerTo(server, general, () => (command = server.say(mia, general, '/purge 5')));
    assert.match(textOf(note), /^⚠️ `\/purge` is for staff: it needs the Manage messages permission\.$/);
    assert.ok(isThere(command));
    const both = textOf(await answerTo(server, general, asks(mia, '/setup show')));
    assert.match(both, /it needs the Manage community permission/);
  });

  it('says what is wrong with a command, and how it is written', async () => {
    const note = textOf(await answerTo(server, general, asks(mia, '/track price arcane energize')));
    assert.match(note, /^⚠️ `\/track price` needs \*\*below\*\*/);
    assert.match(note, /\/track price <item> <below>/);
  });

  it('gives a mistaken staff command back so it can be sent again', async () => {
    let command!: Message;
    const answer = textOf(await answerTo(server, owner, () => (command = server.say(owner, staffRoom, `/setup feed nonsense <#${general.id}>`))));
    assert.match(answer, /I don't know what `nonsense` means here/);
    assert.match(answer, new RegExp(`You wrote:\\n\`\`\`\\n/setup feed nonsense <#${general.id}>\\n\`\`\``));
    assert.ok(!isThere(command));
  });

  it('corrects a slip of the finger and leaves other slashes alone', async () => {
    const note = textOf(await answerTo(server, general, asks(mia, '/trakc list')));
    assert.match(note, /There is no `\/trakc`\. Did you mean `\/track`\?/);
    const before = server.of(general).length;
    for (const text of ['/poll pizza?', '/ is a slash', 'and/or', '!wow', '! /price', '//price x', '/purgee 5']) server.say(mia, general, text);
    await quiet();
    assert.equal(server.of(general).length, before + 7);
  });

  it('takes the commands the app keeps for itself with an exclamation mark or a mention', async () => {
    const bob = server.addMember('bob');
    const eve = server.addMember('eve');
    await until(() => ordis.client.guilds.cache.get(server.guildId)!.members.cache.has(eve.id), 'the new members');
    assert.throws(() => server.say(mod, staffRoom, `/kick <@${bob.id}>`), /for itself/);
    const answer = textOf(await answerTo(server, mod, asks(mod, `!kick <@${bob.id}> spamming`, staffRoom)));
    assert.match(answer, /bob/);
    assert.ok(!server.members.has(bob.id));
    assert.match(server.audit.at(-1)!.reason, /spamming/);
    await answerTo(server, owner, asks(owner, `<@${server.bot.id}> /ban <@${eve.id}> advertising delete_messages:1h`, staffRoom)).catch(() => {});
    await until(() => server.bans.has(eve.id) || written(server, owner).some((m) => /You wrote/.test(m.content)), 'the ban');
    assert.ok(!server.bans.has(eve.id), '"1h" is no choice, so nobody is banned by accident');
    await answerTo(server, owner, asks(owner, `<@${server.bot.id}> /ban <@${eve.id}> advertising delete_messages:last hour`, staffRoom));
    assert.match(server.bans.get(eve.id)!.reason!, /advertising/);
  });

  it('works on the member a command names, by mention, ID or @name', async () => {
    for (const who of [`<@${mia.id}>`, mia.id, '@mia', '@Mia']) {
      const answer = textOf(await answerTo(server, mod, asks(mod, `/timeout ${who} 10m`, staffRoom)));
      assert.match(answer, /10 minutes|10m/, who);
      assert.ok(Date.parse(server.members.get(mia.id)!.communication_disabled_until!) > Date.now(), who);
      server.members.get(mia.id)!.communication_disabled_until = null;
    }
    // A bare name could be the first word of a reason: nobody is timed out by accident.
    for (const who of ['Mia', '@nobody']) assert.match(textOf(await answerTo(server, mod, asks(mod, `/timeout ${who} 10m`, staffRoom))), /needs \*\*user\*\*: a member, like @name/);
    assert.equal(server.members.get(mia.id)!.communication_disabled_until, null);
  });

  it('reads the file of a command before the message with it is gone', async () => {
    let command!: Message;
    const answer = textOf(await answerTo(server, owner, () => (command = server.say(owner, staffRoom, '/backup import', { files: ['backup.json'] }))));
    // The simulated file is a picture, so it was read and found to be none; a missing file would say it could not be downloaded.
    assert.match(answer, /not a backup|valid|JSON/i);
    await until(() => !isThere(command), 'the command to go');
  });

  it('answers in a private message as in the server, without needing 📬', async () => {
    const list = await answerTo(server, mia, asks(mia, '/remindme list', null));
    assert.match(textOf(list), /feed the kubrow/);
    const note = await answerTo(server, mia, asks(mia, '/remindme 3h check the foundry', null));
    assert.match(textOf(note), /check the foundry/);
    await ordis.fluxer.tidy(Date.now() + 5 * 60_000);
    assert.ok(isThere(note), 'what stands in a private conversation stays');
    assert.match(textOf(await answerTo(server, mia, asks(mia, '/event list', null))), /works in the server only/);
  });

  it('serves the members of the server only', async () => {
    const stranger = server.addUser('stranger');
    assert.match(textOf(await answerTo(server, stranger, asks(stranger, '/price nova prime', null))), /only serves the The Rats Den 69 server|only serves the .* server: join it/);
    const before = written(server, stranger).length;
    server.say(stranger, null, '/shrugging');
    await quiet();
    assert.equal(written(server, stranger).length, before);
  });

  it('says so in the channel when somebody lets nobody write to them', async () => {
    const shy = server.addMember('shy');
    server.closedDms.add(shy.id);
    await until(() => ordis.client.guilds.cache.get(server.guildId)!.members.cache.has(shy.id), 'the member');
    const note = await answerTo(server, general, asks(shy, '/help'));
    assert.match(textOf(note), /could not send you a direct message/);
  });

  it('gives no XP for a command', async () => {
    const newcomer = server.addMember('newcomer');
    const xp = () => ordis.ctx.store.getMemberXp(server.guildId, newcomer.id)?.xp ?? 0;
    await answerTo(server, newcomer, asks(newcomer, '/track list'));
    await quiet();
    assert.equal(xp(), 0);
    server.say(newcomer, general, 'hello everybody, nice to be here');
    await until(xp, 'XP for a real message');
  });

  it('made no request Fluxer would refuse, but for the closed door and the question who somebody is', () => {
    assert.deepEqual(server.refusals.filter((r) => !/CANNOT_SEND_MESSAGES_TO_USER|^GET \/guilds\/\d+\/members\/\d+ 404/.test(r)), []);
  });
});
