import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, type Guild, OverwriteType, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { type Kept, putBack } from '../src/backup/kept.js';
import { planRestore, restoreBackup } from '../src/backup/restore.js';
import { BACKUP_VERSION, type ServerBackup, parseBackup, summarize } from '../src/backup/snapshot.js';
import { Store } from '../src/db.js';
import { SETTING_USES } from '../src/discord/broken-settings.js';
import { DISCORD, usePlatform } from '../src/platform.js';

const OLD_GUILD = '100000000000000000';

function sampleBackup(): ServerBackup {
  return {
    version: BACKUP_VERSION,
    createdAt: Date.now(),
    guild: { id: OLD_GUILD, name: 'Rats', icon: null, verificationLevel: 1, defaultMessageNotifications: 1, explicitContentFilter: 0, afkTimeout: 300, afkChannelId: null, systemChannelId: 'c-general' },
    roles: [
      { id: OLD_GUILD, name: '@everyone', color: 0, hoist: false, mentionable: false, permissions: '1024', position: 0, everyone: true, managed: false },
      { id: 'r-verified', name: 'Verified', color: 0, hoist: false, mentionable: false, permissions: '0', position: 1, everyone: false, managed: false },
      { id: 'r-leader', name: 'Leadership', color: 0xff0000, hoist: true, mentionable: false, permissions: '8', position: 2, everyone: false, managed: false },
      { id: 'r-bot', name: 'SomeBot', color: 0, hoist: false, mentionable: false, permissions: '0', position: 3, everyone: false, managed: true },
    ],
    channels: [
      { id: 'c-den', name: 'THE DEN', type: ChannelType.GuildCategory, parentId: null, position: 0, topic: null, nsfw: false, rateLimitPerUser: 0, bitrate: null, userLimit: null, overwrites: [] },
      {
        id: 'c-general', name: 'general', type: ChannelType.GuildText, parentId: 'c-den', position: 0, topic: 'chat', nsfw: false, rateLimitPerUser: 0, bitrate: null, userLimit: null,
        overwrites: [
          { id: OLD_GUILD, type: 0, allow: '0', deny: '1024' },
          { id: 'r-verified', type: 0, allow: '1024', deny: '0' },
          { id: 'r-bot', type: 0, allow: '0', deny: '1024' },
        ],
        messages: [{ author: 'Rat', avatar: null, content: 'hello', attachments: [], createdAt: 1 }],
      },
      { id: 'c-news', name: 'news', type: ChannelType.GuildAnnouncement, parentId: 'c-den', position: 1, topic: null, nsfw: false, rateLimitPerUser: 0, bitrate: null, userLimit: null, overwrites: [] },
    ],
    emojis: [{ name: 'rat', animated: false, data: Buffer.from('png').toString('base64') }],
    bans: [{ id: 'u-troll', reason: 'spam' }],
    botSettings: {
      alertsChannelId: null,
      arbitrationsChannelId: null,
      fissuresChannelId: null,
      sortieChannelId: null,
      cyclesChannelId: null,
      tradersChannelId: null,
      invasionsChannelId: null,
      announcementsChannelId: 'c-news',
      welcomeChannelId: 'c-general',
      chatChannelId: null,
      modLogChannelId: null,
      honeypotChannelId: null,
      honeypotAction: null,
      ssRolesChannelId: null,
      levelingOff: null,
      levelChannelId: null,
      auditLogChannelId: null,
      statusChannelId: null,
      rivenChannelId: null,
      lfgVoiceCategoryId: null,
      lfgVoiceGraceMinutes: null,
      autoVcHubChannelId: null,
      birthdayChannelId: null,
      weeklyChannelId: null,
      promoChannelId: null,
      newsChannelId: null,
      lfgChannelId: null,
    },
    includesMessages: true,
  };
}

test('planRestore: missing mode only lists what is gone; sync mode also lists resets', () => {
  const current = { guildId: 'g', roleIds: new Set(['r-verified']), channelIds: new Set(['c-den']), emojiNames: new Set<string>(), banIds: new Set<string>() };
  const missing = planRestore(current, sampleBackup(), { mode: 'missing', bans: true, messages: true });
  assert.deepEqual(missing.rolesCreate, ['Leadership']);
  assert.deepEqual(missing.rolesUpdate, []);
  assert.deepEqual(missing.rolesSkipped, ['SomeBot']);
  assert.deepEqual(missing.channelsCreate, ['general', 'news']);
  assert.deepEqual(missing.channelsUpdate, []);
  assert.equal(missing.messageChannels, 1);
  assert.equal(missing.bansAdd, 1);
  const sync = planRestore(current, sampleBackup(), { mode: 'sync', bans: false, messages: false });
  assert.deepEqual(sync.rolesUpdate, ['Verified']);
  assert.deepEqual(sync.channelsUpdate, ['THE DEN']);
  assert.equal(sync.bansAdd, 0);
});

