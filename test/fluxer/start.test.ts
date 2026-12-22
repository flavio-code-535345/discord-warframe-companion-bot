import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { Store } from '../../src/db.js';
import { discoverFluxer } from '../../src/fluxer/discovery.js';
import { INVITE_PERMISSIONS } from '../../src/fluxer/invite.js';
import { jobs, registerJobs } from '../../src/jobs.js';
import { claimData } from '../../src/platform.js';
import type { RivenCrawler } from '../../src/rivens/crawler.js';
import { ocr } from '../../src/ssroles/ocr.js';
import { exampleCard } from '../example-card.js';
import { type Ordis, answerTo, settled, startOrdis, textOf, written } from './ordis.js';
import { FluxerServer, sleep, until } from './server.js';

/** Coming up, staying connected and coming back. */
describe('connecting to Fluxer', () => {
  let server: FluxerServer;
  let ordis: Ordis | undefined;
  afterEach(async () => {
    mock.restoreAll();
    await ordis?.stop();
    ordis = undefined;
    await server.close();
  });

  it('wears his name and the clan logo in the server, and sets them once', async () => {
    server = await FluxerServer.start();
    ordis = await startOrdis(server);
    const me = () => server.members.get(server.bot.id)!;
    assert.equal(me().nick, 'Cephalon Ordis');
    assert.ok(me().avatar);
    // Once when he logs in, once as an update.
    const presence = { status: 'online', afk: false, custom_status: { text: 'Type /help' } };
    assert.deepEqual(server.presences, [presence, presence]);
    await ordis.stop();
    const n = server.requests.length;
    ordis = await startOrdis(server, { after: ordis });
    await ordis.fluxer.idle();
    assert.deepEqual(server.requests.slice(n).filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`), []);
    assert.deepEqual(server.refusals, []);
  });

  it('says how to invite him, and settles in as soon as somebody does', async () => {
    server = await FluxerServer.start({ invited: false });
    const said = mock.method(console, 'error', () => {});
    ordis = await startOrdis(server, { outside: true });
    await until(() => said.mock.callCount(), 'the invitation');
    const link = new URL(/https?:\S+/.exec(String(said.mock.calls[0]!.arguments[0]))![0]);
    assert.equal(`${link.origin}${link.pathname}`, `${server.url}/api/v1/oauth2/authorize`);
    assert.deepEqual(Object.fromEntries(link.searchParams), { client_id: server.bot.id, scope: 'bot', permissions: INVITE_PERMISSIONS.reduce((all, p) => all | p, 0n).toString(), guild_id: server.guildId });
    mock.restoreAll();

    // Until somebody invites him, the jobs that work on the server wait instead of failing every round.
    registerJobs(ordis.ctx, { rivenCrawler: { intervalMs: 60_000, tick: async () => {} } as unknown as RivenCrawler, wikiCrawler: null, fluxer: ordis.fluxer });
    const run = async (...names: string[]) => {
      for (const name of names) await jobs.runNow(name);
    };
    const asked = server.requests.length;
    await run(...jobs.stats().map((j) => j.name).filter((name) => !['db-copy', 'vault-watch'].includes(name)));
    assert.deepEqual(jobs.stats().filter((j) => j.failures).map((j) => `${j.name}: ${j.lastError}`), []);
    assert.deepEqual(server.requests.slice(asked).filter((r) => r.path.startsWith(`/guilds/${server.guildId}`)).map((r) => `${r.method} ${r.path}`), []);

    const general = server.addChannel('general');
    server.invite();
    await settled(server, ordis.client);
    assert.equal(server.members.get(server.bot.id)!.nick, 'Cephalon Ordis');
    // Then they work, without a restart.
    await run('backups', 'squad-voice');
    assert.equal(ordis.ctx.store.listBackups(server.guildId).length, 1);
    assert.deepEqual(jobs.stats().filter((j) => j.failures).map((j) => `${j.name}: ${j.lastError}`), []);
    const answer = await answerTo(server, server.owner, () => server.say(server.owner, general, '/help'));
    assert.match(textOf(answer), /Cephalon Ordis/);
  });

  it('answers what was said while the connection was down', async () => {
    server = await FluxerServer.start();
    const general = server.addChannel('general');
    ordis = await startOrdis(server);
    const { client } = ordis;
    const resumed = new Promise((resolve) => client.once('shardResume', resolve));
    server.drop();
    const answer = await answerTo(server, general, () => server.say(server.owner, general, '/rank'));
    assert.equal(answer.message_reference?.message_id, server.of(general)[0]!.id);
    await resumed;
  });

  it('starts a new session when the old one is gone, and learns what changed meanwhile', async () => {
    server = await FluxerServer.start();
    const general = server.addChannel('general');
    const tom = server.addMember('tom');
    ordis = await startOrdis(server);
    const { client } = ordis;
    const guild = client.guilds.cache.get(server.guildId)!;
    assert.ok(guild.members.cache.has(tom.id));
    server.drop(true);
    // None of this reaches him: the session it would have been sent to is over.
    server.leave(tom);
    const mia = server.addMember('mia');
    const extra = server.addChannel('new-room');
    // Between two logins discord.js lets five seconds pass.
    await until(() => guild.members.cache.has(mia.id) && !guild.members.cache.has(tom.id), 'the new member list', 15_000);
    assert.equal(client.guilds.cache.get(server.guildId), guild);
    assert.ok(client.channels.cache.has(extra.id));
    await answerTo(server, general, () => server.say(mia, general, '/rank'));
    assert.deepEqual(server.refusals, []);
  });

  it('refuses a wrong token at once', async () => {
    server = await FluxerServer.start();
    await assert.rejects(startOrdis(server, { env: { FLUXER_TOKEN: `${server.bot.id}.wrong` } }), /401|Unauthorized|token/i);
  });

  it('comes up with the addresses it knows while the page that lists them is down', async () => {
    server = await FluxerServer.start();
    const store = new Store(':memory:');
    const warned = mock.method(console, 'warn', () => {});
    const there = await discoverFluxer(server.url, store);
    const down = (async () => new Response('down', { status: 503 })) as typeof fetch;
    assert.deepEqual(await discoverFluxer(server.url, store, down), there);
    assert.match(String(warned.mock.calls[0]!.arguments[0]), /did not answer \(HTTP 503\)/);
    // Another instance has never been read: there is nothing to go on with.
    await assert.rejects(discoverFluxer('https://chat.example', store, down), /Could not read the Fluxer instance at https:\/\/chat\.example: HTTP 503/);
    const odd = (async () => new Response(JSON.stringify({ endpoints: { ...there, gateway: 'https://not-a-gateway' } }))) as typeof fetch;
    await assert.rejects(discoverFluxer('https://chat.example', store, odd), /no usable "gateway"/);
  });

  it('never mixes the data of a Discord server into a Fluxer one', async () => {
    server = await FluxerServer.start();
    const fresh = new Store(':memory:');
    assert.equal(claimData(fresh, 'fluxer'), null);
    assert.equal(claimData(fresh, 'fluxer'), null);
    assert.match(claimData(fresh, 'discord')!, /Fluxer/);
    // A database from before Ordis knew Fluxer belongs to Discord.
    const old = new Store(':memory:');
    old.setMeta('lifecycle_state', 'stopped');
    assert.match(claimData(old, 'fluxer')!, /Discord/);
    assert.equal(claimData(old, 'discord'), null);
  });

  it('learns the clan emblem from his example card, once, when the screenshot roles are on and he knows none', async () => {
    server = await FluxerServer.start();
    const reader = mock.method(ocr, 'recognize', async () => exampleCard);
    const shots = server.addChannel('screenshots');
    ordis = await startOrdis(server);
    const { store } = ordis.ctx;
    const known = () => store.getSsReference(server.guildId);
    await sleep(150);
    assert.deepEqual([known(), reader.mock.callCount()], [null, 0], 'nothing to compare while they are off');

    // As after a move from another server with a backup that has no emblem: the setting is there, the emblem isn't.
    await ordis.stop();
    ordis = await startOrdis(server, { after: ordis, prepare: () => store.updateSettings(server.guildId, { ssRolesChannelId: shots.id }) });
    assert.equal((await until(known, 'the emblem')).clanText, 'The Rats Den 69#043');
    await until(() => store.claimSs(server.guildId, 'points', '2692721', server.owner.id) === server.bot.id, 'the example card to be his');

    await ordis.stop();
    ordis = await startOrdis(server, { after: ordis });
    await sleep(150);
    assert.equal(reader.mock.callCount(), 1);
    assert.deepEqual(server.refusals, []);
  });

  it('tells the staff about a channel that was deleted while he was away', async () => {
    server = await FluxerServer.start();
    const log = server.addChannel('log');
    ordis = await startOrdis(server, { prepare: (store, config) => store.updateSettings(config.DISCORD_GUILD_ID, { modLogChannelId: log.id, newsChannelId: '1584629822196289547' }) });
    const report = await until(() => written(server, log)[0], 'the report');
    assert.match(textOf(report), /news/i);
    assert.equal(ordis.ctx.store.getSettings(server.guildId).newsChannelId, null);
  });
});
