import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ChannelType, type GuildChannel, PermissionFlagsBits as P, type TextChannel } from 'discord.js';
import { BACKUP_VERSION, type BackupChannel, type BackupRole, type ServerBackup } from '../../src/backup/snapshot.js';
import { Store } from '../../src/db.js';
import { boardKey } from '../../src/discord/board.js';
import { setupHoneypot } from '../../src/moderation/honeypot.js';
import { removeSticky, saveSticky } from '../../src/sticky/service.js';
import { configureWorldState } from '../../src/warframe/worldstate.js';
import { type McpTools, type Ordis, answerTo, connectMcp, startOrdis, textOf, written } from './ordis.js';
import { type Channel, FluxerServer, type Role, type User, until } from './server.js';

/** The bot of the group of tests before: the parts of him that exist once in a process go on with the next one's data. */
let last: Ordis | undefined;
/** Ordis with a database of his own. */
const start = async (server: FluxerServer): Promise<Ordis> => (last = await startOrdis(server, { after: last, store: new Store(':memory:') }));

const rank = (server: FluxerServer): Role[] => [...server.roles.values()].sort((a, b) => b.position - a.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1));

/** How a server is built, by names: what has to be the same after a restore, where everything has another ID. */
function shape(server: FluxerServer) {
  const name = (id: string) => (id === server.guildId ? '@everyone' : (server.roles.get(id)?.name ?? server.users.get(id)?.username ?? id));
  const words = (text: unknown) => (typeof text === 'string' ? text.replace(/<(#|@&)(\d+)>/g, (_, kind, id) => `<${kind}${server.channels.get(id)?.name ?? name(id)}>`).replace(/:(\d+)>/g, (_, id) => `:${server.emojis.has(id) ? 'here' : id}>`) : (text ?? null));
  return {
    roles: rank(server).map((r) => ({ name: r.name, color: r.color, hoist: r.hoist, mentionable: r.mentionable, permissions: String(r.permissions) })),
    channels: server.listed().map((c) => ({
      name: c.name,
      type: c.type,
      in: c.parent_id ? server.channels.get(c.parent_id)!.name : null,
      topic: words(c.topic),
      slowmode: c.rate_limit_per_user ?? 0,
      limit: c.user_limit ?? 0,
      // Fluxer keeps those of a role that was deleted.
      rights: (c.permission_overwrites ?? []).filter((o) => server.roles.has(o.id) || server.users.has(o.id)).map((o) => `${name(o.id)} +${o.allow} -${o.deny}`).sort(),
    })),
    emojis: [...server.emojis.values()].map((e) => e.name).sort(),
  };
}

/** Types a command as the owner of the server and gives the private answer. */
const ask = (server: FluxerServer, channel: Channel, text: string, files?: { name: string; bytes: Buffer; type?: string }[]) => answerTo(server, server.owner, () => server.say(server.owner, channel, text, files ? { files } : {}), text);

/** Loads a backup and confirms it. Gives the preview and what Ordis reports at the end. */
async function restore(server: FluxerServer, channel: Channel, command: string): Promise<{ preview: string; report: string }> {
  const message = await ask(server, channel, command);
  const preview = textOf(message);
  if (!/♻️/.test(preview)) return { preview, report: '' };
  await until(() => server.under(message).includes('♻️'), 'the button to restore');
  server.tap(server.owner, message, '♻️');
  // The preview itself becomes the report.
  const done = await until(() => written(server, server.owner).find((m) => m.id === message.id && /Restore from backup #\d+ finished/.test(m.content)), 'the restore to finish', 60_000);
  return { preview, report: done.content };
}

describe('a backup of a server on Fluxer', () => {
  let server: FluxerServer;
  let ordis: Ordis;
  let staffRoom: Channel;

  before(async () => {
    configureWorldState({ enabled: false });
    server = await FluxerServer.start();
    for (const r of server.members.get(server.bot.id)!.roles) server.roles.get(r)!.position = 6;
    const warlord = server.addRole('Warlord', { position: 5, color: 0xff0000, hoist: true, permissions: P.ManageChannels });
    server.addRole('⎯⎯⎯⎯', { position: 4, permissions: 0n });
    const tenno = server.addRole('Tenno', { position: 3, mentionable: true, permissions: P.SendMessages });
    server.addRole('⎯⎯⎯⎯', { position: 2, permissions: 0n });
    server.addRole('Rat', { position: 1, permissions: 0n });
    const closed = [{ id: server.guildId, type: 0 as const, allow: '0', deny: String(P.ViewChannel) }, { id: warlord.id, type: 0 as const, allow: String(P.ViewChannel | (1n << 54n)), deny: '0' }];
    const lair = server.addChannel('🛡️ LEADERSHIP', { type: ChannelType.GuildCategory, permission_overwrites: closed });
    staffRoom = server.addChannel('📋┃logs', { parent_id: lair.id, permission_overwrites: closed });
    server.addChannel('🛋️┃Lounge', { type: ChannelType.GuildVoice, parent_id: lair.id, user_limit: 5, permission_overwrites: closed });
    const den = server.addChannel('🐀 THE DEN', { type: ChannelType.GuildCategory });
    const forma = server.addEmoji('forma');
    const general = server.addChannel('💬┃general', { parent_id: den.id, topic: `Talk. Trades go to staff: <#${staffRoom.id}> <:forma:${forma.id}>`, rate_limit_per_user: 5 });
    const mia = server.addMember('mia', { roles: [tenno.id], user: { global_name: 'Mia' } });
    server.addChannel('🛠️┃builds', { type: ChannelType.GuildForum, parent_id: den.id, permission_overwrites: [{ id: mia.id, type: 1, allow: '0', deny: String(P.SendMessages) }] });
    server.addChannel('📢┃news', { type: ChannelType.GuildAnnouncement, parent_id: den.id });
    server.say(mia, general, `Look at <#${staffRoom.id}> <:forma:${forma.id}>`);
    server.say(server.owner, general, 'Nice.', { files: ['build.png'] });
    ordis = await start(server);
    ordis.ctx.store.updateSettings(server.guildId, { welcomeChannelId: general.id, modLogChannelId: staffRoom.id });
  });
  after(async () => {
    await ordis.stop();
    await server.close();
  });

  it('brings back what was deleted, where it was, with its messages', async () => {
    const was = shape(server);
    const before = { general: server.listed().find((c) => c.name === '💬┃general')!, den: server.listed().find((c) => c.name === '🐀 THE DEN')! };
    assert.match(textOf(await ask(server, staffRoom, '/backup create before the flood')), /Backup saved\.\n\*\*#1\*\*.*before the flood\n-# 5 roles · 7 channels · 1 emojis · 0 bans · 2 messages/s);

    const guild = ordis.client.guilds.cache.get(server.guildId)!;
    for (const name of ['💬┃general', '🛠️┃builds', '🐀 THE DEN']) await guild.channels.cache.find((c) => c.name === name)!.delete();
    for (const name of ['Tenno', 'Warlord']) await guild.roles.cache.find((r) => r.name === name)!.delete();
    await guild.emojis.cache.find((e) => e.name === 'forma')!.delete();
    await until(() => guild.roles.cache.size === server.roles.size && guild.channels.cache.size === server.listed().length, 'Ordis to know of it');

    const { preview, report } = await restore(server, staffRoom, '/backup load 1');
    assert.match(preview, /Ordis will make \*\*6\*\* changes\. .*Recreate roles \(2\)\nWarlord, Tenno\nRecreate channels \(3\)\n.*1 emojis · 0 bans · 1 channels with messages/s);
    assert.match(report, /Roles: 2 recreated · Channels: 3 recreated\nEmojis: 1 · Bans: 0 · Messages re-posted: 2\nThe state before this restore is saved as backup #2\.$/);
    const now = shape(server);
    // A category that is gone takes the news channel's place in it with it; everything else is as it was.
    assert.deepEqual(now.roles, was.roles);
    assert.deepEqual(now.emojis, was.emojis);
    const loose = (list: typeof was.channels) => list.map((c) => (c.name === '📢┃news' ? { ...c, in: 'somewhere' } : c)).sort((a, b) => (a.name! < b.name! ? -1 : 1));
    // Overwrites for a role that was deleted went with it: what was still there keeps what it has now.
    const kept = (list: typeof was.channels) => loose(list).filter((c) => !['🛡️ LEADERSHIP', '📋┃logs', '🛋️┃Lounge'].includes(c.name!));
    assert.deepEqual(kept(now.channels), kept(was.channels));

    const general = server.listed().find((c) => c.name === '💬┃general')!;
    assert.notEqual(general.id, before.general.id);
    assert.equal(ordis.ctx.store.getSettings(server.guildId).welcomeChannelId, general.id, 'the greeting moves along');
    const forma = [...server.emojis.values()][0]!;
    assert.deepEqual(server.of(general).map((m) => [m.author.username, m.content.replace(/https?:\S+/, 'link')]), [['Mia', `Look at <#${staffRoom.id}> <:forma:${forma.id}>`], ['Kira', 'Nice.\nlink']]);
    assert.equal(server.webhooks.size, 0, 'the webhook that wrote them is gone');
    assert.match(textOf(await until(() => written(server, staffRoom).find((m) => /Backup restored/.test(textOf(m))), 'the note for the staff')), /2 roles · 3 channels/);
  });

  it('puts everything back with a full sync', async () => {
    const guild = ordis.client.guilds.cache.get(server.guildId)!;
    assert.match(textOf(await ask(server, staffRoom, '/backup create tidy')), /#3/);
    const was = shape(server);
    await (guild.channels.cache.find((c) => c.name === '🛋️┃Lounge') as GuildChannel).edit({ name: 'renamed', userLimit: 1, parent: null });
    await guild.roles.cache.find((r) => r.name === 'Tenno')!.edit({ name: 'Nobody', color: 1, permissions: [], mentionable: false });
    await until(() => guild.roles.cache.some((r) => r.name === 'Nobody'), 'the new name');
    const { report } = await restore(server, staffRoom, '/backup load 3 full');
    assert.match(report, /Roles: 0 recreated, 5 reset · Channels: 0 recreated, 7 reset/);
    assert.doesNotMatch(report, /failed/);
    assert.deepEqual(shape(server), was);
  });

  it('is asked for and confirmed by an administrator only', async () => {
    const mia = [...server.users.values()].find((u) => u.username === 'mia')!;
    const general = server.listed().find((c) => c.name === '💬┃general')!;
    const said = await answerTo(server, general, () => server.say(mia, general, '/backup list'));
    assert.match(textOf(said), /Administrator/);
    assert.deepEqual(server.refusals, []);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------

const OLD = '100000000000000000';
const role = (id: string, name: string, position: number, more: Partial<BackupRole> = {}): BackupRole => ({ id, name, color: 0, hoist: false, mentionable: false, permissions: '0', position, everyone: false, managed: false, ...more });
const channel = (id: string, name: string, type: ChannelType, position: number, more: Partial<BackupChannel> = {}): BackupChannel => ({ id, name, type, parentId: null, position, topic: null, nsfw: false, rateLimitPerUser: 0, bitrate: null, userLimit: null, overwrites: [], ...more });

/** A server on Discord, as `/backup download` hands it out: with permissions and a member Fluxer doesn't know. */
function fromDiscord(): ServerBackup {
  const hidden = [
    { id: OLD, type: 0 as const, allow: '0', deny: String(P.ViewChannel | P.UseApplicationCommands) },
    { id: '102', type: 0 as const, allow: String(P.ViewChannel | P.SendVoiceMessages), deny: '0' },
    { id: '999999999999999999', type: 1 as const, allow: String(P.ViewChannel), deny: '0' },
  ];
  return {
    version: BACKUP_VERSION,
    createdAt: Date.now() - 86_400_000,
    guild: { id: OLD, name: 'The Rats Den 69', icon: null, verificationLevel: 4, defaultMessageNotifications: 1, explicitContentFilter: 2, afkTimeout: 300, afkChannelId: null, systemChannelId: '202' },
    roles: [
      role(OLD, '@everyone', 0, { everyone: true, permissions: String(P.ViewChannel | P.UseApplicationCommands) }),
      ...Array.from({ length: 12 }, (_, i) => role(`3${String(i).padStart(2, '0')}`, i % 4 === 3 ? '⎯⎯⎯⎯' : `Rank ${i + 1}`, i + 1, { color: i * 1000 })),
      role('102', 'Leadership', 13, { hoist: true, mentionable: true, permissions: String(P.ManageMessages | P.ManageEvents | P.CreateEvents) }),
      role('103', 'SomeBot', 14, { managed: true }),
    ],
    channels: [
      channel('200', '🌌 WARFRAME', ChannelType.GuildCategory, 1),
      channel('100', '🛡️ LEADERSHIP', ChannelType.GuildCategory, 0, { overwrites: hidden }),
      channel('101', '🗨️┃team-chat', ChannelType.GuildText, 0, { parentId: '100', overwrites: hidden, messages: [{ author: 'Kira', avatar: null, content: 'Rules are in <#202>, ask <@&102> <:forma:55>', attachments: [], createdAt: 1 }] }),
      channel('105', '🐀┃The Den', ChannelType.GuildVoice, 0, { parentId: '100', bitrate: 128_000, userLimit: 10, overwrites: hidden }),
      channel('202', '📢┃announcements', ChannelType.GuildAnnouncement, 1, { parentId: '200', topic: 'See <#203> <:forma:55>' }),
      channel('201', '🔍┃lfg', ChannelType.GuildText, 0, { parentId: '200', rateLimitPerUser: 10 }),
      channel('203', '🛠️┃builds-and-help', ChannelType.GuildForum, 2, { parentId: '200' }),
      channel('204', '🍯┃do-not-type-here', ChannelType.GuildText, 3, { messages: [{ author: 'Ordis', avatar: null, content: 'Do not post here.', attachments: [], createdAt: 1 }] }),
    ],
    emojis: [{ name: 'forma', animated: false, data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64').toString('base64') }],
    bans: [{ id: '123456789012345678', reason: 'spam' }],
    botSettings: { announcementsChannelId: '202', honeypotChannelId: '204', lfgChannelId: '201', welcomeChannelId: '77' } as unknown as ServerBackup['botSettings'],
    includesMessages: true,
  };
}

describe('a server that moves from Discord to Fluxer', () => {
  let server: FluxerServer;
  let ordis: Ordis;
  let first: Channel;

  before(async () => {
    server = await FluxerServer.start();
    // What a new server on Fluxer looks like: Ordis's role shares its number with nobody yet, and there is one channel.
    first = server.addChannel('general');
    ordis = await start(server);
  });
  after(async () => {
    await ordis.stop();
    await server.close();
  });

  const moved = () => shape(server).channels.map((c) => `${c.in ? '  ' : ''}${c.name} ${c.type}`);

  it('is built from the backup file of Discord', async () => {
    const file = { name: 'ordis-backup-7-2026-12-20.json', bytes: Buffer.from(JSON.stringify(fromDiscord())), type: 'application/json' };
    assert.match(textOf(await ask(server, first, '/backup import', [file])), /Imported\.\n\*\*#1\*\*.*imported: ordis-backup-7-2026-12-20\.json\n-# 13 roles · 8 channels · 1 emojis · 1 bans · 2 messages/s);
    const { preview, report } = await restore(server, first, '/backup load 1');
    assert.match(preview, /This backup is of a server on Discord\. People have other IDs here/);
    assert.match(preview, /this takes about 2 minutes\. If it is cut short, load the backup again/);
    assert.match(preview, /Bot roles that come back when those bots are re-invited\nSomeBot/);
    assert.match(report, /Roles: 13 recreated · Channels: 8 recreated\nEmojis: 1 · Bans: 0 · Messages re-posted: 2/);
    assert.doesNotMatch(report, /failed/, report);

    assert.deepEqual(rank(server).map((r) => r.name), ['Cephalon Ordis', 'Leadership', '⎯⎯⎯⎯', 'Rank 11', 'Rank 10', 'Rank 9', '⎯⎯⎯⎯', 'Rank 7', 'Rank 6', 'Rank 5', '⎯⎯⎯⎯', 'Rank 3', 'Rank 2', 'Rank 1', '@everyone']);
    const leadership = [...server.roles.values()].find((r) => r.name === 'Leadership')!;
    assert.deepEqual([leadership.permissions, leadership.hoist, leadership.mentionable], [String(P.ManageMessages), true, true], 'without the permissions Fluxer has no use for');
    assert.deepEqual(moved(), [
      'general 0',
      // Discord shows a channel without a category above them all.
      '🍯┃do-not-type-here 0',
      '🛡️ LEADERSHIP 4',
      '  🗨️┃team-chat 0',
      '  🐀┃The Den 2',
      '🌌 WARFRAME 4',
      '  🔍┃lfg 0',
      '  📢┃announcements 5',
      '  🛠️┃builds-and-help 15',
    ]);
    const by = (name: string) => shape(server).channels.find((c) => c.name === name)!;
    assert.deepEqual(by('🗨️┃team-chat').rights, [`@everyone +0 -${P.ViewChannel}`, `Leadership +${P.ViewChannel} -0`]);
    assert.equal(by('📢┃announcements').topic, 'See <#🛠️┃builds-and-help> <:forma:here>');
    assert.equal(server.channels.get([...server.channels.values()].find((c) => c.name === '🐀┃The Den')!.id)!.bitrate, 96_000);
    const chat = [...server.channels.values()].find((c) => c.name === '🗨️┃team-chat')!;
    const news = [...server.channels.values()].find((c) => c.name === '📢┃announcements')!;
    assert.deepEqual(server.of(chat).map((m) => [m.author.username, m.content]), [['Kira', `Rules are in <#${news.id}>, ask <@&${leadership.id}> <:forma:${[...server.emojis.values()][0]!.id}>`]]);
    const settings = ordis.ctx.store.getSettings(server.guildId);
    assert.deepEqual([settings.announcementsChannelId, settings.welcomeChannelId, server.channels.get(settings.lfgChannelId!)?.name], [news.id, null, '🔍┃lfg']);
  });

  it('is not built twice when the backup is loaded again, only finished', async () => {
    const was = shape(server);
    const { preview } = await restore(server, first, '/backup load 1');
    assert.match(preview, /Nothing is missing: the server already matches this backup/);

    const guild = ordis.client.guilds.cache.get(server.guildId)!;
    const chat = guild.channels.cache.find((c) => c.name === '🗨️┃team-chat')!;
    await chat.delete();
    await guild.roles.cache.find((r) => r.name === 'Rank 5')!.delete();
    // This one was made before the restore was cut short, but got none of its messages.
    const trap = [...server.channels.values()].find((c) => c.name === '🍯┃do-not-type-here')!;
    server.messages.set(trap.id, []);
    trap.last_message_id = null;
    await until(() => !guild.channels.cache.has(chat.id) && guild.roles.cache.size === server.roles.size, 'Ordis to know of it');
    const { report } = await restore(server, first, '/backup load 1');
    assert.match(report, /Roles: 1 recreated · Channels: 1 recreated\nEmojis: 0 · Bans: 0 · Messages re-posted: 2/);
    assert.deepEqual(shape(server), was);
    assert.equal(server.of(trap).length, 1);
    assert.deepEqual(server.refusals, []);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------

describe('cards, and what Ordis keeps up himself', () => {
  let server: FluxerServer;
  let ordis: Ordis;
  let mcp: McpTools;
  let mia: User;
  let staffRoom: Channel;
  let data: ServerBackup;

  const room = (name: string): Channel => server.listed().find((c) => c.name === name)!;
  const role = (name: string): Role => [...server.roles.values()].find((r) => r.name === name)!;
  const icon = () => `<:pc:${[...server.emojis.values()].find((e) => e.name === 'pc')!.id}>`;
  const guild = () => ordis.client.guilds.cache.get(server.guildId)!;
  const text = (name: string) => guild().channels.cache.get(room(name).id) as TextChannel;
  const store = () => ordis.ctx.store;
  const emblem = Uint8Array.from({ length: 256 }, (_, i) => i);
  const rules = () => ({ description: `1. Be kind.\n2. Pick your roles in <#${room('roles').id}>.`, value: `Ask <@&${role('PC').id}> ${icon()}` });

  before(async () => {
    server = await FluxerServer.start();
    for (const r of server.members.get(server.bot.id)!.roles) server.roles.get(r)!.position = 6;
    server.addRole('PC', { position: 2, permissions: 0n });
    server.addRole('EU', { position: 1, permissions: 0n });
    server.addEmoji('pc');
    for (const name of ['staff', 'rules', 'roles', 'trap', 'screenshots', 'alerts', 'lfg', 'general']) server.addChannel(name);
    staffRoom = room('staff');
    mia = server.addMember('mia', { user: { global_name: 'Mia' } });
    ordis = await start(server);
    mcp = await connectMcp(ordis);

    // A card of his own, which Fluxer gives back with more than it was sent with.
    const { messageId } = await mcp.call<{ messageId: string }>('post_message', { channel_id: room('rules').id, content: 'The rules are coming.' });
    await mcp.call('edit_message', { channel_id: room('rules').id, message_id: messageId, content: '', embed: { title: 'Rules', description: rules().description, fields: [{ name: 'Questions', value: rules().value }], footer: 'The Rats Den 69' } });
    Object.assign(server.of(room('rules'))[0]!.embeds[0]!, { url: null, timestamp: null, provider: null, nsfw: false, image: { url: 'https://example.com/rules.png', proxy_url: 'https://media.example.com/rules.png', width: 64, height: 64, description: null, flags: 0 } });

    await mcp.call('set_self_role', { role_id: role('PC').id, group: 'Platform', emoji: icon() });
    await mcp.call('set_self_role', { role_id: role('EU').id, group: 'Region', emoji: '🇪🇺' });
    await mcp.call('post_roles_panel', { channel_id: room('roles').id });
    await setupHoneypot(ordis.ctx, room('trap').id, 'softban');
    await saveSticky(ordis.ctx, { channelId: room('screenshots').id, title: 'Show your rank', content: `More in <#${room('rules').id}>.`, userId: server.owner.id });
    await mcp.call('set_activity', { name: 'Eidolon hunt', image_url: 'https://example.com/eidolon.png', channel_id: room('lfg').id });
    store().toggleXpIgnored(server.guildId, room('lfg').id);
    store().setSsReference(server.guildId, emblem, 'The Rats Den 69#043');
    server.say(mia, room('lfg'), '/lfg eidolon hunt');
    await until(() => written(server, room('lfg')).some((m) => server.under(m).length === 3), 'a squad with its buttons');
    server.deleteMessage(server.owner, await until(() => written(server, room('lfg')).find((m) => /^LFG #1 posted/.test(m.content)), 'the note that would go by itself in a moment'));
    const board = await text('alerts').send({ embeds: [{ title: 'Alerts' }] });
    store().updateSettings(server.guildId, { alertsChannelId: room('alerts').id });
    store().setMeta(boardKey('feed:alerts', room('alerts').id), JSON.stringify({ ids: [board.id], hashes: ['1'], at: 1, checked: 1 }));

    // Previews of links look like cards, too.
    server.say(mia, room('general'), 'My build: https://example.com/build').embeds.push({ type: 'link', url: 'https://example.com/build', title: 'A build' });
    await mcp.call('post_message', { channel_id: room('general').id, content: 'News: https://example.com/news' });
    server.of(room('general')).at(-1)!.embeds.push({ type: 'rich', url: 'https://example.com/news', title: 'The news' });
    const hook = await text('general').createWebhook({ name: 'Builds' });
    await hook.send({ embeds: [{ title: 'Build 5' }] });
    await hook.delete();
  });
  after(async () => {
    await mcp.close();
    await ordis.stop();
    await server.close();
  });

  /** What a restore has to bring back, wherever it is. */
  async function isBack(): Promise<void> {
    const [card, ...more] = server.of(room('rules'));
    assert.deepEqual([card!.author.id, more.length], [server.bot.id, 0]);
    assert.equal(textOf(card!), `Rules\n${rules().description}\nQuestions\n${rules().value}\nThe Rats Den 69`);
    assert.equal(card!.embeds[0]!.image.url, 'https://example.com/rules.png');

    const menu = server.of(room('roles'))[0]!;
    assert.equal(server.of(room('roles')).length, 1);
    await until(() => server.under(menu).length === 7, 'the reactions under the role menu');
    assert.deepEqual(server.under(menu).slice(0, 2), ['pc', '🇪🇺']);
    assert.match(textOf(menu), new RegExp(`Platform\\n${icon()} PC\\nRegion\\n🇪🇺 EU`));

    const shots = server.of(room('screenshots'));
    assert.deepEqual(shots.map(textOf), [`Show your rank\nMore in <#${room('rules').id}>.\n📌 Pinned by Ordis`]);
    assert.deepEqual(store().listStickies(server.guildId).map((s) => [s.channelId, s.messageId]), [[room('screenshots').id, shots[0]!.id]]);

    assert.deepEqual(server.of(room('trap')).map((m) => [m.author.id, m.embeds[0]!.title]), [[server.bot.id, '🍯 Do not post in this channel']]);
    assert.equal(store().getSettings(server.guildId).honeypotChannelId, room('trap').id);
    assert.deepEqual(store().listActivities(), [{ name: 'Eidolon hunt', imageUrl: 'https://example.com/eidolon.png', channelId: room('lfg').id }]);
    assert.deepEqual(store().xpIgnoredChannels(server.guildId), [room('lfg').id]);
    assert.deepEqual(store().getSsReference(server.guildId), { fingerprint: emblem, clanText: 'The Rats Den 69#043' });
    assert.equal(server.webhooks.size, 0);
  }

  it('are in a backup, without what would be dead or there twice', async () => {
    const { id } = await mcp.call<{ id: number }>('create_backup', { label: 'cards' });
    data = JSON.parse(store().getBackupData(server.guildId, id)!) as ServerBackup;
    const messages = Object.fromEntries(data.channels.map((c) => [c.name, (c.messages ?? []).map((m) => [m.own ? 'Ordis' : m.author, m.content, ...(m.embeds ?? []).map((e) => e.title)])]));
    assert.deepEqual(messages, {
      staff: [],
      rules: [['Ordis', '', 'Rules']],
      roles: [],
      trap: [['Ordis', '', '🍯 Do not post in this channel']],
      screenshots: [],
      alerts: [],
      lfg: [['Mia', '/lfg eidolon hunt']],
      general: [['Mia', 'My build: https://example.com/build'], ['Ordis', 'News: https://example.com/news'], ['Builds', '', 'Build 5']],
    });
    const { color, footer } = server.of(room('rules'))[0]!.embeds[0]!;
    assert.deepEqual(data.channels.find((c) => c.name === 'rules')!.messages![0]!.embeds, [{ title: 'Rules', description: rules().description, color, fields: [{ name: 'Questions', value: rules().value, inline: false }], footer, image: { url: 'https://example.com/rules.png' } }]);
    assert.deepEqual(data.kept, {
      roleMenu: {
        channelId: room('roles').id,
        roles: [
          { roleId: role('PC').id, group: 'Platform', label: 'PC', emoji: icon(), description: null, position: 0 },
          { roleId: role('EU').id, group: 'Region', label: 'EU', emoji: '🇪🇺', description: null, position: 1 },
        ],
      },
      stickies: [{ channelId: room('screenshots').id, title: 'Show your rank', content: `More in <#${room('rules').id}>.`, deleteOthers: false, imageUrl: null, createdBy: server.owner.id }],
      activities: [{ name: 'Eidolon hunt', imageUrl: 'https://example.com/eidolon.png', channelId: room('lfg').id }],
      noXp: [room('lfg').id],
      emblem: { clanText: 'The Rats Den 69#043', fingerprint: Buffer.from(emblem).toString('base64') },
    });
  });

  it('come back with the channels and roles they name', async () => {
    for (const name of ['rules', 'roles', 'trap', 'screenshots', 'lfg']) await text(name).delete();
    await guild().roles.cache.find((r) => r.name === 'PC')!.delete();
    await guild().emojis.cache.find((e) => e.name === 'pc')!.delete();
    await until(() => guild().channels.cache.size === 3 && store().listSelfRoles(server.guildId).length === 1, 'Ordis to know of it');

    const { report } = await restore(server, staffRoom, '/backup load 1');
    assert.match(report, /Roles: 1 recreated · Channels: 5 recreated\nEmojis: 1 · Bans: 0 · Messages re-posted: 3\nPut back: the role menu, a sticky message, the channels without XP\nThe state before this restore is saved as backup #2\.$/);
    await isBack();

    const menu = server.of(room('roles'))[0]!;
    server.tap(mia, menu, 'pc');
    await until(() => server.members.get(mia.id)!.roles.includes(role('PC').id), 'the role from the menu');
    // It is his own message again, so its text can be changed.
    await mcp.call('edit_message', { channel_id: room('rules').id, message_id: server.of(room('rules'))[0]!.id, embed: { title: 'New rules' } });
    assert.equal(textOf(server.of(room('rules'))[0]!), 'New rules');
  });

  it('stay away when staff removed them, unless everything is reset', async () => {
    const { id } = await mcp.call<{ id: number }>('create_backup', {});
    await removeSticky(ordis.ctx, room('screenshots').id);
    await mcp.call('set_self_role', { role_id: role('EU').id, remove: true });
    await mcp.call('remove_activity', { name: 'Eidolon hunt' });
    store().toggleXpIgnored(server.guildId, room('lfg').id);
    await text('general').delete();
    await until(() => guild().channels.cache.size === 7, 'Ordis to know of it');
    const now = () => [store().listStickies(server.guildId).length, store().listSelfRoles(server.guildId).map((r) => r.label), store().listActivities().length, store().xpIgnoredChannels(server.guildId).length, server.of(room('roles')).length];

    const missing = await restore(server, staffRoom, `/backup load ${id}`);
    assert.match(missing.report, /Channels: 1 recreated/);
    assert.doesNotMatch(missing.report, /Put back|failed/);
    assert.deepEqual(now(), [0, ['PC'], 0, 0, 1]);

    const full = await restore(server, staffRoom, `/backup load ${id} full`);
    assert.match(full.report, /Put back: a sticky message, the pictures of the squads, the channels without XP/);
    assert.doesNotMatch(full.report, /failed/);
    assert.deepEqual(now(), [1, ['PC'], 1, 1, 1], 'what he still has stays as it is');
  });

  it('are set up on another server, where Ordis knows nothing yet', async () => {
    await mcp.close();
    await ordis.stop();
    await server.close();
    server = await FluxerServer.start();
    const first = server.addChannel('first');
    ordis = await start(server);
    mcp = await connectMcp(ordis);
    assert.deepEqual([store().listStickies(server.guildId), store().listSelfRoles(server.guildId), store().listActivities(), store().getSsReference(server.guildId)], [[], [], [], null]);

    await ask(server, first, '/backup import', [{ name: 'backup.json', bytes: Buffer.from(JSON.stringify(data)), type: 'application/json' }]);
    const { report } = await restore(server, first, '/backup load 1');
    assert.match(report, /Channels: 8 recreated\n.*Messages re-posted: 6\nPut back: the role menu, a sticky message, the pictures of the squads, the channels without XP, the clan emblem for the screenshot roles\n/);
    assert.doesNotMatch(report, /failed/);
    await isBack();
    assert.equal(store().claimSs(server.guildId, 'points', '2692721', server.owner.id), server.bot.id, 'the example card gets nobody roles here either');
    assert.match((await restore(server, first, '/backup load 1')).preview, /Nothing is missing/);
    assert.deepEqual(server.refusals, []);
  });
});