test('parseBackup rejects foreign files and summarize counts the right things', () => {
  assert.throws(() => parseBackup('{"hello":1}'), /Not a Cephalon Ordis backup/);
  const b = parseBackup(JSON.stringify(sampleBackup()));
  assert.deepEqual(summarize(b, 123), { roles: 2, channels: 3, emojis: 1, bans: 1, messages: 1, sizeBytes: 123 });
});

/** A minimal in-memory stand-in for the parts of discord.js Guild that restore uses. */
function fakeGuild(opts: { roles: string[]; channels: { id: string; type: ChannelType; name: string }[]; permissions?: bigint }) {
  let seq = 0;
  const calls: { op: string; args: Record<string, unknown> }[] = [];
  const roles = new Map<string, Record<string, unknown>>(opts.roles.map((id) => [id, { id, editable: true, edit: async () => {} }]));
  const channels = new Map<string, Record<string, unknown>>(
    opts.channels.map((c) => [c.id, { ...c, isThread: () => false, edit: async (a: Record<string, unknown>) => calls.push({ op: 'channel.edit', args: { id: c.id, ...a } }) }]),
  );
  const guild = {
    id: 'g-new',
    features: [] as string[],
    maximumBitrate: 96000,
    icon: null,
    afkChannelId: null,
    systemChannelId: null,
    roles: {
      cache: roles,
      everyone: { setPermissions: async () => {} },
      fetch: async () => roles,
      create: async (a: Record<string, unknown>) => {
        const id = `new-role-${++seq}`;
        calls.push({ op: 'role.create', args: { id, ...a } });
        const role = { id, editable: true, ...a };
        roles.set(id, role);
        return role;
      },
      setPositions: async (a: unknown) => calls.push({ op: 'role.positions', args: { list: a } }),
    },
    channels: {
      cache: channels,
      fetch: async () => channels,
      create: async (a: Record<string, unknown>) => {
        const id = `new-ch-${++seq}`;
        calls.push({ op: 'channel.create', args: { id, ...a } });
        const ch: Record<string, unknown> = {
          id,
          ...a,
          send: async (m: unknown) => calls.push({ op: 'channel.send', args: { id, m } }),
          createWebhook: async () => {
            calls.push({ op: 'webhook.create', args: { id } });
            return {
              send: async (m: { content?: string }) => {
                if (m.content === 'refuse me') throw new Error('refused');
                calls.push({ op: 'webhook.send', args: { id, m } });
              },
              delete: async () => calls.push({ op: 'webhook.delete', args: { id } }),
            };
          },
          edit: async (e: Record<string, unknown>) => calls.push({ op: 'channel.edit', args: { id, ...Object.assign(ch, e) } }),
        };
        channels.set(id, ch);
        return ch;
      },
      setPositions: async (a: unknown) => calls.push({ op: 'channel.positions', args: { list: a } }),
    },
    emojis: { cache: new Map(), fetch: async () => new Map(), create: async (a: Record<string, unknown>) => calls.push({ op: 'emoji.create', args: a }) },
    bans: { fetch: async () => new Map() },
    members: {
      fetchMe: async () => ({ id: 'me', guild, roles: { highest: { position: 50 } }, permissions: new PermissionsBitField(opts.permissions ?? PermissionFlagsBits.Administrator) }),
      fetch: async () => null,
      ban: async (id: string) => calls.push({ op: 'ban', args: { id } }),
    },
    edit: async (a: Record<string, unknown>) => calls.push({ op: 'guild.edit', args: a }),
  };
  return { guild: guild as unknown as Guild, calls };
}

