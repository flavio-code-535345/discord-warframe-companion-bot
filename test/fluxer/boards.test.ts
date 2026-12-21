import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ComponentType } from 'discord.js';
import { BOARD_VERIFY_MS } from '../../src/discord/board.js';
import { emojiStatus, refreshEmojis } from '../../src/discord/app-emojis.js';
import { EMOJI, emojiFor, loadEmojis } from '../../src/discord/emoji.js';
import { FEEDS, feedHealth, syncFeeds } from '../../src/discord/feeds/index.js';
import type { FeedInput } from '../../src/discord/feeds/types.js';
import { SCHEDULE_URL, TIERS_URL, loadArbitrations } from '../../src/warframe/arbitrations.js';
import { HOUR, MIN, NOW, arbyData, busyWorld, view } from '../busy-world.js';
import { type Ordis, answerTo, outside, startOrdis, textOf, written } from './ordis.js';
import { type Channel, FluxerServer, type Json, type Message, type User, until } from './server.js';

/** The World State boards on Fluxer: drawn as embeds, edited in place, and their menus answered in private. */
describe('boards on Fluxer', () => {
  let server: FluxerServer;
  let ordis: Ordis;
  let mia: User;
  const rooms = new Map<string, Channel>();

  before(async () => {
    server = await FluxerServer.start();
    for (const def of FEEDS) rooms.set(def.id, server.addChannel(def.id));
    mia = server.addMember('mia');
    for (const r of server.members.get(server.bot.id)!.roles) server.roles.get(r)!.position = 50;
    ordis = await startOrdis(server, { prepare: (store, config) => store.updateSettings(config.DISCORD_GUILD_ID, Object.fromEntries(FEEDS.map((def) => [def.channel, rooms.get(def.id)!.id]))) });
    // With every icon in the server the boards are as long as they get: `<:name:id>` instead of one character.
    for (const name of new Set(Object.values(EMOJI).flatMap((d) => [...d.names]))) if (!name.startsWith('wf_')) server.addEmoji(name);
    loadEmojis(server.emojis.values());
  });
  after(async () => {
    loadEmojis([]);
    await ordis?.stop();
    await server?.close();
  });

  const input = (over: Partial<FeedInput> = {}): FeedInput => {
    const now = over.now ?? NOW;
    return { now, ws: busyWorld(now), arby: view(now), arbyData, stale: false, settings: ordis.ctx.store.getSettings(server.guildId), prices: () => 1234, ...over };
  };
  const draw = async (over: Partial<FeedInput> = {}) => {
    await syncFeeds(ordis.ctx, input(over));
    await ordis.fluxer.idle();
    for (const [id, h] of Object.entries(feedHealth())) assert.equal(h.error, null, id);
  };
  const board = (id: string): Message[] => written(server, rooms.get(id)!);
  const withMenu = (id: string): Message => board(id).at(-1)!;

  /** The texts of a card, as it is written for Discord. */
  const texts = (c: Json): string[] => (c.type === ComponentType.TextDisplay ? [c.content as string] : ((c.components as Json[] | undefined) ?? []).flatMap(texts));

  it('shows everything a busy day has', async () => {
    await draw();
    for (const def of FEEDS) {
      const cards = def.render(input());
      const messages = board(def.id);
      assert.equal(messages.length, cards.length, def.id);
      cards.forEach((components, i) => {
        const shown = messages[i]!.embeds.map((e) => e.description).join('\n');
        for (const text of components.flatMap((c) => texts(c.toJSON() as unknown as Json))) for (const line of text.split('\n')) assert.ok(shown.includes(line), `${def.id} message ${i + 1} is missing: ${line}`);
        assert.ok(!shown.includes(' undefined'), def.id);
      });
    }
    assert.deepEqual(server.refusals, []);
  });

  it('puts the reactions under the last message of a board, whose text names them', () => {
    assert.deepEqual(Object.fromEntries(FEEDS.map((d) => [d.id, board(d.id).flatMap((m) => server.under(m)).join(' ')])), {
      alerts: '🔔 📋',
      arbitrations: '🔔 📅 📋',
      fissures: '🔔 📋',
      weekly: '🔧 🔔 IconWeekly 📋',
      cycles: '📜 🔔 📋',
      traders: '🔔 📋',
      invasions: '🔔 📋',
    });
    assert.match(textOf(withMenu('invasions')), /-# Tap below: 🔔 DM me when a reward shows up…\n-# 📋 My notifications/);
  });

  it('is edited in place, and only when something changed', async () => {
    const before = new Map(FEEDS.map((d) => [d.id, board(d.id).map((m) => m.id)]));
    let n = server.requests.length;
    await draw({ now: NOW + 1000, ws: busyWorld(NOW) });
    assert.deepEqual(server.requests.slice(n).map((r) => `${r.method} ${r.path}`), [], 'nothing changed, nothing sent');

    n = server.requests.length;
    await draw({ now: NOW + 2.5 * MIN, ws: busyWorld(NOW, { baroHere: false }), arby: view(NOW) });
    const sent = server.requests.slice(n);
    assert.ok(sent.length > 0 && sent.every((r) => r.method === 'PATCH' && r.path.startsWith(`/channels/${rooms.get('traders')!.id}/`)), JSON.stringify(sent.map((r) => `${r.method} ${r.path}`)));
    assert.match(board('traders').map(textOf).join('\n'), /Arrives/);
    for (const d of FEEDS) assert.deepEqual(board(d.id).map((m) => m.id), before.get(d.id), d.id);
    assert.deepEqual(server.under(withMenu('traders')), ['🔔', '📋']);
  });

  it('opens a menu as a private list and takes the numbers typed there', async () => {
    const shown = textOf(withMenu('invasions'));
    const list = await answerTo(server, mia, () => server.tap(mia, withMenu('invasions'), '🔔'));
    assert.match(textOf(list), /\*\*DM me when a reward shows up…\*\*\n`1` /);
    assert.match(textOf(list), /-# Send the numbers you want, like `1 3`/);
    const answer = await answerTo(server, mia, () => server.say(mia, null, '1, 2'));
    assert.match(textOf(answer), /Ordis will DM you for:/);
    assert.equal(ordis.ctx.store.listTrackers(server.guildId, mia.id).length, 2);
    assert.equal(textOf(withMenu('invasions')), shown, 'the board stands as it was');

    // The newest list is meant now: the one of the notifications to remove. It is redrawn where it stands.
    server.say(mia, null, '1');
    await until(() => /Removed 1/.test(textOf(answer)), 'the notification to go');
    assert.equal(ordis.ctx.store.listTrackers(server.guildId, mia.id).length, 1);
  });

  it('answers with what the member picked from a public list', async () => {
    const hour = Math.floor(Date.now() / HOUR) * HOUR;
    outside.set(SCHEDULE_URL, () => new Response(Array.from({ length: 60 * 24 }, (_, i) => `${(hour + i * HOUR) / 1000},SolNode${i % 2 ? 23 : 195}`).join('\n')));
    outside.set(TIERS_URL, () => new Response('window.arbyTiers = {\nSolNode23: "S",\nSolNode195: "A",\n};\n'));
    assert.ok(await loadArbitrations());
    const list = await answerTo(server, mia, () => server.tap(mia, withMenu('arbitrations'), '📅'));
    assert.match(textOf(list), /Plan ahead/);
    const options = [...textOf(list).matchAll(/^`(\d+)` (.+)$/gm)].map((m) => m[2]!);
    assert.ok(options.length >= 2, textOf(list));
    // A pick redraws the same message.
    const n = written(server, mia).length;
    server.say(mia, null, '2');
    await until(() => new RegExp(`^\`2\` .*✓`, 'm').test(textOf(list)), `the second range in ${textOf(list)}`);
    assert.equal(written(server, mia).length, n);
  });

  it('works after a restart, and posts a board again that somebody deleted', async () => {
    await ordis.stop();
    ordis = await startOrdis(server, { after: ordis });
    const list = await answerTo(server, mia, () => server.tap(mia, withMenu('fissures'), '🔔'));
    assert.match(textOf(list), /DM me when a fissure opens/);

    const old = board('cycles').map((m) => m.id);
    server.deleteMessage(server.owner, board('cycles')[0]!);
    await draw({ now: NOW + 5 * MIN + BOARD_VERIFY_MS + MIN, ws: busyWorld(NOW, { baroHere: false }), arby: view(NOW) });
    const now = board('cycles');
    assert.equal(now.length, old.length);
    assert.ok(now.every((m) => !old.includes(m.id)), 'all of it, so its messages stay in order');
    await until(() => server.under(now.at(-1)!).length === 3, 'the reactions');
  });

  it('moves with its channel', async () => {
    const elsewhere = server.addChannel('elsewhere');
    ordis.ctx.store.updateSettings(server.guildId, { invasionsChannelId: elsewhere.id });
    await until(() => ordis.client.channels.cache.has(elsewhere.id), 'the new channel');
    await draw({ now: NOW + HOUR });
    assert.equal(board('invasions').length, 0);
    assert.equal(written(server, elsewhere).length, FEEDS.find((f) => f.id === 'invasions')!.render(input()).length);
    ordis.ctx.store.updateSettings(server.guildId, { invasionsChannelId: null });
    await draw({ now: NOW + 2 * HOUR });
    assert.equal(written(server, elsewhere).length, 0);
  });

  it('uploads its icons to the server, as Fluxer has no emojis of an application', async () => {
    loadEmojis([]);
    // The wiki is offline here, so only the icons Ordis draws himself come.
    const warn = console.warn;
    console.warn = () => {};
    try {
      await refreshEmojis(ordis.ctx);
    } finally {
      console.warn = warn;
    }
    const names = [...server.emojis.values()].map((e) => e.name).filter((name) => name.startsWith('wf_'));
    assert.ok(names.includes('wf_tier_s') && names.includes('wf_omnia'), names.join(' '));
    assert.equal(emojiStatus()!.created.length, names.length);
    const s = [...server.emojis.values()].find((e) => e.name === 'wf_star')!;
    assert.deepEqual(emojiFor('star'), { name: 'wf_star', id: s.id, animated: false });
    const n = server.requests.length;
    console.warn = () => {};
    try {
      await refreshEmojis(ordis.ctx);
    } finally {
      console.warn = warn;
    }
    assert.ok(server.requests.slice(n).every((r) => r.method === 'GET'), 'each one once');
  });

  it('made no request Fluxer would refuse', () => {
    // The board somebody deleted was looked for once.
    assert.deepEqual(server.refusals.filter((r) => !/404 \{"code":"UNKNOWN_MESSAGE"/.test(r)), []);
  });
});
