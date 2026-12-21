import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ChannelType, type GuildChannel, PermissionFlagsBits as P } from 'discord.js';
import { startHttpServer } from '../../src/http.js';
import { configureWorldState } from '../../src/warframe/worldstate.js';
import { type Ordis, answerTo, outside, startOrdis, textOf, written } from './ordis.js';
import { type Channel, FluxerServer, type Role, type User, until } from './server.js';

const TOKEN = 'a-token-for-the-tests-of-the-mcp-server';

interface Tools {
  client: McpClient;
  /** Calls a tool and gives what it answered; an error of the tool fails the test. */
  call: <T = Record<string, unknown>>(name: string, args?: Record<string, unknown>) => Promise<T>;
  /** Calls a tool that has to refuse, and gives what it says. */
  refuse: (name: string, args?: Record<string, unknown>) => Promise<string>;
  close: () => Promise<void>;
}

/** The bot's own MCP server, talked to over HTTP like Claude Code does it. */
async function connect(ordis: Ordis): Promise<Tools> {
  const http = startHttpServer({ ...ordis.ctx, config: { ...ordis.ctx.config, HTTP_PORT: 0, HTTP_HOST: '127.0.0.1', MCP_AUTH_TOKEN: TOKEN } });
  await new Promise<void>((resolve) => http.once('listening', resolve));
  const client = new McpClient({ name: 'test', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));
  const run = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return { failed: result.isError === true, text: (result.content as { text: string }[])[0]!.text };
  };
  return {
    client,
    call: async <T>(name: string, args?: Record<string, unknown>) => {
      const { failed, text } = await run(name, args);
      assert.equal(failed, false, `${name}: ${text}`);
      return JSON.parse(text) as T;
    },
    refuse: async (name, args) => {
      const { failed, text } = await run(name, args);
      assert.equal(failed, true, `${name} should refuse, and said ${text}`);
      return text;
    },
    close: async () => {
      await client.close();
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}

/** The overwrites of a channel by name: what is allowed and what is taken. */
const shownRights = (server: FluxerServer, c: Channel): Record<string, [string, string]> =>
  Object.fromEntries(
    c.permission_overwrites!.map((o) => [o.id === server.guildId ? '@everyone' : (server.roles.get(o.id)?.name ?? server.users.get(o.id)?.username ?? o.id), [String(o.allow), String(o.deny)] as [string, string]]),
  );
const bits = (...all: bigint[]) => String(all.reduce((sum, b) => sum | b, 0n));

describe('the MCP server managing a server on Fluxer', () => {
  let server: FluxerServer;
  let ordis: Ordis;
  let mcp: Tools;
  let staff: Role;
  let general: Channel;
  let category: Channel;
  let mia: User;

  before(async () => {
    configureWorldState({ enabled: false });
    server = await FluxerServer.start();
    for (const r of server.members.get(server.bot.id)!.roles) server.roles.get(r)!.position = 50;
    staff = server.addRole('Staff', { permissions: P.ManageMessages, position: 20 });
    category = server.addChannel('🌌 WARFRAME', { type: ChannelType.GuildCategory });
    general = server.addChannel('general', { parent_id: category.id });
    server.addChannel('trading', { parent_id: category.id });
    server.addChannel('Voice', { type: ChannelType.GuildVoice, parent_id: category.id });
    server.addEmoji('forma');
    mia = server.addMember('mia', { user: { global_name: 'Mia' } });
    ordis = await startOrdis(server);
    mcp = await connect(ordis);
  });
  after(async () => {
    await mcp.close();
    await ordis.stop();
    await server.close();
  });

  const audited = (action: number) => server.audit.filter((e) => e.action_type === action).at(-1);
  const live = (id: string) => server.channels.get(id)!;

  it('speaks of the service it is on, and of nothing that service lacks', async () => {
    assert.match(mcp.client.getInstructions() ?? '', /Warframe clan "The Rats Den 69" and its Fluxer server/);
    const { tools } = await mcp.client.listTools();
    assert.ok(tools.length > 45, `${tools.length} tools`);
    for (const t of tools) assert.doesNotMatch(`${t.title} ${t.description} ${JSON.stringify(t.inputSchema)}`, /Discord(?! markup)/, t.name);
    const role = JSON.stringify(tools.find((t) => t.name === 'create_role')!.inputSchema);
    for (const has of ['ModerateStage', 'ViewChannelMembers', 'SendPolls', 'ManageThreads']) assert.ok(role.includes(`"${has}"`), has);
    for (const lacks of ['UseApplicationCommands', 'ManageEvents', 'UseSoundboard', 'ViewGuildInsights']) assert.ok(!role.includes(`"${lacks}"`), lacks);
  });

  it('shows how the server is built', async () => {
    interface Shown { server: { name: string; memberCount: number }; bot: { isAdministrator: boolean; permissions: string[] }; categories: { name: string; channels: { name: string; type: string }[] }[]; roles: { name: string; permissions: string[] }[]; emojis: { name: string }[] }
    const s = await mcp.call<Shown>('get_server_structure');
    assert.deepEqual([s.server.name, s.server.memberCount, s.bot.isAdministrator], ['The Rats Den 69', 3, true]);
    assert.ok(s.bot.permissions.includes('ViewChannelMembers') && !s.bot.permissions.includes('UseApplicationCommands'), s.bot.permissions.join());
    assert.deepEqual(s.categories.map((c) => [c.name, c.channels.map((x) => `${x.name} ${x.type}`)]), [['🌌 WARFRAME', ['general GuildText', 'trading GuildText', 'Voice GuildVoice']]]);
    assert.deepEqual(s.roles.map((r) => [r.name, r.permissions.length > 10 ? 'many' : r.permissions]), [['Cephalon Ordis', ['Administrator']], ['Staff', ['ManageMessages']], ['@everyone', 'many']]);
    assert.deepEqual(s.emojis.map((e) => e.name), ['forma']);
    const all = await mcp.call<{ channels: { name: string; botCanPost: boolean }[]; roles: { name: string }[] }>('list_channels_and_roles');
    assert.deepEqual([all.channels.map((c) => [c.name, c.botCanPost]), all.roles.map((r) => r.name)], [[['general', true], ['trading', true]], ['Staff']]);
  });

  it('makes a category and channels of every kind, where they were asked for and with their permissions', async () => {
    const made = await mcp.call<{ id: string; name: string }>('create_category', { name: '🛠️ STAFF', position: 0, overwrites: [{ target_id: server.guildId, deny: ['ViewChannel'] }, { target_id: staff.id, allow: ['ViewChannel', 'ModerateStage'] }], reason: 'a room for the staff' });
    assert.equal(made.name, '🛠️ STAFF');
    assert.deepEqual(shownRights(server, live(made.id)), { '@everyone': ['0', bits(P.ViewChannel)], Staff: [bits(P.ViewChannel, 1n << 55n), '0'] });
    assert.deepEqual(server.listed().filter((c) => c.type === ChannelType.GuildCategory).map((c) => c.name), ['🛠️ STAFF', '🌌 WARFRAME']);
    assert.match(String(audited(10)?.reason), /^Cephalon Ordis via MCP: a room for the staff$/);

    const kinds: Record<string, ChannelType> = { text: ChannelType.GuildText, voice: ChannelType.GuildVoice, announcement: ChannelType.GuildAnnouncement, forum: ChannelType.GuildForum, stage: ChannelType.GuildStageVoice };
    for (const [type, kind] of Object.entries(kinds)) {
      const c = await mcp.call<{ id: string; category: string }>('create_channel', { name: `${type} room`, type, category_id: made.id });
      assert.deepEqual([live(c.id).type, c.category], [kind, '🛠️ STAFF'], type);
      assert.deepEqual(shownRights(server, live(c.id)), shownRights(server, live(made.id)), `${type}: the permissions of its category`);
    }
    const first = await mcp.call<{ id: string; name: string }>('create_channel', { name: 'Mod Log', category_id: made.id, position: 0, topic: 'What the staff did', slowmode_seconds: 5, overwrites: [{ target_id: mia.id, allow: ['ViewChannel'] }] });
    assert.deepEqual([first.name, live(first.id).topic, live(first.id).rate_limit_per_user, shownRights(server, live(first.id))], ['mod-log', 'What the staff did', 5, { mia: [bits(P.ViewChannel), '0'] }]);
    assert.deepEqual(server.listed().filter((c) => c.parent_id === made.id).map((c) => c.name), ['mod-log', 'text-room', 'announcement-room', 'forum-room', 'voice room', 'stage room']);
    assert.match(await mcp.refuse('create_channel', { name: 'x', category_id: general.id }), /is not a category/);
  });

  it('edits a channel and moves it to a place in another category', async () => {
    const to = await mcp.call<{ id: string }>('create_category', { name: 'Archive of old', overwrites: [{ target_id: server.guildId, deny: ['SendMessages'] }] });
    for (const name of ['one', 'two', 'three']) await mcp.call('create_channel', { name, category_id: to.id });
    const c = await mcp.call<{ id: string }>('create_channel', { name: 'wanderer', category_id: category.id, topic: 'Old' });
    interface Edited { before: { name: string; category: string }; after: { name: string; category: string; position: number } }
    const edited = await mcp.call<Edited>('edit_channel', { channel_id: c.id, name: 'settled', topic: 'New', category_id: to.id, position: 1, slowmode_seconds: 10, sync_with_category: true });
    assert.deepEqual([edited.before, edited.after.name, edited.after.category], [{ name: 'wanderer', category: '🌌 WARFRAME', position: edited.before && (edited.before as { position?: number }).position }, 'settled', 'Archive of old']);
    assert.deepEqual(server.listed().filter((x) => x.parent_id === to.id).map((x) => x.name), ['one', 'settled', 'two', 'three']);
    assert.deepEqual([live(c.id).topic, live(c.id).rate_limit_per_user, shownRights(server, live(c.id))], ['New', 10, { '@everyone': ['0', bits(P.SendMessages)] }]);

    // Fluxer keeps the permissions of a role that is gone on the category; they are not copied along.
    const gone = await mcp.call<{ id: string }>('create_role', { name: 'Gone' });
    await until(() => ordis.client.guilds.cache.get(server.guildId)!.roles.cache.has(gone.id), 'the role');
    await mcp.call('set_channel_permissions', { channel_id: to.id, target_id: gone.id, allow: ['ViewChannel'] });
    await mcp.call('delete_role', { role_id: gone.id, confirm: true });
    await until(() => !ordis.client.guilds.cache.get(server.guildId)!.roles.cache.has(gone.id), 'the role to be gone');
    assert.equal(live(to.id).permission_overwrites!.length, 2);
    await mcp.call('edit_channel', { channel_id: c.id, sync_with_category: true });
    assert.deepEqual(live(c.id).permission_overwrites!.map((o) => o.id), [server.guildId]);

    // An empty topic takes it away; only a position moves it in its own category; null takes it out of any.
    await mcp.call('edit_channel', { channel_id: c.id, topic: '' });
    assert.equal(live(c.id).topic, null);
    await mcp.call('edit_channel', { channel_id: c.id, position: 3 });
    assert.deepEqual(server.listed().filter((x) => x.parent_id === to.id).map((x) => x.name), ['one', 'two', 'three', 'settled']);
    await mcp.call('edit_channel', { channel_id: c.id, category_id: null });
    assert.equal(live(c.id).parent_id, null);
  });

  it('sets, clears and removes permissions, also those only Fluxer has', async () => {
    const c = await mcp.call<{ id: string }>('create_channel', { name: 'rights' });
    const set = (args: Record<string, unknown>) => mcp.call<{ allow: string[]; deny: string[] }>('set_channel_permissions', { channel_id: c.id, target_id: staff.id, ...args });
    await set({ allow: ['ViewChannel', 'ViewChannelMembers'], deny: ['SendMessages', 'SeeVotesOnAnonymousPolls'] });
    assert.deepEqual(shownRights(server, live(c.id)), { Staff: [bits(P.ViewChannel, 1n << 54n), bits(P.SendMessages, 1n << 56n)] });
    await until(() => (ordis.client.guilds.cache.get(server.guildId)!.channels.resolve(c.id) as GuildChannel | null)?.permissionOverwrites.cache.size, 'Ordis to know of it');
    const after = await set({ allow: ['SendMessages'], neutral: ['ViewChannel', 'SeeVotesOnAnonymousPolls'] });
    assert.deepEqual(shownRights(server, live(c.id)), { Staff: [bits(P.SendMessages, 1n << 54n), '0'] });
    assert.ok(Array.isArray(after.allow));
    assert.match(await mcp.refuse('set_channel_permissions', { channel_id: c.id, target_id: staff.id, allow: ['UseApplicationCommands'] }), /UseApplicationCommands|Invalid/);
    await set({ remove: true });
    assert.deepEqual(shownRights(server, live(c.id)), {});
  });

  it('puts a channel into a hidden archive instead of deleting it', async () => {
    const old = await mcp.call<{ id: string }>('create_channel', { name: 'sortie-archon', category_id: category.id, overwrites: [{ target_id: server.guildId, allow: ['ViewChannel'], deny: ['SendMessages'] }] });
    interface Archived { archived: string; previous: { category: { name: string }; overwrites: { allow: string[]; deny: string[] }[] } }
    const done = await mcp.call<Archived>('archive_channel', { channel_id: old.id, reason: 'merged' });
    assert.deepEqual([done.archived, done.previous.category.name, done.previous.overwrites.map((o) => [o.allow, o.deny])], ['sortie-archon', '🌌 WARFRAME', [[['ViewChannel'], ['SendMessages']]]]);
    const archive = live(live(old.id).parent_id!);
    assert.equal(archive.name, '🗄️ ARCHIVE');
    assert.deepEqual(shownRights(server, live(old.id)), { '@everyone': ['0', bits(P.ViewChannel)], CephalonOrdis: [bits(P.ViewChannel, P.ManageChannels), '0'] });
    await until(() => ordis.client.guilds.cache.get(server.guildId)!.channels.resolve(archive.id), 'the archive');
    const second = await mcp.call<{ id: string }>('create_channel', { name: 'second' });
    await mcp.call('archive_channel', { channel_id: second.id });
    assert.equal(live(second.id).parent_id, archive.id, 'there is one archive');
  });

  it('makes, changes, moves and deletes roles', async () => {
    const made = await mcp.call<{ id: string; position: number }>('create_role', { name: 'Rat Squire', color: '#3b9ac7', hoist: true, mentionable: true, permissions: ['ViewChannel', 'ModerateStage'], reason: 'a new rank' });
    const role = server.roles.get(made.id)!;
    assert.deepEqual([role.name, role.color, role.hoist, role.mentionable, role.permissions], ['Rat Squire', 0x3b9ac7, true, true, bits(P.ViewChannel, 1n << 55n)]);
    for (const name of ['A', 'B', 'C']) await mcp.call('create_role', { name });
    await until(() => ordis.client.guilds.cache.get(server.guildId)!.roles.cache.size === server.roles.size, 'the roles');
    const order = () => [...server.roles.values()].filter((r) => r.position > 0).sort((a, b) => b.position - a.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1)).map((r) => r.name);
    const top = order().indexOf('Staff') - 1;
    assert.equal(top, 0, `Ordis, then Staff: ${order().join()}`);
    const target = server.roles.size - 3;
    const edited = await mcp.call<{ after: { name: string; color: string } }>('edit_role', { role_id: made.id, name: 'Rat Knight', color: 'ff0000', permissions: [], position: target });
    assert.deepEqual([edited.after.name, edited.after.color, role.permissions], ['Rat Knight', '#ff0000', '0']);
    assert.deepEqual(order().slice(0, 3), ['Cephalon Ordis', 'Staff', 'Rat Knight']);

    const own = server.members.get(server.bot.id)!.roles[0]!;
    assert.match(await mcp.refuse('edit_role', { role_id: own, name: 'x' }), /managed by an integration/);
    const boss = server.addRole('Boss', { position: 60 });
    server.dispatch('GUILD_ROLE_CREATE', { guild_id: server.guildId, role: boss });
    await until(() => ordis.client.guilds.cache.get(server.guildId)!.roles.cache.has(boss.id), 'the role above');
    assert.match(await mcp.refuse('edit_role', { role_id: boss.id, name: 'x' }), /Drag the bot's role above it in Community settings → Roles/);
    assert.match(await mcp.refuse('edit_role', { role_id: made.id, position: 50 }), /can't be moved to or above/);

    const gone = await mcp.call<{ deleted: { name: string } }>('delete_role', { role_id: made.id, confirm: true, reason: 'a test' });
    assert.deepEqual([gone.deleted.name, server.roles.has(made.id), audited(32)?.reason], ['Rat Knight', false, 'Cephalon Ordis via MCP: a test']);
  });

  it("changes the server's settings within what Fluxer has", async () => {
    const afk = await mcp.call<{ id: string }>('create_channel', { name: 'AFK', type: 'voice' });
    const done = await mcp.call('edit_server', { verification_level: 3, system_channel_id: general.id, afk_channel_id: afk.id, afk_timeout_seconds: 900 });
    assert.deepEqual(done, { systemChannel: 'general', afkChannel: 'AFK', afkTimeout: 900, verificationLevel: 3 });
    assert.deepEqual([server.guild.verification_level, server.guild.system_channel_id, server.guild.afk_channel_id, server.guild.afk_timeout], [3, general.id, afk.id, 900]);
    assert.match(await mcp.refuse('edit_server', { verification_level: 4 }), /verification_level/);
  });

  it('writes, pins, reads, changes and deletes messages', async () => {
    const c = live((await mcp.call<{ id: string }>('create_channel', { name: 'rules' })).id);
    const posted = await mcp.call<{ messageId: string; link: string; pinned: boolean }>('post_message', { channel_id: c.id, content: 'Be kind to @everyone.', pin: true });
    assert.equal(posted.link, `https://fluxer.example/channels/${server.guildId}/${c.id}/${posted.messageId}`);
    const message = server.of(c).find((m) => m.id === posted.messageId)!;
    assert.deepEqual([message.pinned, message.mention_everyone], [true, false]);

    const edited = await mcp.call<{ link: string }>('edit_message', { channel_id: c.id, message_id: posted.messageId, embed: { title: 'Rules', description: '1. Be kind.', fields: [{ name: 'And', value: 'have fun', inline: true }], logo: true, footer: 'The Rats Den 69' }, content: '' });
    assert.equal(edited.link, posted.link);
    assert.equal(textOf(server.of(c).find((m) => m.id === posted.messageId)!), 'Rules\n1. Be kind.\nAnd\nhave fun\nThe Rats Den 69');

    const said = server.say(mia, c, 'hello');
    const read = await mcp.call<{ messages: { author: string; content: string; pinned: boolean; embeds: { title: string }[] }[] }>('read_messages', { channel_id: c.id, limit: 10 });
    assert.deepEqual(read.messages.map((m) => [m.author, m.content, m.pinned, m.embeds.map((e) => e.title)]), [['mia', 'hello', false, []], ['CephalonOrdis', '', false, []], ['CephalonOrdis', '', true, ['Rules']]], 'newest first; the one in the middle says that a message was pinned');
    assert.match(await mcp.refuse('edit_message', { channel_id: c.id, message_id: said.id, content: 'x' }), /only edit messages he wrote himself\. Edit this one in Fluxer/);
    assert.match(await mcp.refuse('delete_message', { channel_id: c.id, message_id: said.id, confirm: true }), /only deletes messages he wrote himself/);
    await mcp.call('delete_message', { channel_id: c.id, message_id: posted.messageId, confirm: true });
    assert.ok(!server.of(c).some((m) => m.id === posted.messageId));
    server.say(mia, c, 'more');
    const cleared = await mcp.call<{ deleted: number }>('clear_messages', { channel_id: c.id, confirm: true });
    assert.deepEqual([cleared.deleted, server.of(c).length], [3, 0]);
  });

  it('sets the channels of the bot, posts events and announcements, and links to them', async () => {
    const news = live((await mcp.call<{ id: string }>('create_channel', { name: 'announcements', type: 'announcement' })).id);
    const saved = await mcp.call('update_bot_settings', { announcements_channel_id: news.id, welcome_channel_id: general.id });
    assert.deepEqual([saved.announcementsChannelId, saved.welcomeChannelId], [news.id, general.id]);
    assert.match(await mcp.refuse('update_bot_settings', { welcome_channel_id: category.id }), /wrong kind of channel/);

    const event = await mcp.call<{ id: number; link: string }>('create_event', { title: 'Eidolon hunt', starts_at: '2h', ends_at: '1h', description: 'Bring a lure.', repeat: 'weekly' });
    const post = written(server, news).at(-1)!;
    assert.equal(event.link, `https://fluxer.example/channels/${server.guildId}/${news.id}/${post.id}`);
    assert.match(textOf(post), /Eidolon hunt/);
    assert.equal(post.pinned, true, 'an event is pinned: Fluxer has no list of events');
    const list = await mcp.call<{ title: string; link: string; repeats: string }[]>('list_events');
    assert.deepEqual(list.map((e) => [e.title, e.link, e.repeats]), [['Eidolon hunt', event.link, 'every week']]);
    assert.equal((await mcp.call('set_event_repeat', { event_id: event.id, repeat: 'never' })).repeats, null);
    await mcp.call('cancel_event', { event_id: event.id });
    assert.match(textOf(server.of(news).find((m) => m.id === post.id)!), /CANCELLED: Eidolon hunt/);

    const sent = await mcp.call<{ messageId: string; link: string }>('send_announcement', { message: 'Baro is here, @everyone', title: 'News', ping_role_id: staff.id });
    const told = server.of(news).find((m) => m.id === sent.messageId)!;
    assert.equal(sent.link, `https://fluxer.example/channels/${server.guildId}/${news.id}/${told.id}`);
    assert.deepEqual([told.mention_roles, told.mention_everyone], [[staff.id], false]);
    const overview = await mcp.call<{ server: { service: string; name: string } }>('get_clan_overview');
    assert.deepEqual([overview.server.service, overview.server.name], ['Fluxer', 'The Rats Den 69']);
  });

  it('looks after the members: roster, levels, roles to pick, greeting', async () => {
    await mcp.call('register_member', { user_id: mia.id, ign: 'MiaPrime', mastery_rank: 30 });
    assert.match(await mcp.refuse('register_member', { user_id: '123456789012345678', ign: 'x' }), /is not in the clan server/);
    const roster = await mcp.call<{ ign: string; userId: string; username: string; displayName: string }[]>('list_clan_members');
    assert.deepEqual(roster.map((m) => [m.ign, m.userId, m.username, m.displayName]), [['MiaPrime', mia.id, 'mia', 'Mia']]);

    const levels = await mcp.call<{ results: { name: string; after: number }[] }>('set_member_level', { user_ids: [mia.id], level: 12 });
    assert.deepEqual(levels.results.map((r) => [r.name, r.after]), [['Mia', 12]]);
    const listed = await mcp.call<{ members: { name: string; level: number }[] }>('list_member_levels', { min_level: 10 });
    assert.deepEqual(listed.members.map((m) => [m.name, m.level]), [['Mia', 12]]);

    const pc = await mcp.call<{ id: string }>('create_role', { name: 'PC' });
    await until(() => ordis.client.guilds.cache.get(server.guildId)!.roles.cache.has(pc.id), 'the role');
    await mcp.call('set_self_role', { role_id: pc.id, group: 'Platform', emoji: '🖥️' });
    const panel = await mcp.call<{ url: string }>('post_roles_panel', { channel_id: general.id });
    const post = written(server, general).at(-1)!;
    assert.equal(panel.url, `https://fluxer.example/channels/${server.guildId}/${general.id}/${post.id}`);
    assert.match(textOf(post), /Tap an emoji below to get a role/);
    assert.match(await mcp.refuse('delete_role', { role_id: pc.id, confirm: true }), /is in the self-assign menu/);
    assert.deepEqual((await mcp.call<{ roleId: string }[]>('list_self_roles')).map((r) => r.roleId), [pc.id]);
    await mcp.call('set_self_role', { role_id: pc.id, remove: true });

    const greeting = await answerTo(server, general, () => mcp.call('test_welcome', { user_id: mia.id }), 'the greeting');
    assert.match(textOf(greeting), new RegExp(`<@${mia.id}>`));
    await mcp.call('list_inactive_members', { days: 30 });
    await mcp.call('set_activity', { name: 'Eidolons', image_url: 'https://example.com/eidolon.png', channel_id: general.id });
    assert.equal((await mcp.call<unknown[]>('list_activities')).length, 1);
    await mcp.call('remove_activity', { name: 'Eidolons' });
  });

  it('reports on its own health and takes a backup of the server', async () => {
    const health = await mcp.call<{ fluxer: { ready: boolean; memberCount: number }; discord?: unknown }>('get_bot_health');
    assert.deepEqual([health.fluxer.ready, health.fluxer.memberCount, health.discord], [true, 3, undefined]);
    const backup = await mcp.call<{ id: number; channels: number; roles: number }>('create_backup', { label: 'before the tests' });
    const kept = await mcp.call<{ id: number; label: string }[]>('list_backups');
    assert.deepEqual(kept.map((b) => [b.id, b.label]), [[backup.id, 'before the tests']]);
    assert.ok(backup.channels > 10 && backup.roles > 3, JSON.stringify(backup));
    assert.deepEqual((await mcp.call<{ entries: unknown[] }>('get_ai_log')).entries, []);
    const answer = await mcp.call<{ content: string }>('test_answer', { question: 'help' });
    assert.ok(answer.content.length > 20);
  });

  it('waits when Fluxer says it is too fast, and tries again when the server is locked', async () => {
    const before = server.requests.length;
    server.troubles.push({ method: 'POST', path: /^\/guilds\/\d+\/channels$/, status: 429, code: 'RATE_LIMITED', times: 1, headers: { 'Retry-After': '1', 'X-RateLimit-Limit': '10', 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset-After': '1' }, body: { global: false, retry_after: 1 } });
    const c = await mcp.call<{ id: string; name: string }>('create_channel', { name: 'patience' });
    assert.equal(c.name, 'patience');
    server.troubles.push({ method: 'PATCH', path: /^\/guilds\/\d+\/channels$/, status: 423, code: 'GENERAL_ERROR', times: 2, headers: { 'Retry-After': '1' } });
    await mcp.call('edit_channel', { channel_id: c.id, position: 0 });
    const statuses = server.requests.slice(before).filter((r) => (r.method === 'POST' || r.method === 'PATCH') && /^\/guilds\/\d+\/channels$/.test(r.path)).map((r) => r.status);
    assert.deepEqual(statuses, [429, 200, 423, 423, 204]);
    // Everything above went through at the first try, except for the person who isn't in the server.
    assert.deepEqual(server.refusals.filter((r) => !/ (429|423) /.test(r) && !/members\/123456789012345678 404/.test(r)), []);
  });
});

describe('the MCP server without being an administrator', () => {
  let server: FluxerServer;
  let ordis: Ordis;
  let mcp: Tools;

  before(async () => {
    server = await FluxerServer.start({ permissions: P.ViewChannel | P.SendMessages | P.ReadMessageHistory | P.EmbedLinks | P.AddReactions | P.ManageRoles | P.ChangeNickname });
    ordis = await startOrdis(server);
    mcp = await connect(ordis);
  });
  after(async () => {
    await mcp.close();
    await ordis.stop();
    await server.close();
  });

  it('says which permission is missing, as the app of Fluxer calls it', async () => {
    const said = await mcp.refuse('create_channel', { name: 'x' });
    assert.equal(said, `The bot lacks the "Manage channels" permission. In Community settings → Roles, give the bot's role Administrator (or Manage channels) and drag it to the top of the role list.`);
    assert.match(await mcp.refuse('edit_server', { verification_level: 1 }), /"Manage community" permission/);
  });

  it('hands on what Fluxer refuses instead of failing silently', async () => {
    // A role may only be given what Ordis has himself.
    assert.match(await mcp.refuse('create_role', { name: 'too much', permissions: ['BanMembers'] }), /[Mm]issing [Pp]ermissions/);
    assert.ok(![...server.roles.values()].some((r) => r.name === 'too much'));
    outside.clear();
  });
});