test('restoreBackup recreates missing roles and channels with mapped parents, overwrites and bot settings', async () => {
  // A wrecked server: only the category and @everyone survived; Verified, Leadership and both channels are gone.
  const { guild, calls } = fakeGuild({ roles: ['g-new'], channels: [{ id: 'c-den', type: ChannelType.GuildCategory, name: 'THE DEN' }] });
  const store = new Store(':memory:');
  const result = await restoreBackup(guild, sampleBackup(), { mode: 'missing', bans: true, messages: true }, store);

  assert.deepEqual(result.errors, []);
  assert.equal(result.rolesCreated, 2);
  assert.equal(result.channelsCreated, 2);
  const createdRoles = calls.filter((c) => c.op === 'role.create').map((c) => c.args.name);
  assert.deepEqual(createdRoles, ['Verified', 'Leadership']);
  const verifiedId = calls.find((c) => c.op === 'role.create' && c.args.name === 'Verified')!.args.id;

  const general = calls.find((c) => c.op === 'channel.create' && c.args.name === 'general')!.args;
  assert.equal(general.parent, 'c-den');
  assert.equal(general.topic, 'chat');
  // @everyone maps to the live guild, Verified to its recreated role, and the missing bot role is dropped.
  assert.deepEqual(general.permissionOverwrites, [
    { id: 'g-new', type: OverwriteType.Role, allow: 0n, deny: 1024n },
    { id: verifiedId, type: OverwriteType.Role, allow: 1024n, deny: 0n },
  ]);
  // Announcement channels need the Community feature; without it they come back as text.
  assert.equal(calls.find((c) => c.op === 'channel.create' && c.args.name === 'news')!.args.type, ChannelType.GuildText);

  assert.equal(result.messagesPosted, 1);
  assert.equal(result.emojisCreated, 1);
  assert.equal(result.bansAdded, 1);
  assert.equal(store.getSettings('g-new').announcementsChannelId, result.channelMap.get('c-news'));
  assert.equal(store.getSettings('g-new').welcomeChannelId, result.channelMap.get('c-general'));
  // Existing channels are left alone in "missing" mode.
  assert.equal(calls.filter((c) => c.op === 'channel.edit').length, 0);
});
test('restoreBackup points every channel setting at the channel it is now, and topics and messages at the new channels', async () => {
  const { guild, calls } = fakeGuild({ roles: ['g-new'], channels: [] });
  const store = new Store(':memory:');
  const backup = sampleBackup();
  const [den, general, news] = ['200000000000000001', '200000000000000002', '200000000000000003'];
  const ids: Record<string, string> = { 'c-den': den, 'c-general': general, 'c-news': news };
  for (const c of backup.channels) Object.assign(c, { id: ids[c.id]!, parentId: c.parentId ? ids[c.parentId]! : null });
  // The first channel's topic names one that is made after it.
  Object.assign(backup.channels[1]!, { topic: `News is in <#${news}>, not in <#999>`, messages: [{ author: 'Rat', avatar: null, content: `see <#${news}> <@&${OLD_GUILD}>`, attachments: [], createdAt: 1 }] });
  const keys = SETTING_USES.map((u) => u.key);
  Object.assign(backup.botSettings!, Object.fromEntries(keys.map((k) => [k, general])));

  const result = await restoreBackup(guild, backup, { mode: 'missing', bans: false, messages: true }, store);
  assert.deepEqual(result.errors, []);
  const now = result.channelMap.get(general)!;
  const settings = store.getSettings('g-new');
  assert.deepEqual(keys.filter((k) => settings[k] !== now), [], 'every setting that holds a channel follows it');
  const topics = calls.filter((c) => c.op === 'channel.edit').map((c) => [c.args.id, c.args.topic]);
  assert.deepEqual(topics, [[now, `News is in <#${result.channelMap.get(news)}>, not in <#999>`]]);
  assert.equal((calls.find((c) => c.op === 'webhook.send')!.args.m as { content: string }).content, `see <#${result.channelMap.get(news)}> <@&g-new>`);
});

test('restoreBackup posts cards again: Ordis writes his own himself, everything else stands under the name of its author', async () => {
  const { guild, calls } = fakeGuild({ roles: ['g-new'], channels: [] });
  const backup = sampleBackup();
  const card = (who: string) => ({ title: 'Rules', description: `Be kind, or ask <@&${who}>`, color: 0xffffff, fields: [{ name: 'Who', value: `<@&${who}>`, inline: true }], footer: { text: 'The den' }, thumbnail: { url: 'https://example.com/logo.png' } });
  const by = (author: string, content: string, more: object = {}) => ({ author, avatar: null, content, attachments: [], createdAt: 1, ...more });
  backup.channels[1]!.messages = [by('Ordis', '', { embeds: [card(OLD_GUILD)], own: true }), by('Rat', 'refuse me'), by('Builds', 'new', { embeds: [{ title: 'Build 5' }] }), by('Nobody', '')];
  backup.channels[2]!.messages = [by('Ordis', 'Welcome to the news.', { own: true })];

  const result = await restoreBackup(guild, backup, { mode: 'missing', bans: false, messages: true }, new Store(':memory:'));
  const [general, news] = ['c-general', 'c-news'].map((id) => result.channelMap.get(id)!);
  const quiet = { parse: [] };
  assert.deepEqual(calls.filter((c) => /^(webhook|channel\.send)/.test(c.op)).map((c) => [c.op, c.args.id, c.args.m]), [
    ['channel.send', general, { embeds: [card('g-new')], allowedMentions: quiet }],
    ['webhook.create', general, undefined],
    ['webhook.send', general, { content: 'new', embeds: [{ title: 'Build 5' }], allowedMentions: quiet, username: 'Builds', avatarURL: undefined }],
    ['webhook.delete', general, undefined],
    // Nobody else wrote there, so there is no webhook.
    ['channel.send', news, { content: 'Welcome to the news.', allowedMentions: quiet }],
  ]);
  assert.equal(result.messagesPosted, 3);
  assert.deepEqual(result.errors, ['messages in #general: 1 not posted (refused)'], 'one that is refused does not stop the others');
});

