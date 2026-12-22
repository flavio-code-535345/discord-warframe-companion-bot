import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { AppContext } from '../../src/context.js';
import { Store } from '../../src/db.js';
import { badgePicture, clanBadges, levelBadge, levelBadgesJob } from '../../src/fluxer/badges.js';
import { declaredSize } from '../../src/imaging/size.js';
import { jobs, registerJobs } from '../../src/jobs.js';
import { xpForLevel } from '../../src/leveling/xp.js';
import type { RivenCrawler } from '../../src/rivens/crawler.js';
import { configureWorldState } from '../../src/warframe/worldstate.js';
import { type McpTools, type Ordis, answerTo, connectMcp, refused, startOrdis, textOf } from './ordis.js';
import { type Channel, FluxerServer, type Json, type User, until } from './server.js';

const CLAN = 'The Rats Den 69';
const SET = clanBadges(CLAN);

describe("the clan's badges", () => {
  it('have a picture each, square and as Fluxer takes it', () => {
    assert.deepEqual(readdirSync(new URL('../../assets/badges/', import.meta.url)).sort(), SET.map((b) => `${b.key}.webp`).sort());
    for (const b of SET) {
      const picture = readFileSync(badgePicture(b));
      assert.equal(picture.toString('latin1', 8, 12), 'WEBP', b.key);
      assert.deepEqual(declaredSize(picture), { width: 256, height: 256 }, b.key);
      assert.ok(picture.length < 100 * 1024, `${b.key} fits an instance that allows pictures of 100 KiB`);
    }
  });

  it('have a name and a description Fluxer takes, and one for each level role', () => {
    assert.deepEqual(SET.flatMap((b) => b.level ?? []), [1, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]);
    assert.equal(new Set(SET.map((b) => b.name)).size, SET.length);
    assert.deepEqual(SET.find((b) => b.level === 35), { key: 'level-35-oracle', title: 'Oracle', name: 'Level 35 · Oracle', description: `Reached level 35 in ${CLAN}.`, level: 35 });
    for (const b of [...SET, ...clanBadges('x'.repeat(400))]) assert.ok(b.name.length <= 64 && b.description.length >= 1 && b.description.length <= 256, b.name);
  });

  it('are nothing Discord is asked about', async () => {
    const store = new Store(':memory:');
    store.setMeta('fluxer_badges', JSON.stringify({ 'level-01-initiate': '1' }));
    const ctx = { store, config: { FLUXER_ADMIN_KEY: 'fa_key', CLAN_NAME: CLAN } } as unknown as AppContext;
    assert.equal(await levelBadge(ctx, '2', 10), null);
    assert.deepEqual(refused, []);
  });
});

