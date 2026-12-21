import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { PermissionFlagsBits as P } from 'discord.js';
import { INVITE_PERMISSIONS } from '../../src/fluxer/invite.js';
import { type Ordis, answerTo, outside, startOrdis, textOf, written } from './ordis.js';
import { type Channel, FluxerServer, type Message, type Role, type User, sleep, until } from './server.js';

/**
 * Buttons are reactions, menus are lists to answer, and forms are questions. The bot has what its invitation asks for here, without
 * Administrator: whoever leaves that out gets a bot that does all of this.
 */
describe('buttons, menus and forms on Fluxer', () => {
  let server: FluxerServer;
  let ordis: Ordis;
  let general: Channel;
  let staffRoom: Channel;
  let owner: User;
  let mia: User;
  let tom: User;
  let pc: Role;

  before(async () => {
    server = await FluxerServer.start({ permissions: INVITE_PERMISSIONS.filter((p) => p !== P.Administrator).reduce((a, b) => a | b, 0n) });
    owner = server.owner;
    general = server.addChannel('general');
    staffRoom = server.addChannel('staff-room');
    pc = server.addRole('PC');
    mia = server.addMember('mia', { user: { global_name: 'Mia' } });
    tom = server.addMember('tom');
    for (const r of server.members.get(server.bot.id)!.roles) server.roles.get(r)!.position = 50;
    ordis = await startOrdis(server);
  });
  after(async () => {
    await ordis?.stop();
    await server?.close();
  });

  /** The newest post of Ordis in a channel that says this. */
  const post = (where: Channel | User, words: RegExp) => until(() => written(server, where).findLast((m) => words.test(textOf(m))), `a message with ${words}`);
  const says = (m: Message, words: RegExp) => until(() => words.test(textOf(m)), `${words} in "${textOf(m)}"`);
  /** The reactions under a message are complete, and only the bot's are left. */
  const settled = async (m: Message, wanted: string[]) => {
    await until(() => server.under(m).length === wanted.length, `${wanted.join(' ')} under the message`);
    await until(() => (server.reactions.get(m.id) ?? []).every((r) => r.users.length === 1 && r.users[0] === server.bot.id), 'the reactions of others to be taken back');
    assert.deepEqual(server.under(m), wanted);
  };
  /** Two taps of one person within 700 ms are one. */
  const pause = () => sleep(720);

  it('answers an invitation to an event by reaction', async () => {
    server.say(owner, general, '/event create title:"Eidolon hunt" when:2h description:Bring your lures');
    const event = await post(general, /Eidolon hunt/);
    assert.match(textOf(event), /Tap a reaction below\n✅ Going · 🤔 Maybe · ❌ Can't/);
    await settled(event, ['✅', '🤔', '❌']);
    // Fluxer has no events of its own to look them up in: the post is pinned, without the notice about it.
    await until(() => event.pinned, 'the pin');
    await until(() => !server.of(general).some((m) => m.type === 6), 'the notice to go');

    server.tap(mia, event, '✅');
    await says(event, new RegExp(`Going \\(1\\)\\n<@${mia.id}>`));
    server.tap(tom, event, '🤔');
    await says(event, new RegExp(`Maybe \\(1\\)\\n<@${tom.id}>`));
    server.tap(mia, event, '❌');
    await says(event, new RegExp(`Can't make it \\(1\\)\\n<@${mia.id}>`));
    assert.match(textOf(event), /Going \(0\)/);
    await settled(event, ['✅', '🤔', '❌']);

    server.say(owner, general, '/event cancel 1');
    await says(event, /cancel/i);
    await until(() => !event.pinned, 'the pin to go');
    await until(() => server.under(event).length === 0, 'the buttons to go');
  });

  it('counts two quick taps as one, and taking the reaction away in between as none', async () => {
    server.say(owner, general, '/giveaway start 100 platinum 2d');
    const gift = await post(general, /Giveaway: 100 platinum/);
    await settled(gift, ['🎉']);
    server.tap(tom, gift, '🎉');
    server.tap(tom, gift, '🎉');
    await says(gift, /Entries\n1/);
    await settled(gift, ['🎉']);
    assert.match(textOf(gift), /Entries\n1/);
    await pause();
    server.tap(tom, gift, '🎉');
    await says(gift, /Entries\n0/);
    await settled(gift, ['🎉']);
  });

  it('puts a squad together', async () => {
    server.say(mia, general, '/lfg eidolon hunt');
    const squad = await post(general, /LFG: Eidolon hunt/);
    await settled(squad, ['✅', '🚪', '🔒']);
    server.tap(tom, squad, '✅');
    await says(squad, /Squad \(2\/4\)/);
    const no = await answerTo(server, tom, () => server.tap(tom, squad, '🔒'));
    assert.match(textOf(no), /⚠️/, 'who is not the host is told so in private');
    assert.doesNotMatch(textOf(squad), /closed/i);
    server.tap(tom, squad, '🚪');
    await says(squad, /Squad \(1\/4\)/);
    server.tap(mia, squad, '🔒');
    await says(squad, /Squad closed/);
    await until(() => server.under(squad).length === 0, 'the buttons to go');
  });

  it('hands out roles from the roles panel', async () => {
    await answerTo(server, owner, () => server.say(owner, staffRoom, `/roles add <@&${pc.id}> Platform`));
    const posted = await answerTo(server, owner, () => server.say(owner, staffRoom, `/roles post <#${general.id}>`));
    assert.match(textOf(posted), /Role menu posted/);
    const panel = await post(general, /Roles and notifications/);
    await until(() => server.under(panel).length === 6, 'the six reactions');
    const [first] = server.under(panel);
    const got = await answerTo(server, mia, () => server.tap(mia, panel, first!));
    assert.match(textOf(got), /You now have \*\*PC\*\*/);
    assert.deepEqual(server.members.get(mia.id)!.roles, [pc.id]);
    await pause();
    await answerTo(server, mia, () => server.tap(mia, panel, first!));
    assert.deepEqual(server.members.get(mia.id)!.roles, []);
  });

  it('gives a notification out and takes it back from the private list', async () => {
    const panel = await post(general, /Roles and notifications/);
    await answerTo(server, mia, () => server.tap(mia, panel, '📅'));
    await answerTo(server, mia, () => server.tap(mia, panel, '🗓️'));
    const mine = await answerTo(server, mia, () => server.tap(mia, panel, '📋'));
    assert.match(textOf(mine), /Your notifications · 2\/15/);
    assert.match(textOf(mine), /`1` .*\n`2` /);
    await until(() => server.under(mine).length === 2, 'a number to tap for each');
    assert.deepEqual(server.under(mine), ['1️⃣', '2️⃣']);
    server.tap(mia, mine, '1️⃣');
    await says(mine, /Your notifications · 1\/15/);
    await until(() => server.under(mine).length === 1, 'the second number to go');
    // Typed instead of tapped, and with the list of before a restart.
    await ordis.stop();
    ordis = await startOrdis(server, { after: ordis });
    server.say(mia, null, '1');
    await says(mine, /Your notifications · 0\/15/);
    assert.equal(ordis.ctx.store.listTrackers(server.guildId, mia.id).length, 0);
  });

  it('takes an answer that is there before Fluxer has confirmed what it answers', async () => {
    const panel = await post(general, /Roles and notifications/);
    await answerTo(server, mia, () => server.tap(mia, panel, '📅'));
    server.lag = { method: 'POST', path: /^\/channels\/\d+\/messages$/, ms: 200 };
    try {
      const mine = await answerTo(server, mia, () => server.tap(mia, panel, '📋'));
      assert.match(textOf(mine), /Your notifications · 1\/15/);
      server.say(mia, null, '1');
      await says(mine, /Your notifications · 0\/15/);

      const first = await answerTo(server, owner, () => server.say(owner, staffRoom, `/sticky set <#${general.id}>`));
      assert.match(textOf(first), /1 of 3/);
      assert.match(textOf(await answerTo(server, owner, () => server.say(owner, null, 'Hello'))), /2 of 3/);
      assert.match(textOf(await answerTo(server, owner, () => server.say(owner, null, 'cancel'))), /Nothing was changed/);
    } finally {
      server.lag = null;
    }
  });

  it('keeps every tick when a member ticks several options right after each other', async () => {
    const relic = { vaulted: false, rare1: 'Saryn Prime Neuroptics', uncommon1: 'Saryn Prime Chassis', uncommon2: 'Forma Blueprint', common1: 'Saryn Prime Blueprint', common2: 'Saryn Prime Systems', common3: 'Forma Blueprint' };
    const parts = Object.fromEntries(['Blueprint', 'Chassis', 'Neuroptics', 'Systems'].map((p) => [`Saryn Prime ${p}`, { count: 1, ducats: 15 }]));
    outside.set('https://api.warframestat.us/wfinfo/filtered_items', () => Response.json({ relics: { Lith: { S14: relic } }, eqmt: { 'Saryn Prime': { type: 'Warframes', vaulted: false, parts } }, ignored_items: {} }));
    outside.set('https://api.warframestat.us/wfinfo/prices', () => Response.json([{ name: 'Saryn Prime Set', custom_avg: 85 }]));
    const card = await answerTo(server, tom, () => server.say(tom, null, '/wishlist add saryn'));
    assert.match(textOf(card), /Tick the parts you already have/);
    await until(() => server.under(card).length === 4, 'a number to tap for each part');
    const have = () => [...ordis.ctx.store.listWishes(server.guildId, tom.id)[0]!.have].sort().join(', ');
    const names = [...textOf(card).matchAll(/^`\d` ▫️ (Saryn Prime \w+)/gm)].map((m) => m[1]!);
    assert.equal(names.length, 4, textOf(card));
    // The card is redrawn a moment after the pick, as it is when prices have to be read: until then it shows the old ticks.
    server.lag = { method: 'PATCH', path: /^\/channels\/\d+\/messages\/\d+$/, ms: 150 };
    try {
      for (const number of ['1️⃣', '2️⃣', '4️⃣']) server.tap(tom, card, number);
      await until(() => have() === [names[0]!, names[1]!, names[3]!].sort().join(', '), 'three ticks');
      server.say(tom, null, '2');
      server.say(tom, null, '3, 4');
      await until(() => have() === [names[0]!, names[2]!].sort().join(', '), 'the ticks both answers leave');
      await until(() => /Still needed\*\* · 2 of 4/.test(textOf(card)), 'the card to say so');
      server.say(tom, null, 'none');
      await until(() => /Still needed\*\* · 4 of 4/.test(textOf(card)), 'no ticks');
      assert.equal(have(), '');
    } finally {
      server.lag = null;
    }
  });

  it('takes a tap in an old private message after a restart', async () => {
    const panel = await post(general, /Roles and notifications/);
    await answerTo(server, tom, () => server.tap(tom, panel, '📅'));
    const mine = await answerTo(server, tom, () => server.tap(tom, panel, '📋'));
    await until(() => server.under(mine).length === 1, 'the number');
    server.tap(tom, mine, '1️⃣');
    await says(mine, /Your notifications · 0\/15/);
    // The reaction can't be taken back in private: taking it away is the next tap, once there is something to take.
    assert.ok(server.reactions.get(mine.id)?.some((r) => r.users.includes(tom.id)) ?? false);
  });

  it('asks before it clears a channel', async () => {
    const yard = server.addChannel('yard');
    for (let i = 0; i < 4; i++) server.say(mia, yard, `line ${i}`);
    const ask = await answerTo(server, owner, () => server.say(owner, yard, '/purge all'));
    assert.match(textOf(ask), new RegExp(`<#${yard.id}>`));
    await until(() => server.under(ask).length === 2, 'yes and no');
    assert.equal(server.of(yard).length, 4);
    const yes = server.under(ask)[0]!;
    server.tap(owner, ask, yes);
    await until(() => server.of(yard).length === 0, 'the channel to be empty');
    await until(() => server.under(ask).length === 0, 'the question to be settled');
  });

  it('asks the fields of a form one after the other', async () => {
    const q1 = await answerTo(server, owner, () => server.say(owner, staffRoom, `/sticky set <#${general.id}>`));
    assert.match(textOf(q1), /New sticky message\*\* · 1 of 3/);
    const long = await answerTo(server, owner, () => server.say(owner, null, 'x'.repeat(201)));
    assert.match(textOf(long), /That is 201 characters and 200 fit/);
    const q2 = await answerTo(server, owner, () => server.say(owner, null, 'Welcome!'));
    assert.match(textOf(q2), /2 of 3/);
    assert.match(textOf(await answerTo(server, owner, () => server.say(owner, null, 'skip'))), /This one is needed/);
    // A restart in the middle loses nothing.
    await ordis.stop();
    ordis = await startOrdis(server, { after: ordis });
    const q3 = await answerTo(server, owner, () => server.say(owner, null, 'Read the **rules** first.'));
    assert.match(textOf(q3), /3 of 3/);
    const done = await answerTo(server, owner, () => server.say(owner, null, 'skip'));
    assert.match(textOf(done), /Saved in/);
    const sticky = await post(general, /Read the \*\*rules\*\* first/);
    assert.match(textOf(sticky), /Welcome!/);

    // With what is there already in it: a question that is skipped keeps it.
    const edit = await answerTo(server, owner, () => server.say(owner, staffRoom, `/sticky edit <#${general.id}>`));
    assert.match(textOf(edit), /Now:\n> Welcome!/);
    for (const [text, next] of [['empty', /Now:\n> Read the \*\*rules\*\* first/], ['skip', /3 of 3/], ['skip', /Saved in/]] as const) {
      assert.match(textOf(await answerTo(server, owner, () => server.say(owner, null, text))), next);
    }
    const { title, content } = ordis.ctx.store.getSticky(general.id)!;
    assert.deepEqual([title, content], [null, 'Read the **rules** first.']);

    await answerTo(server, owner, () => server.say(owner, staffRoom, `/sticky edit <#${general.id}>`));
    assert.match(textOf(await answerTo(server, owner, () => server.say(owner, null, 'cancel'))), /Nothing was changed/);
    server.say(owner, null, 'and this is no answer any more');
    await sleep(100);
    assert.equal(ordis.ctx.store.getSticky(general.id)!.content, 'Read the **rules** first.');
  });

  it('says so when a form or a menu cannot be sent to a member', async () => {
    const boss = server.addMember('boss', { roles: [server.addRole('Staff', { permissions: P.ManageGuild | P.ManageMessages }).id] });
    server.closedDms.add(boss.id);
    await until(() => ordis.client.guilds.cache.get(server.guildId)!.members.cache.has(boss.id), 'the member');
    const errors: unknown[] = [];
    const real = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      const note = await answerTo(server, staffRoom, () => server.say(boss, staffRoom, `/sticky set <#${general.id}>`));
      assert.match(textOf(note), new RegExp(`^<@${boss.id}> 📪 I could not send you a direct message`));
      const panel = await post(general, /Roles and notifications/);
      const told = await answerTo(server, general, () => server.tap(boss, panel, '📋'));
      assert.match(textOf(told), /📪 I could not send you a direct message/);
    } finally {
      console.error = real;
    }
    assert.deepEqual(errors, [], 'a closed door is no error of the bot');
  });

  it('leaves the taps of people outside the server alone', async () => {
    const panel = await post(general, /Roles and notifications/);
    const gone = server.addMember('gone');
    await until(() => ordis.client.guilds.cache.get(server.guildId)!.members.cache.has(gone.id), 'the member');
    await answerTo(server, gone, () => server.tap(gone, panel, '📅'));
    const mine = await answerTo(server, gone, () => server.tap(gone, panel, '📋'));
    await until(() => server.under(mine).length === 1, 'the number');
    server.leave(gone);
    await until(() => !ordis.client.guilds.cache.get(server.guildId)!.members.cache.has(gone.id), 'the member to leave');
    server.tap(gone, mine, '1️⃣');
    await sleep(150);
    assert.match(textOf(mine), /Your notifications · 1\/15/);
  });

  it('puts its reactions back when somebody clears them', async () => {
    const panel = await post(general, /Roles and notifications/);
    const wanted = server.under(panel);
    server.reactions.set(panel.id, []);
    server.dispatch('MESSAGE_REACTION_REMOVE_ALL', { channel_id: general.id, message_id: panel.id, guild_id: server.guildId }, general.id);
    await until(() => server.under(panel).length === wanted.length, 'the reactions to come back');
    assert.deepEqual(server.under(panel), wanted);
  });

  it('forgets the buttons of a message that was deleted', async () => {
    const panel = await post(general, /Roles and notifications/);
    const row = () => ordis.ctx.store.db.prepare('SELECT message_id FROM fluxer_controls WHERE message_id = ?').get(panel.id);
    assert.ok(row());
    server.deleteMessage(owner, panel);
    await until(() => !row(), 'the controls to be forgotten');
  });

  it('made no request Fluxer would refuse', () => {
    assert.deepEqual(server.refusals.filter((r) => !/CANNOT_SEND_MESSAGES_TO_USER|^GET \/guilds\/\d+\/members\/\d+ 404/.test(r)), []);
  });
});
