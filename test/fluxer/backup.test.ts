import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ChannelType, type GuildChannel, PermissionFlagsBits as P } from 'discord.js';
import { BACKUP_VERSION, type BackupChannel, type BackupRole, type ServerBackup } from '../../src/backup/snapshot.js';
import { configureWorldState } from '../../src/warframe/worldstate.js';
import { type Ordis, answerTo, startOrdis, textOf, written } from './ordis.js';
import { type Channel, FluxerServer, type Role, until } from './server.js';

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
    ordis = await startOrdis(server);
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
  let start: Channel;

  before(async () => {
    server = await FluxerServer.start();
    // What a new server on Fluxer looks like: Ordis's role shares its number with nobody yet, and there is one channel.
    start = server.addChannel('general');
    ordis = await startOrdis(server);
  });
  after(async () => {
    await ordis.stop();
    await server.close();
  });

  const moved = () => shape(server).channels.map((c) => `${c.in ? '  ' : ''}${c.name} ${c.type}`);

  it('is built from the backup file of Discord', async () => {
    const file = { name: 'ordis-backup-7-2026-12-20.json', bytes: Buffer.from(JSON.stringify(fromDiscord())), type: 'application/json' };
    assert.match(textOf(await ask(server, start, '/backup import', [file])), /Imported\.\n\*\*#1\*\*.*imported: ordis-backup-7-2026-12-20\.json\n-# 13 roles · 8 channels · 1 emojis · 1 bans · 2 messages/s);
    const { preview, report } = await restore(server, start, '/backup load 1');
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
    const { preview } = await restore(server, start, '/backup load 1');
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
    const { report } = await restore(server, start, '/backup load 1');
    assert.match(report, /Roles: 1 recreated · Channels: 1 recreated\nEmojis: 0 · Bans: 0 · Messages re-posted: 2/);
    assert.deepEqual(shape(server), was);
    assert.equal(server.of(trap).length, 1);
    assert.deepEqual(server.refusals, []);
  });
});