describe('badges on Fluxer', () => {
  let server: FluxerServer;
  let ordis: Ordis;
  let mcp: McpTools;
  let general: Channel;
  let mia: User;
  let tom: User;

  before(async () => {
    configureWorldState({ enabled: false });
    server = await FluxerServer.start();
    general = server.addChannel('general');
    for (const level of [1, 5, 10]) server.addRole(`Level ${level}+`);
    for (const r of server.members.get(server.bot.id)!.roles) server.roles.get(r)!.position = 50;
    mia = server.addMember('mia', { user: { global_name: 'Mia' } });
    tom = server.addMember('tom', { user: { global_name: 'Tom' } });
    ordis = await startOrdis(server, { env: { FLUXER_ADMIN_KEY: server.addAdminKey('badge:list', 'badge:create', 'badge:update', 'user:lookup', 'user:update:badges') } });
    mcp = await connectMcp(ordis);
    registerJobs(ordis.ctx, { rivenCrawler: { intervalMs: 60_000, tick: async () => {} } as unknown as RivenCrawler, wikiCrawler: null, fluxer: ordis.fluxer });
  });
  after(async () => {
    await mcp?.close();
    await ordis?.stop();
    await server?.close();
  });

  /** What somebody wears, by name, in the order of the list. */
  const worn = (who: User): string[] => (server.admin.worn.get(who.id) ?? []).map((id) => server.admin.badges.find((b) => b.id === id)?.name ?? 'a deleted badge');
  const idOf = (name: string): string => server.admin.badges.find((b) => b.name === name)!.id;
  const asked = (method?: string) => server.requests.filter((r) => r.path.startsWith('/admin/') && (!method || r.method === method));
  /** What `act` changes on the instance. */
  const changesOf = async (act: () => Promise<unknown>): Promise<string[]> => {
    const from = server.requests.length;
    await act();
    return server.requests.slice(from).filter((r) => r.path.startsWith('/admin/') && r.method !== 'GET').map((r) => `${r.method} ${r.path}`);
  };
  const setLevel = (who: User, level: number) => ordis.ctx.store.setXp(server.guildId, who.id, xpForLevel(level));
  /** Somebody writes the message that lifts them to this level; gives what Ordis announces. */
  const reach = async (who: User, level: number): Promise<string> => {
    ordis.ctx.store.setXp(server.guildId, who.id, xpForLevel(level) - 1);
    ordis.ctx.store.db.prepare('UPDATE member_xp SET last_xp_at = 0').run();
    return textOf(await answerTo(server, general, () => server.say(who, general, 'good morning, Tenno'), `level ${level}`));
  };
  const set_up = (args: Json = {}) => mcp.call<Json>('set_up_fluxer_badges', { confirm: true, ...args });
  const job = () => levelBadgesJob(ordis.ctx);

  it('give nobody anything, and ask for nothing, until they are set up', async () => {
    assert.match(await reach(mia, 1), /reached \*\*level 1\*\*! New role: \*\*Level 1\+\*\*\.$/);
    await job();
    assert.deepEqual(asked(), []);
  });

  it('are made once, and every member gets the one of their level', async () => {
    // What is there already: a badge of the staff's own, which mia wears, and one of the set that somebody made by hand.
    server.admin.worn.set(mia.id, [server.addBadge('Soap').id]);
    server.addBadge('Founder', { description: 'By hand' });
    setLevel(tom, 12);

    const from = server.requests.length;
    const done = await set_up();
    const rest = SET.filter((b) => b.name !== 'Founder');
    assert.deepEqual([done.created, done.alreadyThere], [rest.map((b) => b.name), ['Founder']]);
    assert.deepEqual(done.levelBadges, [{ userId: mia.id, name: 'Mia', given: 'Initiate' }, { userId: tom.id, name: 'Tom', given: 'Hunter' }]);
    assert.deepEqual(server.admin.badges.map((b) => [b.name, b.description]), [['Soap', null], ['Founder', 'By hand'], ...rest.map((b) => [b.name, b.description])]);
    const made = server.requests.slice(from).filter((r) => r.method === 'POST' && r.path === '/admin/badges');
    made.forEach((r, i) => assert.ok(Buffer.from(String((r.body as Json).image).split(',')[1]!, 'base64').equals(readFileSync(badgePicture(rest[i]!))), rest[i]!.key));
    assert.deepEqual([worn(mia), worn(tom), worn(server.owner), worn(server.bot)], [['Soap', 'Level 1 · Initiate'], ['Level 10 · Hunter'], [], []]);

    assert.deepEqual(await changesOf(set_up), [], 'a second time there is nothing left to do');
    assert.deepEqual(await changesOf(job), []);
  });

  it('change at a level-up, which says so, and only when the level has a badge of its own', async () => {
    assert.match(await reach(mia, 5), /reached \*\*level 5\*\*! New role: \*\*Level 5\+\*\*\. New badge: \*\*Scout\*\*\.$/);
    assert.deepEqual(worn(mia), ['Soap', 'Level 5 · Scout']);
    const n = asked().length;
    assert.match(await reach(mia, 6), /reached \*\*level 6\*\*!$/);
    assert.equal(asked().length, n, 'level 6 has the badge of level 5');
  });

  it('never cost anyone the role or the announcement when the instance fails, and come later', async () => {
    server.troubles.push({ method: 'GET', path: /^\/admin\/users$/, status: 500, code: 'INTERNAL_SERVER_ERROR', times: 1 });
    assert.match(await reach(mia, 10), /reached \*\*level 10\*\*! New role: \*\*Level 10\+\*\*\.$/);
    assert.deepEqual(worn(mia), ['Soap', 'Level 5 · Scout']);
    await job();
    assert.deepEqual(worn(mia), ['Soap', 'Level 10 · Hunter']);
  });

  it('follow what staff do to a level', async () => {
    const staff = async (line: string) => textOf(await answerTo(server, server.owner, () => server.say(server.owner, general, line), line));
    await staff(`/xp setlevel <@${mia.id}> 5`);
    assert.deepEqual(worn(mia), ['Soap', 'Level 5 · Scout']);
    await staff(`/xp reset <@${mia.id}>`);
    assert.deepEqual(worn(mia), ['Soap'], 'back at level 0');
    const [mias] = (await mcp.call<Json>('set_member_level', { user_ids: [mia.id], level: 1 })).results;
    assert.deepEqual([mias.roleAdded, mias.badgeAdded, worn(mia)], ['Level 1+', 'Initiate', ['Soap', 'Level 1 · Initiate']]);
    setLevel(tom, 7);
    assert.match(await staff('/xp sync'), /1 members got a new role\. Level badges changed: 1\./);
    assert.deepEqual(worn(tom), ['Level 5 · Scout']);
    server.troubles.push({ method: 'GET', path: /^\/admin\/users$/, status: 500, code: 'INTERNAL_SERVER_ERROR', times: 1 });
    assert.match(await staff('/xp sync'), /0 members got a new role\. The level badges could not be checked: Fluxer refused this \(HTTP 500/);
  });

  it('go on without a badge that was deleted on the instance', async () => {
    server.deleteBadge('Level 5 · Scout');
    assert.deepEqual(worn(tom), ['a deleted badge']);
    server.admin.worn.set(tom.id, [idOf('Soap'), ...server.admin.worn.get(tom.id)!]);
    await job();
    assert.deepEqual(worn(tom), ['Soap', 'Level 1 · Initiate'], 'the highest one that is left');

    server.troubles.push({ method: 'GET', path: /^\/admin\/users$/, status: 500, code: 'INTERNAL_SERVER_ERROR', times: 1 });
    const again = await set_up();
    assert.deepEqual(again.created, ['Level 5 · Scout']);
    assert.match(again.levelBadges, /^Not finished, Ordis tries again within the hour: Fluxer refused this \(HTTP 500/);
    await job();
    assert.deepEqual([worn(mia), worn(tom)], [['Soap', 'Level 1 · Initiate'], ['Soap', 'Level 5 · Scout']]);
  });

  it('reach everyone else when one member cannot get theirs', async () => {
    // Both should get the badge of level 10. Mia wears as many as anybody may, so hers is refused.
    server.admin.worn.set(mia.id, [idOf('Soap')]);
    server.admin.worn.delete(tom.id);
    server.admin.maxWorn = 1;
    for (const who of [mia, tom]) setLevel(who, 10);
    await assert.rejects(job(), /MAX_BADGES/);
    assert.deepEqual([worn(mia), worn(tom)], [['Soap'], ['Level 10 · Hunter']]);
    server.admin.maxWorn = 100;
    await job();
    assert.deepEqual(worn(mia), ['Soap', 'Level 10 · Hunter']);
  });

  it('are looked after in a community of any size, bots and people who left aside', async () => {
    const crowd = Array.from({ length: 120 }, (_, i) => server.addMember(`member${i}`));
    await until(() => ordis.client.guilds.cache.get(server.guildId)!.members.cache.size === server.members.size, 'the new members');
    const last = crowd.at(-1)!;
    setLevel(last, 1);
    setLevel(server.bot, 10);
    server.leave(tom);
    setLevel(tom, 1);
    assert.deepEqual(await changesOf(job), [`PATCH /admin/users/${last.id}/badges`]);
    assert.deepEqual([worn(last), worn(server.bot), worn(tom)], [['Level 1 · Initiate'], [], ['Level 10 · Hunter']]);
  });

  it('get their looks again when asked, and keep a link somebody added', async () => {
    const oracle = server.admin.badges.find((b) => b.name === 'Level 35 · Oracle')!;
    const [picture, id] = [oracle.asset_url, oracle.id];
    Object.assign(oracle, { name: 'Oracle?', description: null, href: 'https://ratsden.example/oracle' });
    const done = await set_up({ update: true });
    assert.deepEqual([done.created, done.updated.length], [[], SET.length]);
    const now = server.admin.badges.find((b) => b.id === id)!;
    assert.deepEqual([now.name, now.description, now.href], ['Level 35 · Oracle', `Reached level 35 in ${CLAN}.`, 'https://ratsden.example/oracle']);
    assert.notEqual(now.asset_url, picture);
    assert.equal(server.admin.badges.filter((b) => b.name === 'Founder').length, 1);
  });

  it('are given and taken by hand, but not the ones for levels', async () => {
    const give = (args: Json) => mcp.call<Json>('give_fluxer_badge', { user_id: mia.id, ...args });
    assert.deepEqual(await give({ badge: 'founder' }), { userId: mia.id, name: 'Mia', badge: 'Founder', result: 'given' });
    assert.equal((await give({ badge: idOf('Founder') })).result, 'already had it');
    assert.deepEqual(worn(mia), ['Soap', 'Level 10 · Hunter', 'Founder']);
    await job();
    assert.deepEqual(worn(mia), ['Soap', 'Level 10 · Hunter', 'Founder'], 'the job leaves it alone');

    const shown = await mcp.call<Json>('get_fluxer_badges');
    const about = (name: string) => shown.badges.find((b: Json) => b.name === name);
    assert.deepEqual([about('Founder').given, about('Founder').wornBy, about('Soap').given], ['by hand', ['Mia'], 'by hand']);
    assert.deepEqual([about('Level 10 · Hunter').given, about('Level 10 · Hunter').wornBy], ['by level, from 10', ['Mia']]);
    assert.deepEqual([shown.badges.length, shown.missing], [SET.length + 1, []]);
    assert.ok(!JSON.stringify(shown).includes('@mail.example'));

    assert.equal((await give({ badge: 'Founder', take: true })).result, 'taken away');
    assert.equal((await give({ badge: 'Founder', take: true })).result, 'did not have it');
    assert.deepEqual(worn(mia), ['Soap', 'Level 10 · Hunter']);
    assert.match(await mcp.refuse('give_fluxer_badge', { user_id: mia.id, badge: 'Level 60 · Eternal' }), /is given by level: change the member's level instead/);
    assert.match(await mcp.refuse('give_fluxer_badge', { user_id: mia.id, badge: 'Sheriff' }), /^No badge is called Sheriff\. There are: Soap, Founder, Level 1 · Initiate, /);
    assert.match(await mcp.refuse('give_fluxer_badge', { user_id: '123456789012345678', badge: 'Founder' }), /No account on the instance has this ID/);
  });

  it('stay as they are while leveling is off', async () => {
    ordis.ctx.store.updateSettings(server.guildId, { levelingOff: 1 });
    setLevel(mia, 1);
    const round = async () => {
      await jobs.runNow('fluxer-level-badges');
      const { lastFailed, lastError } = jobs.stats().find((j) => j.name === 'fluxer-level-badges')!;
      assert.equal(lastFailed, false, lastError ?? '');
    };
    assert.deepEqual(await changesOf(round), []);
    assert.equal((await set_up()).levelBadges, 'Leveling is off, so nobody was given one.');
    assert.deepEqual(worn(mia), ['Soap', 'Level 10 · Hunter']);
    ordis.ctx.store.updateSettings(server.guildId, { levelingOff: null });
    await round();
    assert.deepEqual(worn(mia), ['Soap', 'Level 1 · Initiate']);
  });

  it('say which permission the key lacks, once and not for every member', async () => {
    for (const who of [mia, server.owner]) setLevel(who, 5);
    const ctx = { ...ordis.ctx, config: { ...ordis.ctx.config, FLUXER_ADMIN_KEY: server.addAdminKey('badge:list', 'user:lookup') } };
    const changes = await changesOf(() => assert.rejects(levelBadgesJob(ctx), /lacks the permission user:update:badges \(to give people badges/));
    assert.equal(changes.length, 1);
  });

  it('are left alone, without a question to the instance, once the key is gone', async () => {
    const { config } = ordis.ctx;
    const key = config.FLUXER_ADMIN_KEY;
    const n = asked().length;
    config.FLUXER_ADMIN_KEY = undefined;
    try {
      await job();
      assert.match(await reach(mia, 10), /reached \*\*level 10\*\*! New role: \*\*Level 10\+\*\*\.$/);
      const sync = textOf(await answerTo(server, server.owner, () => server.say(server.owner, general, '/xp sync'), 'the answer to /xp sync'));
      assert.match(sync, /members got a new role\.$/);
    } finally {
      config.FLUXER_ADMIN_KEY = key;
    }
    assert.equal(asked().length, n);
  });
});
