import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { PNG } from 'pngjs';
import { postBirthdays } from '../../src/birthdays/service.js';
import { Store } from '../../src/db.js';
import { APP_EMOJIS } from '../../src/discord/app-emojis.js';
import { emojiFor, loadEmojis } from '../../src/discord/emoji.js';
import { watchVault } from '../../src/discord/vault-watch.js';
import { api } from '../../src/warframe/fetch.js';
import { INVITE_PERMISSIONS } from '../../src/fluxer/invite.js';
import { Notes } from '../../src/fluxer/notes.js';
import { FluxerState } from '../../src/fluxer/state.js';
import { jobs, registerJobs } from '../../src/jobs.js';
import type { RivenCrawler } from '../../src/rivens/crawler.js';
import { type WfinfoTable, buildRelicBook } from '../../src/warframe/relics.js';
import { configureWorldState } from '../../src/warframe/worldstate.js';
import { busyWorld, iso } from '../busy-world.js';
import { type Ordis, answerTo, outside, startOrdis, textOf, written } from './ordis.js';
import { type Channel, FluxerServer, type Message, type User, until } from './server.js';

const MIN = 60_000;
const ADMINISTRATOR = 8n;

describe('a note that deletes itself', () => {
  it('is deleted once, also when its time runs out during a round of the job', async () => {
    const state = new FluxerState(new Store(':memory:'));
    const asked: string[] = [];
    let answer = () => {};
    const call = (method: string, route: string) => (asked.push(`${method} ${route}`), new Promise<void>((resolve) => (answer = resolve)));
    const notes = new Notes(() => ({ call }) as never, state);
    const ref = { channelId: '1', messageId: '2' };
    state.addNote(ref, 0);
    const both = Promise.all([notes.remove(ref), notes.sweep()]);
    answer();
    await both;
    assert.deepEqual(asked, ['DELETE /channels/1/messages/2']);
    assert.deepEqual(state.dueNotes(Date.now()), []);
  });
});

