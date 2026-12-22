import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { PermissionFlagsBits as P } from 'discord.js';
import { adminTraitJob } from '../../src/fluxer/admin-trait.js';
import { configureWorldState } from '../../src/warframe/worldstate.js';
import { type McpTools, type Ordis, connectMcp, startOrdis } from './ordis.js';
import { type Channel, FluxerServer, type User, until } from './server.js';

/** Every permission the tools use. */
const ALL = [
  'instance:config:view', 'instance:config:update', 'instance:limit_config:view', 'instance:limit_config:update', 'registration:review', 'user:lookup', 'user:update:traits',
  'user:update:badges', 'badge:list', 'badge:create', 'badge:update', 'report:view', 'report:resolve',
];
const TOOLS = [
  'get_fluxer_instance', 'update_fluxer_instance', 'get_fluxer_limits', 'update_fluxer_limits', 'sync_fluxer_admin_trait', 'get_fluxer_badges', 'set_up_fluxer_badges', 'give_fluxer_badge',
  'list_fluxer_signups', 'review_fluxer_signup', 'find_fluxer_user', 'list_fluxer_reports', 'resolve_fluxer_report',
];
const MiB = 1024 * 1024;

type Json = Record<string, any>;

describe('the MCP tools for the Fluxer instance itself', () => {
  let server: FluxerServer;
  let ordis: Ordis;
  let mcp: McpTools;
  let general: Channel;
  let mia: User;
  let fullKey: string;

  before(async () => {
    configureWorldState({ enabled: false });
    server = await FluxerServer.start();
    general = server.addChannel('general');
    mia = server.addMember('mia', { user: { global_name: 'Mia' } });
    // Ordis starts without a key; the connection below gets one with every permission.
    ordis = await startOrdis(server);
    fullKey = server.addAdminKey(...ALL);
    mcp = await connectMcp(ordis, { FLUXER_ADMIN_KEY: fullKey });
  });
  after(async () => {
    await mcp.close();
    await ordis.stop();
    await server.close();
  });

  /** The requests to the admin API that reached the server, of one method. */
  const adminCalls = (method?: string) => server.requests.filter((r) => r.path.startsWith('/admin/') && (!method || r.method === method));

  it('are listed on Fluxer, and without a key each one says how to make one', async () => {
    const bare = await connectMcp(ordis);
    try {
      assert.match(bare.client.getInstructions() ?? '', /The \*_fluxer_\* tools manage the Fluxer instance itself/);
      const names = (await bare.client.listTools()).tools.map((t) => t.name);
      for (const name of TOOLS) assert.ok(names.includes(name), name);
      const calls: [string, Json][] = [
        ['get_fluxer_instance', {}],
        ['update_fluxer_instance', { changes: { registration: { mode: 'approval' } }, confirm: true }],
        ['get_fluxer_limits', {}],
        ['update_fluxer_limits', { changes: { max_attachment_file_size: 25 * MiB }, confirm: true }],
        ['sync_fluxer_admin_trait', { confirm: true }],
        ['get_fluxer_badges', {}],
        ['set_up_fluxer_badges', { confirm: true }],
        ['give_fluxer_badge', { user_id: mia.id, badge: 'Founder' }],
        ['list_fluxer_signups', {}],
        ['review_fluxer_signup', { user_id: mia.id, decision: 'approve' }],
        ['find_fluxer_user', { query: 'mia' }],
        ['list_fluxer_reports', {}],
        ['resolve_fluxer_report', { report_id: '123456789012345678', resolution: 'no_violation' }],
      ];
      for (const [name, args] of calls) assert.match(await bare.refuse(name, args), /No admin key is set\. In Fluxer's admin panel, under Admin API Keys, .*FLUXER_ADMIN_KEY/, name);
      assert.deepEqual(adminCalls(), []);
    } finally {
      await bare.close();
    }
  });

  it('read the settings, all of them or some parts', async () => {
    const all = await mcp.call<Json>('get_fluxer_instance');
    assert.equal(all.instance, 'fluxer.example');
    assert.deepEqual(all.sections, ['registration', 'policy', 'integrations', 'self_hosted', 'notice']);
    assert.equal(all.settings.registration.mode, 'open');
    assert.equal(all.settings.integrations.smtp.password_set, true);
    const some = await mcp.call<Json>('get_fluxer_instance', { sections: ['policy'] });
    assert.deepEqual(Object.keys(some.settings), ['policy']);
    assert.equal(some.settings.policy.single_community_guild_id, server.guildId);
    assert.match(await mcp.refuse('get_fluxer_instance', { sections: ['registrations'] }), /No such part of the settings: registrations\. There are: registration, policy, integrations, self_hosted, notice\./);
  });

  it('change settings, and say what Fluxer did with them', async () => {
    const changes = { registration: { mode: 'approval', pending_approval_message: 'Staff lets you in soon.' } };
    const changed = await mcp.call<Json>('update_fluxer_instance', { changes, confirm: true });
    assert.deepEqual(changed.changed, ['registration']);
    assert.equal(changed.now.registration.mode, 'approval');
    assert.deepEqual(changed.warnings, []);
    assert.equal(changed.notReflected, undefined);
    assert.deepEqual(adminCalls('PATCH').at(-1)!.body, changes, 'only what changes is sent');
    assert.equal(server.admin.config.registration.mode, 'approval');
    assert.equal(server.admin.config.registration.admin_registration_urls_enabled, true, 'a field left out stays as it was');

    // An empty text comes back as null, and a field Fluxer doesn't know is dropped without a word: both are pointed out.
    const odd = await mcp.call<Json>('update_fluxer_instance', { changes: { registration: { pending_approval_message: '' }, policy: { made_up: true } }, confirm: true });
    assert.deepEqual(odd.notReflected, ['registration.pending_approval_message', 'policy.made_up']);
    assert.match(odd.note, /another form/);

    const closed = await mcp.call<Json>('update_fluxer_instance', { changes: { registration: { mode: 'closed', admin_registration_urls_enabled: false } }, confirm: true });
    assert.deepEqual(closed.warnings, ['Nobody can create an account now.']);
    await mcp.call('update_fluxer_instance', { changes: { registration: { mode: 'approval', admin_registration_urls_enabled: true } }, confirm: true });

    const refused = await mcp.refuse('update_fluxer_instance', { changes: { registration: { mode: 'invite_only' } }, confirm: true });
    assert.match(refused, /^Fluxer refused this \(HTTP 400, INVALID_FORM_BODY\)/);
    assert.match(refused, /\nregistration\.mode: Invalid option: expected open, approval or closed/);
    assert.equal(server.admin.config.registration.mode, 'approval', 'a refused change leaves the settings alone');
  });

  it('never send a secret, a part that does not exist or a change nobody confirmed', async () => {
    const sent = adminCalls('PATCH').length;
    assert.match(await mcp.refuse('update_fluxer_instance', { changes: { integrations: { smtp: { password: 'hunter2' } } }, confirm: true }), /integrations\.smtp\.password is a secret: the owner sets it in Fluxer's admin panel/);
    assert.match(await mcp.refuse('update_fluxer_instance', { changes: { sso: { providers: [{ client_secret: 'x' }] } }, confirm: true }), /sso\.providers\.client_secret is a secret/);
    assert.match(await mcp.refuse('update_fluxer_instance', { changes: { registrations: { mode: 'open' } }, confirm: true }), /No part of the settings that can be changed is called registrations\. There are: registration, policy, integrations, notice\./);
    assert.match(await mcp.refuse('update_fluxer_instance', { changes: { self_hosted: false }, confirm: true }), /is called self_hosted/);
    assert.match(await mcp.refuse('update_fluxer_instance', { changes: {}, confirm: true }), /Nothing to change/);
    const unconfirmed = await mcp.client
      .callTool({ name: 'update_fluxer_instance', arguments: { changes: { registration: { mode: 'open' } } } })
      .catch((err: Error) => ({ isError: true, content: [{ type: 'text', text: err.message }] }));
    assert.equal(unconfirmed.isError, true);
    assert.equal(adminCalls('PATCH').length, sent);
    assert.equal(server.admin.config.registration.mode, 'approval');
  });

  it('read the limits, all of them or some with what they are', async () => {
    const all = await mcp.call<Json>('get_fluxer_limits');
    assert.deepEqual(all.rules.map((r: Json) => r.id), ['default']);
    const limits = all.rules[0].limits;
    assert.deepEqual(Object.keys(limits), [
      'max_attachments_per_message', 'max_attachment_file_size', 'max_bot_attachment_file_size', 'max_message_length', 'max_screen_share_resolution', 'feature_higher_video_quality',
    ]);
    assert.deepEqual(limits.max_attachment_file_size, { value: 500 * MiB, size: '500 MiB', label: 'Max Attachment File Size' });
    assert.deepEqual(limits.feature_higher_video_quality, { value: 1, label: 'Higher Video Quality', toggle: true });
    const one = await mcp.call<Json>('get_fluxer_limits', { keys: ['max_attachment_file_size'] });
    assert.deepEqual(Object.keys(one.rules[0].limits), ['max_attachment_file_size']);
    assert.equal(one.rules[0].limits.max_attachment_file_size.description, 'Maximum size of each attachment file.');
    assert.match(await mcp.refuse('get_fluxer_limits', { keys: ['max_upload'] }), /No such limit: max_upload\. Without keys, get_fluxer_limits lists them all\./);
  });

  it('change a limit in the rule asked, and send every other rule back as it was', async () => {
    // A rule of the owner's for people with a trait: Fluxer takes the limits back only as the whole list.
    const trusted = { id: 'trusted', filters: { traits: ['trusted'] }, limits: { max_attachment_file_size: 100 * MiB } };
    server.admin.limits.rules.push(structuredClone(trusted));
    try {
      const changed = await mcp.call<Json>('update_fluxer_limits', { changes: { max_attachment_file_size: 25 * MiB }, confirm: true });
      assert.deepEqual(changed, {
        rule: 'default',
        changed: { max_attachment_file_size: { label: 'Max Attachment File Size', before: { value: 500 * MiB, size: '500 MiB' }, now: { value: 25 * MiB, size: '25 MiB' } } },
      });
      const sent = adminCalls('PUT').at(-1)!.body as Json;
      assert.equal(sent.limit_config.rules.length, 2, 'the whole list goes back');
      assert.equal(sent.limit_config.rules[0].limits.max_bot_attachment_file_size, 50 * MiB, 'the other limits of the rule are kept');
      assert.deepEqual(server.admin.limits.rules[1], trusted, 'the other rule is kept as it was');
      // Where it now differs, Fluxer's own value shows beside it.
      const now = await mcp.call<Json>('get_fluxer_limits', { keys: ['max_attachment_file_size'] });
      assert.deepEqual(now.rules[0].limits.max_attachment_file_size.fluxerDefault, { value: 500 * MiB, size: '500 MiB' });
      assert.deepEqual(now.rules[1], { id: 'trusted', filters: { traits: ['trusted'] }, limits: { max_attachment_file_size: { value: 100 * MiB, size: '100 MiB', label: 'Max Attachment File Size', description: 'Maximum size of each attachment file.' } } });

      await mcp.call('update_fluxer_limits', { rule: 'trusted', changes: { max_attachment_file_size: 50 * MiB }, confirm: true });
      assert.equal(server.admin.limits.rules[1]!.limits.max_attachment_file_size, 50 * MiB);
      assert.equal(server.admin.limits.rules[0]!.limits.max_attachment_file_size, 25 * MiB);
      // The answer marks the default rule's changed limit; a rule goes back only as Fluxer's schema has one.
      const resent = (adminCalls('PUT').at(-1)!.body as Json).limit_config.rules;
      assert.deepEqual(resent.map((r: Json) => Object.keys(r)), [['id', 'limits'], ['id', 'filters', 'limits']]);
    } finally {
      server.admin.limits.rules = server.admin.limits.rules.filter((r) => r.id !== 'trusted');
    }
  });

  it('never send a limit that does not exist, a value out of its range or a change nobody confirmed', async () => {
    const sent = adminCalls('PUT').length;
    assert.match(await mcp.refuse('update_fluxer_limits', { changes: { max_upload: 1 }, confirm: true }), /No such limit: max_upload\. get_fluxer_limits lists them\./);
    assert.match(await mcp.refuse('update_fluxer_limits', { changes: { feature_higher_video_quality: 2 }, confirm: true }), /feature_higher_video_quality is a toggle: 0 \(off\) or 1 \(on\)\./);
    assert.match(await mcp.refuse('update_fluxer_limits', { changes: { max_screen_share_resolution: 4320 }, confirm: true }), /max_screen_share_resolution goes from 720 to 2160\./);
    assert.match(await mcp.refuse('update_fluxer_limits', { rule: 'premium', changes: { max_message_length: 2000 }, confirm: true }), /No rule is called premium\. There are: default\./);
    assert.match(await mcp.refuse('update_fluxer_limits', { changes: {}, confirm: true }), /Nothing to change/);
    const unconfirmed = await mcp.client
      .callTool({ name: 'update_fluxer_limits', arguments: { changes: { max_attachment_file_size: 10 * MiB } } })
      .catch((err: Error) => ({ isError: true, content: [{ type: 'text', text: err.message }] }));
    assert.equal(unconfirmed.isError, true);
    assert.equal(adminCalls('PUT').length, sent);
    assert.equal(server.admin.limits.rules[0]!.limits.max_attachment_file_size, 25 * MiB);
  });

  it('add a rule for the people with a trait, and refuse a rule Fluxer would drop', async () => {
    try {
      const added = await mcp.call<Json>('update_fluxer_limits', {
        rule: 'admins', traits: ['community_admin'], changes: { max_attachments_per_message: 10, max_attachment_file_size: 25 * MiB }, confirm: true,
      });
      assert.equal(added.created, true);
      assert.deepEqual(added.traits, ['community_admin']);
      assert.deepEqual(added.changed.max_attachments_per_message, { label: 'Max Attachments per Message', before: { value: null }, now: { value: 10 } });
      assert.deepEqual(server.admin.limits.traitDefinitions, ['community_admin']);
      assert.deepEqual(server.admin.limits.rules.find((r) => r.id === 'admins'), {
        id: 'admins', filters: { traits: ['community_admin'] }, limits: { max_attachments_per_message: 10, max_attachment_file_size: 25 * MiB },
      });
      // Later it is changed without traits; other traits are refused.
      const changed = await mcp.call<Json>('update_fluxer_limits', { rule: 'admins', changes: { max_attachments_per_message: 5 }, confirm: true });
      assert.equal(changed.created, undefined);
      assert.equal(server.admin.limits.rules.find((r) => r.id === 'admins')!.limits.max_attachments_per_message, 5);
      const one = { max_attachments_per_message: 1 };
      assert.match(await mcp.refuse('update_fluxer_limits', { rule: 'admins', traits: ['vip'], changes: one, confirm: true }), /The rule admins is already there, for the traits community_admin: leave traits and community_features out/);
      assert.match(await mcp.refuse('update_fluxer_limits', { rule: 'paid', traits: ['premium'], changes: one, confirm: true }), /drops a rule for the trait premium/);
      assert.match(await mcp.refuse('update_fluxer_limits', { rule: 'Big Ones', traits: ['vip'], changes: one, confirm: true }), /A new rule needs a name of lowercase letters/);
      assert.match(
        await mcp.refuse('update_fluxer_limits', { rule: 'vips', changes: one, confirm: true }),
        /No rule is called vips\. There are: default, admins\. To add one, say whom it is for: traits \(people who have them\) or community_features/,
      );
    } finally {
      server.admin.limits.rules = server.admin.limits.rules.filter((r) => r.id !== 'admins');
      server.admin.limits.traitDefinitions = [];
    }
  });

  it('add a rule that counts inside the community only, and name in it what the default rule holds lower', async () => {
    const kept = structuredClone(server.admin.limits.rules);
    const guild = ordis.client.guilds.cache.get(server.guildId)!;
    const files = { max_attachments_per_message: 3, max_attachment_file_size: 8 * MiB };
    const community = () => server.admin.limits.rules.find((r) => r.id === 'community');
    try {
      await mcp.call('update_fluxer_limits', { changes: { max_attachments_per_message: 0, max_attachment_file_size: 0, max_message_length: 2000 }, confirm: true });
      const added = await mcp.call<Json>('update_fluxer_limits', { rule: 'community', community_features: ['BANNER'], changes: files, confirm: true });
      assert.equal(added.created, true);
      assert.deepEqual(added.communityFeatures, ['BANNER']);
      assert.equal(added.traits, undefined);
      assert.deepEqual(added.changed.max_attachment_file_size.now, { value: 8 * MiB, size: '8 MiB' });
      // Fluxer's app would take its built-in message length for a rule that leaves it out.
      assert.deepEqual(added.sameAsDefault, ['max_message_length']);
      assert.deepEqual(community(), { id: 'community', filters: { guildFeatures: ['BANNER'] }, limits: { max_message_length: 2000, ...files } });
      assert.deepEqual(server.admin.limits.traitDefinitions, []);
      assert.equal(server.admin.limits.rules.find((r) => r.id === 'default')!.limits.max_attachments_per_message, 0, 'everywhere else it stays as it was');
      const read = await mcp.call<Json>('get_fluxer_limits', { keys: ['max_attachments_per_message'] });
      assert.deepEqual(read.rules.map((r: Json) => [r.id, r.filters, r.limits.max_attachments_per_message.value]), [
        ['default', undefined, 0],
        ['community', { guildFeatures: ['BANNER'] }, 3],
      ]);
      // Later its limits change without saying again whom it is for.
      const changed = await mcp.call<Json>('update_fluxer_limits', { rule: 'community', changes: { max_attachments_per_message: 1 }, confirm: true });
      assert.equal(changed.created, undefined);
      assert.equal(changed.sameAsDefault, undefined);
      assert.equal(community()!.limits.max_attachments_per_message, 1);

      const sent = adminCalls('PUT').length;
      assert.match(
        await mcp.refuse('update_fluxer_limits', { rule: 'community', community_features: ['VERIFIED'], changes: files, confirm: true }),
        /The rule community is already there, for communities with BANNER: leave traits and community_features out/,
      );
      // A rule for a feature the community lacks would never count; STAGE_CHANNELS is only what newer versions tell the apps.
      guild.features.push('STAGE_CHANNELS' as never);
      assert.match(
        await mcp.refuse('update_fluxer_limits', { rule: 'stages', community_features: ['BANNER', 'STAGE_CHANNELS'], changes: files, confirm: true }),
        /The community doesn't have STAGE_CHANNELS, so the rule would never count\. It has: ANIMATED_ICON, ANIMATED_BANNER, BANNER, INVITE_SPLASH, VISITS_ENABLED\./,
      );
      assert.equal(adminCalls('PUT').length, sent);
    } finally {
      server.admin.limits.rules = kept;
      guild.features = guild.features.filter((f) => String(f) !== 'STAGE_CHANNELS');
    }
  });

  it("keep the admins' trait on exactly the community's admins once a rule needs it, and leave other traits alone", async () => {
    const king = server.addRole('Rat King', { permissions: P.Administrator });
    const rat = server.addMember('rat', { roles: [king.id] });
    const guild = ordis.client.guilds.cache.first()!;
    await until(() => guild.members.cache.has(rat.id) && guild.roles.cache.has(king.id), 'the member and the role');
    const hasKing = () => guild.members.cache.get(rat.id)?.roles.cache.has(king.id) === true;
    const traitCalls = () => adminCalls('PUT').filter((r) => r.path.endsWith('/traits')).length;
    const ids = (people: Json[]) => people.map((p) => p.id).sort();
    const admins = [server.owner.id, server.bot.id, rat.id].sort();
    const job = (key: string) => adminTraitJob({ ...ordis.ctx, config: { ...ordis.ctx.config, FLUXER_ADMIN_KEY: key } });
    try {
      // Without a rule for the trait, Ordis leaves it alone.
      const idle = await mcp.call<Json>('sync_fluxer_admin_trait', { confirm: true });
      assert.equal(idle.ruleExists, false);
      assert.match(idle.note, /No limit rule uses the trait community_admin/);
      assert.equal(traitCalls(), 0);

      server.admin.traits.set(rat.id, ['beta']);
      // Given by hand to someone who is no admin: Ordis never gave it, so it stays.
      server.admin.traits.set(mia.id, ['community_admin']);
      await mcp.call('update_fluxer_limits', { rule: 'admins', traits: ['community_admin'], changes: { max_attachments_per_message: 10 }, confirm: true });
      const first = await mcp.call<Json>('sync_fluxer_admin_trait', { confirm: true });
      assert.equal(first.ruleExists, true);
      assert.deepEqual(ids(first.admins), admins, 'the owner, Ordis and the member with an administrator role');
      assert.deepEqual(ids(first.added), admins);
      assert.deepEqual(first.removed, []);
      assert.deepEqual(server.admin.traits.get(rat.id), ['beta', 'community_admin'], 'the other traits go back as they were');
      assert.deepEqual(server.admin.traits.get(mia.id), ['community_admin']);
      const written = traitCalls();
      const again = await mcp.call<Json>('sync_fluxer_admin_trait', { confirm: true });
      assert.deepEqual([again.added, again.removed], [[], []]);
      assert.equal(traitCalls(), written, 'nobody is written to when nothing changes');

      // Whoever loses the role loses the trait, and keeps the others.
      server.setRoles(rat.id, []);
      await until(() => !hasKing(), 'the role taken away');
      const demoted = await mcp.call<Json>('sync_fluxer_admin_trait', { confirm: true });
      assert.deepEqual(ids(demoted.removed), [rat.id]);
      assert.deepEqual(server.admin.traits.get(rat.id), ['beta']);

      // The job does the same: quiet while the key may not read the limits, failing when it may not set traits.
      server.setRoles(rat.id, [king.id]);
      await until(hasKing, 'the role given back');
      await job(server.addAdminKey('user:lookup', 'user:update:traits'));
      assert.deepEqual(server.admin.traits.get(rat.id), ['beta']);
      await job(fullKey);
      assert.deepEqual(server.admin.traits.get(rat.id), ['beta', 'community_admin']);
      server.setRoles(rat.id, []);
      await until(() => !hasKing(), 'the role taken away again');
      await assert.rejects(job(server.addAdminKey('instance:limit_config:view', 'user:lookup')), /lacks the permission user:update:traits/);
    } finally {
      server.admin.limits.rules = server.admin.limits.rules.filter((r) => r.id !== 'admins');
      server.admin.limits.traitDefinitions = [];
      server.admin.traits.clear();
    }
  });

  it('show the sign-ups that wait without their address, and decide only about those', async () => {
    assert.deepEqual((await mcp.call<Json>('list_fluxer_signups')).waiting, []);
    const nyx = server.addSignup('nyx', { global_name: 'Nyx' });
    const ash = server.addSignup('ash');
    const listed = await mcp.call<Json>('list_fluxer_signups');
    assert.deepEqual(
      listed.waiting.map((s: Json) => [s.userId, s.tag, s.displayName, s.emailDomain]),
      [
        [nyx.id, 'nyx#0001', 'Nyx', '@mail.example'],
        [ash.id, 'ash#0001', null, '@mail.example'],
      ],
    );
    const shown = JSON.stringify(listed);
    assert.ok(!shown.includes('nyx@') && !shown.includes('203.0.113.7'), shown);

    // Fluxer would decide about any account, also one that signed up long ago: only the ones that wait are let through.
    assert.match(await mcp.refuse('review_fluxer_signup', { user_id: mia.id, decision: 'approve' }), /No sign-up of that account waits for a decision/);
    assert.match(await mcp.refuse('review_fluxer_signup', { user_id: ash.id, decision: 'reject' }), /confirm: true/);
    assert.deepEqual(server.admin.decisions, []);

    assert.deepEqual(await mcp.call('review_fluxer_signup', { user_id: nyx.id, decision: 'approve' }), { userId: nyx.id, decision: 'approved', stillWaiting: 1 });
    assert.deepEqual(await mcp.call('review_fluxer_signup', { user_id: ash.id, decision: 'reject', confirm: true }), { userId: ash.id, decision: 'rejected', stillWaiting: 0 });
    assert.deepEqual(server.admin.decisions, [
      { userId: nyx.id, status: 'approved' },
      { userId: ash.id, status: 'rejected' },
    ]);
    assert.match(await mcp.refuse('review_fluxer_signup', { user_id: nyx.id, decision: 'approve' }), /No sign-up of that account waits/);
  });

  it('look people up without anything private', async () => {
    const from = adminCalls('GET').length;
    const byName = await mcp.call<Json>('find_fluxer_user', { query: 'Mia' });
    assert.equal(byName.total, 1);
    const { lastActiveAt, ...rest } = byName.users[0];
    assert.match(lastActiveAt, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual(rest, { id: mia.id, tag: 'mia#0001', displayName: 'Mia', bot: false, accountTier: 'verified', emailVerified: true, tempBannedUntil: null, pendingDeletionAt: null, traits: [] });
    const shown = JSON.stringify(byName);
    for (const kept of ['@mail.example', '2000-02-29', '203.0.113.9', 'Berlin']) assert.ok(!shown.includes(kept), kept);

    // A tag or an ID is looked up exactly.
    assert.equal((await mcp.call<Json>('find_fluxer_user', { query: 'mia#0001' })).users[0].id, mia.id);
    assert.equal((await mcp.call<Json>('find_fluxer_user', { query: server.bot.id })).users[0].bot, true);
    assert.deepEqual(
      adminCalls('GET')
        .slice(from)
        .filter((r) => r.path === '/admin/users')
        .map((r) => r.query),
      [
        { q: 'Mia', limit: '10' },
        { resolve: 'mia#0001', limit: '10' },
        { resolve: server.bot.id, limit: '10' },
      ],
    );
    assert.deepEqual(await mcp.call('find_fluxer_user', { query: '123456789012345678' }), { total: 0, users: [] });
    assert.match(await mcp.refuse('find_fluxer_user', { query: 'mia@mail.example' }), /does not search by e-mail address/);
  });

  it('read reports without what Fluxer keeps about the reporter, and resolve them', async () => {
    const older = server.addReport(mia, general, { reported_at: new Date(Date.now() - 3_600_000).toISOString(), category: 'harassment' });
    const newer = server.addReport(mia, general);
    const pending = await mcp.call<Json>('list_fluxer_reports');
    assert.equal(pending.total, 2);
    assert.deepEqual(
      pending.reports.map((r: Json) => [r.id, r.category]),
      [
        [newer.report_id, 'spam'],
        [older.report_id, 'harassment'],
      ],
    );
    const [first] = pending.reports;
    assert.deepEqual([first.status, first.type], ['pending', 'message']);
    assert.deepEqual(first.reported, { user: { id: mia.id, tag: 'mia#0001' }, community: { id: server.guildId, name: server.guild.name }, channel: { id: general.id, name: 'general' }, messageId: newer.reported_message_id });
    assert.equal(first.reporter, 'kira#0001');
    assert.equal(first.details, 'Posts the same link in every channel');
    const shown = JSON.stringify(pending);
    for (const kept of ['kira@mail.example', 'Kira Example', 'country']) assert.ok(!shown.includes(kept), kept);

    // Fluxer's rules are checked before anything is sent.
    assert.match(await mcp.refuse('resolve_fluxer_report', { report_id: newer.report_id, resolution: 'actioned' }), /needs the outcome/);
    assert.match(await mcp.refuse('resolve_fluxer_report', { report_id: newer.report_id, resolution: 'actioned', outcome: 'no_violation' }), /needs the outcome/);
    assert.match(await mcp.refuse('resolve_fluxer_report', { report_id: newer.report_id, resolution: 'duplicate' }), /needs duplicate_of/);
    assert.match(await mcp.refuse('resolve_fluxer_report', { report_id: newer.report_id, resolution: 'no_violation', duplicate_of: older.report_id }), /only goes with the resolution duplicate/);
    const resolving = () => adminCalls('PATCH').filter((r) => r.path.startsWith('/admin/reports/'));
    assert.equal(resolving().length, 0);

    const done = await mcp.call<Json>('resolve_fluxer_report', { report_id: newer.report_id, resolution: 'actioned', outcome: 'removed', public_comment: 'The posts are gone.' });
    assert.equal(done.reportId, newer.report_id);
    assert.equal(done.status, 'resolved');
    assert.equal(done.publicComment, 'The posts are gone.');
    await mcp.call('resolve_fluxer_report', { report_id: older.report_id, resolution: 'duplicate', duplicate_of: newer.report_id, notify_reporter: false });
    assert.deepEqual(resolving().at(-1)!.body, { status: 'resolved', resolution: 'duplicate', notify_reporter: false, duplicate_of: newer.report_id });

    assert.deepEqual((await mcp.call<Json>('list_fluxer_reports')).reports, []);
    const resolved = await mcp.call<Json>('list_fluxer_reports', { status: 'resolved' });
    assert.deepEqual(
      resolved.reports.map((r: Json) => [r.id, r.status, r.outcome, r.publicComment]),
      [
        [newer.report_id, 'resolved', 'removed', 'The posts are gone.'],
        [older.report_id, 'resolved', null, null],
      ],
    );
    assert.match(await mcp.refuse('resolve_fluxer_report', { report_id: '123456789012345678', resolution: 'no_violation' }), /^Fluxer refused this \(HTTP 404, UNKNOWN_REPORT\)/);
  });

  it('name the permission a key lacks, and say so when Fluxer refuses the key or holds back', async () => {
    const viewer = await connectMcp(ordis, { FLUXER_ADMIN_KEY: server.addAdminKey('instance:config:view') });
    try {
      assert.equal((await viewer.call<Json>('get_fluxer_instance', { sections: ['registration'] })).settings.registration.mode, 'approval');
      assert.match(
        await viewer.refuse('update_fluxer_instance', { changes: { registration: { mode: 'open' } }, confirm: true }),
        /lacks the permission instance:config:update \(to change the instance settings\): tick it for the key under Admin API Keys/,
      );
      assert.match(await viewer.refuse('list_fluxer_signups'), /lacks the permission registration:review/);
      assert.match(await viewer.refuse('get_fluxer_limits'), /lacks the permission instance:limit_config:view \(to read the limits \(the largest upload and the like\)\)/);
      assert.equal(server.admin.config.registration.mode, 'approval');
    } finally {
      await viewer.close();
    }
    const wrong = await connectMcp(ordis, { FLUXER_ADMIN_KEY: 'fa_not-a-key' });
    try {
      assert.match(await wrong.refuse('get_fluxer_instance'), /Fluxer refused the admin key \(FLUXER_ADMIN_KEY\)/);
    } finally {
      await wrong.close();
    }
    server.troubles.push({ method: 'GET', path: /^\/admin\/reports$/, status: 429, code: 'RATE_LIMITED', times: 1, headers: { 'Retry-After': '7' } });
    assert.match(await mcp.refuse('list_fluxer_reports'), /holding back admin requests for now: try again in 7 s/);
    // A refusal that is not about the key's permissions is not passed off as one.
    server.troubles.push({ method: 'GET', path: /^\/admin\/reports$/, status: 403, code: 'ACCESS_DENIED', times: 1 });
    const denied = await mcp.refuse('list_fluxer_reports');
    assert.match(denied, /^Fluxer refused this \(HTTP 403, ACCESS_DENIED\)/);
    assert.doesNotMatch(denied, /lacks the permission/);
  });
});