test('putBack takes a clan emblem only where none is known, and never a damaged one', async () => {
  const good = Buffer.alloc(256, 7).toString('base64');
  const run = async (fingerprint: string, store = new Store(':memory:')) => {
    const { guild } = fakeGuild({ roles: [], channels: [] });
    const kept: Kept = { roleMenu: { channelId: null, roles: [] }, stickies: [], activities: [], noXp: [], emblem: { clanText: 'The Rats Den 69#043', fingerprint } };
    const result = await restoreBackup(guild, sampleBackup(), { mode: 'missing', bans: false, messages: false }, store);
    const ctx = { store, config: { DISCORD_GUILD_ID: guild.id }, client: { user: { id: 'ordis' } } };
    const back = await putBack(ctx as never, guild, { ...sampleBackup(), kept }, { mode: 'missing' }, result);
    return { back, errors: result.errors, known: store.getSsReference(guild.id) };
  };
  const { back, errors, known } = await run(good);
  assert.deepEqual([back, errors, known?.fingerprint.length], [['the clan emblem for the screenshot roles'], [], 256]);

  // Against a damaged one every member's card would be refused.
  for (const broken of ['', 'AAAA', 'not base64 at all']) assert.deepEqual(await run(broken), { back: [], errors: ['the clan emblem: it is damaged in the backup'], known: null });

  const own = new Store(':memory:');
  own.setSsReference(fakeGuild({ roles: [], channels: [] }).guild.id, new Uint8Array(256).fill(9), 'The Rats Den 69#043');
  const kept = await run(good, own);
  assert.deepEqual([kept.back, kept.known?.fingerprint[0]], [[], 9]);
});

test('restoreBackup without administrator rights makes roles without what Ordis may not give, and says so', async () => {
  const { guild, calls } = fakeGuild({ roles: ['g-new'], channels: [], permissions: PermissionFlagsBits.ManageRoles | PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ViewChannel });
  const backup = sampleBackup();
  backup.roles[1]!.permissions = String(PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages);
  const result = await restoreBackup(guild, backup, { mode: 'missing', bans: false, messages: false }, new Store(':memory:'));
  const roles = calls.filter((c) => c.op === 'role.create').map((c) => [c.args.name, c.args.permissions]);
  assert.deepEqual(roles, [['Verified', PermissionFlagsBits.ViewChannel], ['Leadership', 0n]]);
  assert.deepEqual(result.errors, ["role Verified: made without Send Messages, which Ordis doesn't have himself", "role Leadership: made without Administrator, which Ordis doesn't have himself"]);
});

test('a backup of a Discord server moves to Fluxer without its bans and member permissions, and keeps the channel types', async () => {
  usePlatform({ ...DISCORD, id: 'fluxer', name: 'Fluxer' });
  try {
    const { guild, calls } = fakeGuild({ roles: ['g-new'], channels: [], permissions: PermissionFlagsBits.ViewChannel });
    const backup = sampleBackup();
    backup.channels[1]!.overwrites.push({ id: 'u-rat', type: 1, allow: '1024', deny: '0' });
    // Slash commands are Discord's: nothing Ordis would have to have on Fluxer.
    backup.roles[1]!.permissions = String(PermissionFlagsBits.ViewChannel | PermissionFlagsBits.UseApplicationCommands);
    backup.roles.splice(2, 1);
    const current = { guildId: 'g', roleIds: new Set<string>(), channelIds: new Set<string>(), emojiNames: new Set<string>(), banIds: new Set<string>() };
    assert.equal(planRestore(current, backup, { mode: 'missing', bans: true, messages: true }).bansAdd, 0);

    const result = await restoreBackup(guild, backup, { mode: 'missing', bans: true, messages: false }, new Store(':memory:'));
    assert.deepEqual(result.errors, []);
    assert.equal(calls.filter((c) => c.op === 'ban').length, 0);
    const made = Object.fromEntries(calls.filter((c) => c.op === 'channel.create').map((c) => [c.args.name, c.args]));
    assert.equal(made.news!.type, ChannelType.GuildAnnouncement);
    assert.ok(!(made.general!.permissionOverwrites as { type: OverwriteType }[]).some((o) => o.type === OverwriteType.Member));
    // The other way round it is the same: a backup taken on Fluxer says so.
    usePlatform(DISCORD);
    assert.equal(planRestore(current, { ...backup, platform: 'fluxer' }, { mode: 'missing', bans: true, messages: true }).bansAdd, 0);
    assert.equal(planRestore(current, backup, { mode: 'missing', bans: true, messages: true }).bansAdd, 1);
  } finally {
    usePlatform(DISCORD);
  }
});