/** Everything Ordis does on his own, by the clock, in a Fluxer server where he is no administrator. */
describe('background jobs on Fluxer', () => {
  let server: FluxerServer;
  let ordis: Ordis;
  let mia: User;
  let tom: User;
  const room = {} as Record<'staff' | 'log' | 'events' | 'news' | 'promo' | 'birthdays' | 'general', Channel>;

  // --- the outside world ---
  const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
  const world = { news: [] as { id: string; message: string; link: string; date: string; imageLink?: string }[], price: 90, rivens: [{ id: 'r1', price: 300 }] };
  const market = (address: string): Response => {
    const u = new URL(address);
    if (u.pathname === '/v2/items') return json({ data: [{ id: '1', slug: 'wisp_prime_set', i18n: { en: { name: 'Wisp Prime Set' } } }] });
    if (u.pathname.startsWith('/v2/orders/item/')) return json({ data: { sell: [{ id: 'o1', type: 'sell', platinum: world.price, quantity: 1, visible: true, user: { ingameName: 'Seller', status: 'ingame', reputation: 5 } }], buy: [] } });
    if (u.pathname === '/v2/riven/weapons') return json({ data: [{ slug: 'rubico', i18n: { en: { name: 'Rubico' } } }] });
    if (u.pathname === '/v2/riven/attributes') return json({ data: ['Critical Chance', 'Multishot'].map((name) => ({ slug: name.toLowerCase().replace(' ', '_'), unit: 'percent', i18n: { en: { name } } })) });
    const attributes = ['critical_chance', 'multishot'].map((s) => ({ url_name: s, value: 90, positive: true }));
    if (u.pathname === '/v1/auctions/search') return json({ payload: { auctions: world.rivens.map((r) => ({ id: r.id, buyout_price: r.price, owner: { status: 'ingame' }, item: { type: 'riven', polarity: 'madurai', re_rolls: 2, attributes } })) } });
    return new Response('?', { status: 404 });
  };
  const PROMO = '==Active Codes==\nList of active global codes.\n\n{| class="wikitable sortable"\n|-\n! Code !! Type !! Context !! Dates Active !! Reward(s) !! References\n|-\n| SPECIALEFFECT || Glyph || || || Special Effect Glyph ||\n|}\n\n==Inactive Codes==\nNone.';
  const wiki = (address: string): Response => {
    const u = new URL(address);
    if (u.searchParams.get('prop') === 'revisions') return json({ query: { pages: [{ title: 'Promo Code', revisions: [{ slots: { main: { content: PROMO } } }] }] } });
    if (u.searchParams.get('prop') === 'imageinfo') return json({ query: { pages: u.searchParams.get('titles')!.split('|').map((title) => ({ title, imageinfo: [{ url: 'https://wiki.warframe.com/images/icon.png' }] })) } });
    return json({ query: { pages: [] } });
  };
  const icon = new Uint8Array(PNG.sync.write(new PNG({ width: 16, height: 16 })));

  before(async () => {
    outside.set('https://api.warframestat.us', () => json({ ...busyWorld(Date.now()), news: world.news }));
    outside.set('https://api.warframe.market', market);
    outside.set('https://wiki.warframe.com/images/', () => new Response(icon, { headers: { 'content-type': 'image/png' } }));
    outside.set('https://wiki.warframe.com', wiki);
    outside.set('https://api.steampowered.com', () => json({ appnews: { newsitems: [] } }));

    server = await FluxerServer.start({ permissions: INVITE_PERMISSIONS.reduce((all, p) => all | p, 0n) & ~ADMINISTRATOR });
    for (const name of ['staff', 'log', 'events', 'news', 'promo', 'birthdays', 'general'] as const) room[name] = server.addChannel(name);
    mia = server.addMember('mia');
    tom = server.addMember('tom');
    for (const r of server.members.get(server.bot.id)!.roles) server.roles.get(r)!.position = 50;
    ordis = await startOrdis(server, {
      prepare: (store, config) =>
        store.updateSettings(config.DISCORD_GUILD_ID, { auditLogChannelId: room.log.id, announcementsChannelId: room.events.id, newsChannelId: room.news.id, promoChannelId: room.promo.id, birthdayChannelId: room.birthdays.id }),
    });
    configureWorldState({ enabled: true, intervalSeconds: 1, store: ordis.ctx.store });
    registerJobs(ordis.ctx, { rivenCrawler: { intervalMs: MIN, tick: async () => {} } as unknown as RivenCrawler, wikiCrawler: null, fluxer: ordis.fluxer });
  });
  after(async () => {
    outside.clear();
    loadEmojis([]);
    await ordis?.stop();
    await server?.close();
  });

  const run = async (name: string) => {
    await jobs.runNow(name);
    await ordis.fluxer.idle();
  };
  const last = (where: Channel | User): Message => written(server, where).at(-1)!;
  const pinged = (m: Message): string[] => m.mentions.map((u: User) => u.username);
  const set = (table: string, column: string, value: number) => ordis.ctx.store.db.prepare(`UPDATE ${table} SET ${column} = ?`).run(value);

  it('reminds of an event, ends it and posts the next round', async () => {
    const said = await answerTo(server, room.staff, () => server.say(server.owner, room.staff, '/event create Eidolon hunt 12m ends:1h repeat:daily'));
    assert.match(textOf(said), /Event #1 posted in/);
    const post = last(room.events);
    assert.equal(post.pinned, true);
    server.tap(mia, post, '✅');
    await until(() => ordis.ctx.store.getRsvps(1).going.length, 'the answer of mia');

    await run('events');
    const reminder = last(room.events);
    assert.match(textOf(reminder), /⏰ \*\*Eidolon hunt\*\* starts/);
    assert.equal(reminder.message_reference?.message_id, post.id);
    assert.deepEqual(pinged(reminder), ['mia']);

    set('events', 'starts_at', Date.now() - 2 * 60 * MIN);
    set('events', 'ends_at', Date.now() - 60 * MIN);
    await run('events');
    assert.match(textOf(post), /🏁 ENDED: Eidolon hunt/);
    assert.deepEqual([server.under(post), post.pinned], [[], false]);
    const next = last(room.events);
    assert.match(textOf(next), /📅 Eidolon hunt/);
    assert.deepEqual([server.under(next), next.pinned], [['✅', '🤔', '❌'], true]);
  });

  it('draws the winner of a giveaway', async () => {
    await answerTo(server, room.staff, () => server.say(server.owner, room.staff, '/giveaway start prize:"Forma bundle" duration:1h'));
    const post = await until(() => written(server, room.staff).find((m) => server.under(m).includes('🎉')), 'the giveaway');
    server.tap(tom, post, '🎉');
    await until(() => ordis.ctx.store.giveawayEntries(1).length, 'the entry of tom');
    set('giveaways', 'ends_at', Date.now() - 1000);
    await run('giveaways');
    assert.match(textOf(post), /Giveaway ended: Forma bundle/);
    assert.deepEqual(server.under(post), []);
    const news = last(room.staff);
    assert.match(textOf(news), /Congratulations <@\d+>! You won \*\*Forma bundle\*\*/);
    assert.deepEqual(pinged(news).sort(), ['kira', 'tom']);
  });

  it('wishes a happy birthday', async () => {
    await answerTo(server, room.general, () => server.say(mia, room.general, '/birthday set may 4'));
    await postBirthdays(ordis.ctx, Date.UTC(2026, 4, 4, 12));
    assert.match(textOf(last(room.birthdays)), /Happy birthday <@\d+>/);
    assert.deepEqual(pinged(last(room.birthdays)), ['mia']);
  });

  it('delivers a reminder in private, or in the channel to who takes no private messages', async () => {
    for (const who of [mia, tom]) await answerTo(server, room.general, () => server.say(who, room.general, '/remindme 2h feed the kubrow'));
    server.closedDms.add(tom.id);
    set('reminders', 'due_at', Date.now() - 1000);
    await run('reminders');
    assert.match(textOf(last(mia)), /⏰ Reminder\nfeed the kubrow/);
    assert.match(textOf(last(room.general)), /⏰ Reminder\nfeed the kubrow[^]*I could not DM you/);
    assert.deepEqual(pinged(last(room.general)), ['tom']);
    assert.equal(ordis.ctx.store.listReminders(server.guildId, tom.id).length, 0);
    server.closedDms.delete(tom.id);
  });

  it('posts the news and the promo codes', async () => {
    await run('news');
    assert.equal(last(room.news), undefined, 'what was there before is only noted');
    world.news = [{ id: 'n1', message: 'Hotfix 41.0.3', link: 'https://www.warframe.com/news/hotfix', date: iso(Date.now() - MIN), imageLink: 'https://www.warframe.com/hotfix.png' }];
    configureWorldState({ enabled: true, intervalSeconds: 1, platform: 'ps4', store: ordis.ctx.store });
    await run('news');
    configureWorldState({ enabled: true, intervalSeconds: 1, store: ordis.ctx.store });
    const [embed] = last(room.news).embeds;
    assert.deepEqual([embed!.title, embed!.author?.name, embed!.image?.url], ['Hotfix 41.0.3', '🛠️ Update', 'https://www.warframe.com/hotfix.png']);

    await run('promo-codes');
    assert.match(textOf(last(room.promo)), /\*\*\[SPECIALEFFECT\]\(https:\/\/warframe\.com\/promocode\?code=SPECIALEFFECT\)\*\*/);
  });

  it('tells a member what they wait for: a reward, a price, a riven', async () => {
    for (const line of ['/track notable', '/track price wisp prime set 50']) await answerTo(server, room.general, () => server.say(mia, room.general, line), line);
    const watch = await answerTo(server, mia, () => server.say(mia, room.general, '/riven watch rubico cc ms 200'), 'the riven watch');
    assert.match(textOf(watch), /Nobody is selling one like that right now/);
    await run('world-state');
    assert.match(textOf(last(mia)), /Forma|Orokin/);

    const n = written(server, mia).length;
    await run('price-alerts');
    await run('riven-watch');
    assert.equal(written(server, mia).length, n, 'nothing is cheap enough yet');
    world.price = 40;
    world.rivens.push({ id: 'r2', price: 150 });
    // Both markets are asked again at once instead of in some minutes.
    ordis.ctx.store.db.exec('DELETE FROM api_cache');
    api.reset();
    await run('price-alerts');
    assert.match(textOf(last(mia)), /Wisp Prime Set[^]*40/);
    await run('riven-watch');
    assert.match(textOf(last(mia)), /Rubico[^]*150/);
  });

  it('tells about a prime set that is vaulted', async () => {
    const book = (gone: boolean) => {
      const relics: NonNullable<WfinfoTable['relics']> = { Lith: {} };
      for (let i = 1; i <= 120; i++) relics.Lith![`F${i}`] = { vaulted: true, rare1: 'Braton Prime Blueprint' };
      relics.Lith!.S1 = { vaulted: gone, rare1: 'Saryn Prime Chassis' };
      const eqmt: NonNullable<WfinfoTable['eqmt']> = { 'Saryn Prime': { type: 'Warframes', vaulted: gone, parts: { 'Saryn Prime Chassis': { count: 1, ducats: 45, vaulted: gone } } } };
      return buildRelicBook({ relics, eqmt, ignored_items: {} }, [], 1000, false);
    };
    await watchVault(ordis.ctx, { book: book(false) });
    await watchVault(ordis.ctx, { book: book(true) });
    assert.equal(last(room.news).embeds[0]!.title, 'Saryn Prime is now vaulted');
  });

  it('puts his icons into the server, once and without a word in the log', async () => {
    const logged = written(server, room.log).length;
    await run('emojis');
    assert.deepEqual([...server.emojis.values()].map((e) => e.name).sort(), Object.keys(APP_EMOJIS).sort());
    assert.match(JSON.stringify(emojiFor('baro')), /wf_baro/);
    assert.equal(server.audit.filter((e) => e.reason === 'Warframe icons for the boards of Ordis').length, Object.keys(APP_EMOJIS).length, "the server's own log has them");
    assert.equal(written(server, room.log).length, logged);
    const n = server.requests.length;
    await run('emojis');
    assert.ok(server.requests.slice(n).every((r) => r.method === 'GET'), 'nothing is sent twice');
  });

  it('runs every job without a failure, and asks Fluxer for nothing it refuses', async () => {
    for (const { name } of jobs.stats()) if (!['db-copy', 'vault-watch'].includes(name)) await run(name);
    assert.deepEqual(jobs.stats().filter((j) => j.failures).map((j) => `${j.name}: ${j.lastError}`), []);
    // Who takes no private messages is found out by trying.
    assert.deepEqual(server.refusals.filter((r) => !JSON.stringify(r).includes('CANNOT_SEND_MESSAGES_TO_USER')), []);
  });
});
