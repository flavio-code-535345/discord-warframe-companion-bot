import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import { PermissionFlagsBits as P, PermissionsBitField } from 'discord.js';
import { INVITE_PERMISSIONS } from '../../src/fluxer/invite.js';
import { xpForLevel } from '../../src/leveling/xp.js';
import { setupHoneypot } from '../../src/moderation/honeypot.js';
import { resetRivenLists } from '../../src/rivens/market.js';
import { ocr } from '../../src/ssroles/ocr.js';
import type { OcrLine } from '../../src/ssroles/parse.js';
import { ssTimings } from '../../src/ssroles/service.js';
import { type Ordis, answerTo, outside, startOrdis, textOf, written } from './ordis.js';
import { type Channel, FluxerServer, type Message, type User, sleep, until } from './server.js';

/** What happens in the server without anybody typing a command, with a bot that is no administrator. */
describe('life in a Fluxer server', () => {
  let server: FluxerServer;
  let ordis: Ordis;
  let general: Channel;
  let staff: Channel;
  let log: Channel;
  let squads: Channel;
  let mia: User;
  let tom: User;

  const settings = (patch: Parameters<Ordis['ctx']['store']['updateSettings']>[1]) => void ordis.ctx.store.updateSettings(server.guildId, patch);
  const logged = () => written(server, log).map(textOf);
  const voiceRoom = (name: RegExp) => [...server.channels.values()].find((c) => c.type === 2 && name.test(c.name ?? ''));
  const roleNames = (user: User) => server.members.get(user.id)!.roles.map((r) => server.roles.get(r)!.name);
  /** Who may do what in a channel, in words. */
  const rules = (c: Channel) =>
    Object.fromEntries(
      server.channels.get(c.id)!.permission_overwrites!.map((o) => {
        const name = o.id === server.guildId ? '@everyone' : (server.users.get(o.id)?.username ?? server.roles.get(o.id)?.name ?? o.id);
        return [name, [...new PermissionsBitField(BigInt(o.allow)).toArray().map((x) => `+${x}`), ...new PermissionsBitField(BigInt(o.deny)).toArray().map((x) => `-${x}`)].join(' ')];
      }),
    );

  before(async () => {
    server = await FluxerServer.start({ permissions: INVITE_PERMISSIONS.reduce((all, p) => all | p, 0n) & ~P.Administrator });
    squads = server.addChannel('Squads', { type: 4 });
    general = server.addChannel('general');
    staff = server.addChannel('staff');
    log = server.addChannel('log');
    mia = server.addMember('mia', { user: { global_name: 'Mia' } });
    tom = server.addMember('tom');
    for (const r of server.members.get(server.bot.id)!.roles) server.roles.get(r)!.position = 50;
    ordis = await startOrdis(server);
    settings({ auditLogChannelId: log.id, modLogChannelId: log.id });
  });
  after(async () => {
    mock.restoreAll();
    outside.clear();
    resetRivenLists();
    await ordis?.stop();
    await server?.close();
  });

  it('answers a mention, a reply to himself and everything in his own channel', async () => {
    const answer = await answerTo(server, general, () => server.say(mia, general, `<@${server.bot.id}> what is 5*7?`));
    assert.equal(textOf(answer), '5*7 = **35**');
    assert.ok(answer.message_reference);
    const next = await answerTo(server, general, () => server.say(mia, general, '6*7', { reply: answer }));
    assert.equal(textOf(next), '6*7 = **42**');

    const chat = server.addChannel('ordis-chat');
    settings({ chatChannelId: chat.id });
    await until(() => ordis.client.channels.cache.has(chat.id), 'the new channel');
    assert.equal(textOf(await answerTo(server, chat, () => server.say(tom, chat, '12 * 12'))), '12 * 12 = **144**');

    const quiet = written(server, general).length;
    server.say(mia, general, 'nice weather today');
    server.say(mia, general, '/shrug-like thing nobody knows');
    await sleep(200);
    assert.equal(written(server, general).length, quiet);
  });

  it('welcomes a new member, and says so in the log', async () => {
    settings({ welcomeChannelId: general.id });
    const nia = server.addMember('nia', { user: { global_name: 'Nia' } });
    const welcome = await until(() => written(server, general).find((m) => /Welcome to/.test(textOf(m))), 'the welcome');
    assert.match(textOf(welcome), new RegExp(`^<@${nia.id}>\nWelcome to The Rats Den 69, Nia!`));
    await until(() => logged().some((t) => /Member joined/.test(t) && t.includes(nia.id)), 'the log entry');
    server.leave(nia);
    await until(() => logged().some((t) => /Member left/.test(t) && t.includes(nia.id)), 'the log entry');
    settings({ welcomeChannelId: null });
  });

  it('removes who writes in the trap', async () => {
    const trap = server.addChannel('trap');
    await until(() => ordis.client.channels.cache.has(trap.id), 'the new channel');
    await setupHoneypot(ordis.ctx, trap.id, 'softban');
    const spammer = server.addMember('spammer');
    await until(() => ordis.client.guilds.cache.first()!.members.cache.has(spammer.id), 'the member');
    server.say(spammer, trap, 'free nitro');
    await until(() => !server.members.has(spammer.id) && !server.bans.has(spammer.id), 'the ban that was taken back');
    assert.ok(server.audit.some((e) => e.action_type === 22 && e.target_id === spammer.id && /Honeypot/.test(String(e.reason))));
    assert.match(written(server, spammer).map(textOf).join('\n'), /you were removed from the server .*you can rejoin/);
    await until(() => logged().some((t) => /🍯 Honeypot/.test(t) && t.includes('free nitro')), 'the log entry');
    settings({ honeypotChannelId: null });
  });

  it('logs what people do, and not what he tidies up himself', async () => {
    const m = server.say(mia, general, 'first draft');
    await until(() => ordis.client.channels.cache.get(general.id)?.isTextBased(), 'the channel');
    await sleep(50);
    server.edit(m, 'final text');
    const edited = await until(() => logged().find((t) => t.includes('first draft') && t.includes('final text')), 'the edit');
    assert.match(edited, /Message edited/);

    server.deleteMessage(mia, m);
    await until(() => logged().some((t) => /🗑️ Message deleted/.test(t) && t.includes('final text')), 'the deletion');
    const other = server.say(mia, general, 'something rude');
    await sleep(50);
    server.deleteMessage(server.owner, other);
    const by = await until(() => logged().find((t) => /🗑️ Message delete\n/.test(t)), 'who deleted it');
    assert.match(by, new RegExp(`1 message\\(s\\) in <#${general.id}>\nBy\n<@${server.owner.id}>\nTarget\n.*${mia.id}`));

    // Her own deletion has no such entry, and neither has one of his: a staff command he takes out of the channel.
    await answerTo(server, server.owner, () => server.say(server.owner, staff, '/warnings @mia'));
    await sleep(2300);
    assert.equal(logged().filter((t) => /🗑️ Message delete\n/.test(t)).length, 1);
    assert.ok(!logged().some((t) => t.includes('/warnings')), logged().join('\n---\n'));
  });

  it('gives everybody a room of their own from the lobby, which can be locked', async () => {
    const lobby = server.addChannel('lobby', { type: 2, parent_id: squads.id });
    await until(() => ordis.client.channels.cache.has(lobby.id), 'the lobby');
    settings({ autoVcHubChannelId: lobby.id });
    server.speak(mia, lobby);
    const room = await until(() => voiceRoom(/Mia's room/), 'the room');
    await until(() => server.voice.get(mia.id)?.channel_id === room.id, 'the move into it');
    assert.equal(room.parent_id, squads.id);

    const type = async (text: string, answer: RegExp) => assert.match(textOf(await answerTo(server, general, () => server.say(mia, general, text))), answer);
    await type('/vc rename Sortie run', /Renamed your room/);
    assert.equal(server.channels.get(room.id)!.name, 'Sortie run');
    await type('/vc limit 4', /holds up to 4/);
    await type('/vc lock', /locked/);
    assert.deepEqual(rules(room), { mia: '+ViewChannel +Connect +Speak +MoveMembers', CephalonOrdis: '+Connect', '@everyone': '-Connect' });
    // Without that place of his own, Fluxer would not let him open it again.
    await type('/vc unlock', /open again/);
    assert.equal(rules(room)['@everyone'], '');

    server.speak(mia, null);
    await until(() => !server.channels.has(room.id), 'the empty room to go');
  });

  it("lets a squad's members into its voice channel, and out again", async () => {
    settings({ lfgVoiceCategoryId: squads.id });
    server.say(mia, general, '/lfg Steel Path fissures size:3');
    const post = await until(() => written(server, general).find((m) => server.under(m).join('') === '✅🚪🔒'), 'the squad');
    const room = (await until(() => voiceRoom(/Steel Path fissures/), 'the voice channel'))!;
    assert.deepEqual(rules(room), { '@everyone': '+ViewChannel -Connect', mia: '+ViewChannel +Connect +Speak', CephalonOrdis: '+Connect' });
    server.tap(tom, post, '✅');
    await until(() => rules(room).tom, 'the way in');
    assert.equal(rules(room).tom, '+ViewChannel +Connect +Speak');
    server.speak(tom, room);
    await sleep(750);
    server.tap(tom, post, '🚪');
    await until(() => !server.voice.has(tom.id) && !rules(room).tom, 'the way out');
    server.tap(mia, post, '🔒');
    await until(() => !server.channels.has(room.id), 'the voice channel to go');
    settings({ lfgVoiceCategoryId: null });
  });

  it('locks a channel and opens it again', async () => {
    const spam = server.addChannel('spam');
    await until(() => ordis.client.channels.cache.has(spam.id), 'the channel');
    await answerTo(server, server.owner, () => server.say(server.owner, staff, `/lock channel:<#${spam.id}>`));
    assert.deepEqual(rules(spam), { CephalonOrdis: '+SendMessages', '@everyone': '-SendMessages' });
    const answer = await answerTo(server, server.owner, () => server.say(server.owner, staff, `/unlock channel:<#${spam.id}>`));
    assert.match(textOf(answer), /Unlocked/);
    assert.equal(rules(spam)['@everyone'], '');
  });

  it('reads the screenshot of a profile and gives the roles for it', async () => {
    const line = (text: string, y0: number, x0 = 100, x1 = 500): OcrLine => ({ text, x0, y0, x1, y1: y0 + 20, confidence: 95 });
    mock.method(ocr, 'recognize', async () => [line('MASTERY RANK', 279), line('LEGENDARY 3', 436), line('2692999', 479), line('NEXT RANK: LEGENDARY 4 IN 147 001', 522), line('The Rats Den 69#043', 741, 217, 482), line('GHOST CLAN RANK 10', 776)]);
    ssTimings.resultTtlMs = 400;
    for (const name of ['Legendary 3', 'The Rats Den 69']) server.addRole(name, { position: 5 });
    const shots = server.addChannel('screenshots');
    await until(() => ordis.client.channels.cache.has(shots.id), 'the channel');
    settings({ ssRolesChannelId: shots.id });

    const chatter = server.say(tom, shots, 'hello?');
    const why = await until(() => written(server, shots)[0], 'the reason');
    assert.match(textOf(why), /only for profile screenshots/);
    assert.ok(!server.of(shots).includes(chatter));

    const card = server.say(tom, shots, '', { files: ['card.png'] });
    const answer = await until(() => written(server, shots).find((m) => m.message_reference?.message_id === card.id), 'the answer');
    assert.match(textOf(answer), /Reading your screenshot/);
    await until(() => /Mastery Rank/.test(textOf(answer)), 'the result in the same message');
    assert.match(textOf(answer), /Legendary 3/);
    assert.ok(roleNames(tom).length > 0, textOf(answer));
    await until(() => !server.of(shots).includes(card) && !server.of(shots).includes(answer), 'both to go');
    settings({ ssRolesChannelId: null });
  });

  it('grades the picture of a riven, with a picture of his own', async () => {
    const texts = ['Soma Critatis', '+168.7% Critical Chance', '+112.5% Critical Damage', '+95.3% Multishot', '-42.1% Zoom'];
    mock.method(ocr, 'recognize', async () => texts.map((text, i) => ({ text, x0: 60, y0: 50 + i * 60, x1: 500, y1: 90 + i * 60, confidence: 95 })));
    outside.set('https://api.warframe.market/v2/riven/weapons', () => Response.json({ data: [{ slug: 'soma', disposition: 0.9, rivenType: 'rifle', i18n: { en: { name: 'Soma' } } }] }));
    outside.set('https://api.warframe.market/v2/riven/attributes', () => Response.json({ data: ['Critical Chance', 'Critical Damage', 'Multishot', 'Zoom'].map((name) => ({ slug: name.toLowerCase().replace(' ', '_'), unit: 'percent', i18n: { en: { name } } })) }));
    const stat = (url_name: string, value: number) => ({ url_name, value, positive: value > 0 });
    outside.set('https://api.warframe.market/v1/auctions/search', () =>
      Response.json({ payload: { auctions: Array.from({ length: 80 }, (_, i) => ({ id: `a${i}`, buyout_price: 40 * (i + 1), owner: { status: 'ingame' }, item: { type: 'riven', mod_rank: 8, re_rolls: 3, mastery_level: 12, polarity: 'madurai', attributes: [stat('critical_chance', 150), stat('critical_damage', 110), stat('multishot', 90), stat('zoom', -40)] } })) } }),
    );
    const rivens = server.addChannel('rivens');
    await until(() => ordis.client.channels.cache.has(rivens.id), 'the channel');
    settings({ rivenChannelId: rivens.id });
    const picture = server.say(mia, rivens, 'is this good?', { files: ['riven.png'] });
    await until(() => server.under(picture).includes('🔎'), 'the sign that he reads it');
    const answer = await until(() => written(server, rivens)[0], 'the grade');
    assert.equal(answer.message_reference?.message_id, picture.id);
    assert.match(String(answer.attachments[0]?.filename), /\.png$/);
    await until(() => server.under(picture).length === 0, 'the sign to go');

    const scanned: Message = await answerTo(server, general, () => server.say(mia, general, '/riven scan', { files: ['riven.png'] }));
    await until(() => scanned.attachments.length === 1, 'the picture of the typed command');
    settings({ rivenChannelId: null });
  });

  it('counts messages for the levels, but no commands', async () => {
    const level = server.addRole('Level 1+', { position: 5 });
    const ola = server.addMember('ola');
    const guild = ordis.client.guilds.cache.first()!;
    await until(() => guild.roles.cache.has(level.id) && guild.members.cache.has(ola.id), 'the role and the member');
    ordis.ctx.store.setXp(server.guildId, ola.id, 99);
    await answerTo(server, general, () => server.say(ola, general, '/leaderboard'));
    assert.equal(ordis.ctx.store.getMemberXp(server.guildId, ola.id)!.xp, 99);
    server.say(ola, general, 'good evening everyone');
    const up = await until(() => written(server, general).find((m) => /reached \*\*level 1\*\*/.test(textOf(m))), 'the level');
    assert.equal(textOf(up), `🎉 <@${ola.id}> reached **level 1**! New role: **Level 1+**.`);
    assert.deepEqual(roleNames(ola), ['Level 1+']);
  });

  it('takes the old level role away with the new one, and can set a whole list of roles', async () => {
    const [first, second, other] = ['Level 1+', 'Level 5+', 'Wanderer'].map((name) => [...server.roles.values()].find((r) => r.name === name) ?? server.addRole(name, { position: 5 }));
    const ivy = server.addMember('ivy');
    const guild = ordis.client.guilds.cache.first()!;
    await until(() => guild.roles.cache.has(other!.id) && guild.members.cache.has(ivy.id), 'the roles and the member');
    server.setRoles(ivy.id, [first!.id, other!.id]);
    const member = guild.members.cache.get(ivy.id)!;
    await until(() => member.roles.cache.has(other!.id), "the member's roles");
    ordis.ctx.store.setXp(server.guildId, ivy.id, xpForLevel(5) - 1);
    server.say(ivy, general, 'one more message');
    await until(() => written(server, general).some((m) => textOf(m).includes(`<@${ivy.id}> reached **level 5**! New role: **Level 5+**.`)), 'the level');
    assert.deepEqual(roleNames(ivy).sort(), ['Level 5+', 'Wanderer']);

    // discord.js counts @everyone among the roles of a member and sends it along, which Fluxer refuses.
    await until(() => member.roles.cache.has(second!.id) && !member.roles.cache.has(first!.id), 'the new roles');
    await member.roles.remove([second!.id, other!.id]);
    assert.deepEqual(roleNames(ivy), []);
  });

  it('names what a level role unlocks only when the server really gives it', async () => {
    const tier = server.addRole('Level 10+', { position: 5, permissions: P.AttachFiles | P.EmbedLinks });
    const kai = server.addMember('kai');
    const guild = ordis.client.guilds.cache.first()!;
    await until(() => guild.roles.cache.has(tier.id) && guild.members.cache.has(kai.id), 'the role and the member');
    // Everyone may embed links but not upload: of the two, the level role adds only the pictures.
    const everyone = BigInt(server.roles.get(server.guildId)!.permissions);
    server.setRolePermissions(server.guildId, everyone & ~P.AttachFiles);
    try {
      await until(() => !guild.roles.everyone.permissions.has(P.AttachFiles), 'the new rights of everyone');
      ordis.ctx.store.setXp(server.guildId, kai.id, xpForLevel(10) - 1);
      server.say(kai, general, 'almost there');
      const up = await until(() => written(server, general).find((m) => /reached \*\*level 10\*\*/.test(textOf(m))), 'the level');
      assert.equal(textOf(up), `🎉 <@${kai.id}> reached **level 10**! New role: **Level 10+**. You can now post images!`);
    } finally {
      server.setRolePermissions(server.guildId, everyone);
    }
  });

  it('keeps the sticky message at the bottom', async () => {
    const rules = server.addChannel('rules');
    await until(() => ordis.client.channels.cache.has(rules.id), 'the channel');
    ordis.ctx.store.setSticky({ channelId: rules.id, guildId: server.guildId, title: 'Rules', content: 'Be **nice**.', imageUrl: null, deleteOthers: false, createdBy: server.owner.id });
    server.say(mia, rules, 'hi');
    const first = await until(() => written(server, rules)[0], 'the sticky message', 6000);
    assert.equal(textOf(first), 'Rules\nBe **nice**.\n📌 Pinned by Ordis');
    server.say(mia, rules, 'hi again');
    await until(() => written(server, rules)[0] !== first, 'the new copy', 6000);
    await until(() => written(server, rules).length === 1, 'the old copy to go');
    assert.equal(server.of(rules).at(-1)!.author.id, server.bot.id);
    ordis.ctx.store.removeSticky(rules.id);
  });

  it('made no request Fluxer would refuse', () => {
    assert.deepEqual(server.refusals, []);
  });
});
