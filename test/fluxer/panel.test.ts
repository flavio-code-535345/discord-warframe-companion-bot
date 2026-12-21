import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ChannelType } from 'discord.js';
import { startHttpServer } from '../../src/http.js';
import { configureWorldState } from '../../src/warframe/worldstate.js';
import { type Ordis, startOrdis, textOf, written } from './ordis.js';
import { type Channel, FluxerServer, type User, until } from './server.js';

const PUBLIC = 'https://ordis.rats.example';

/** A browser that keeps the panel's cookies. */
class Browser {
  readonly cookies = new Map<string, string>();

  constructor(private readonly base: string) {}

  private async ask(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetch(`${this.base}${path}`, { ...init, redirect: 'manual', headers: { ...init.headers, cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const line of res.headers.getSetCookie()) {
      const [, name, value, rest] = /^([^=]+)=([^;]*)(.*)$/.exec(line)!;
      if (/Max-Age=0\b/.test(rest!)) this.cookies.delete(name!);
      else this.cookies.set(name!, value!);
    }
    return res;
  }

  get = (path: string) => this.ask(path);

  async page(path: string): Promise<string> {
    const res = await this.get(path);
    const body = await res.text();
    assert.equal(res.status, 200, `${path}: ${res.status} ${res.headers.get('location') ?? body.slice(0, 200)}`);
    return body;
  }

  /** Sends a form of the panel, with the token its pages carry, and gives what the panel says afterwards. */
  async send(path: string, form: Record<string, string> = {}): Promise<string> {
    const csrf = /name="_csrf" value="([^"]+)"/.exec(await this.page('/admin/settings'))![1]!;
    const res = await this.ask(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: csrf, ...form }) });
    assert.equal(res.status, 302, `${path}: ${res.status}`);
    const said = new URL(res.headers.get('location')!, this.base).searchParams;
    assert.equal(said.get('err'), null, `${path}: ${said.get('err')}`);
    return said.get('ok') ?? '';
  }

  /** Logs in with an account: the panel sends to Fluxer, and Fluxer back to the panel. */
  async login(server: FluxerServer, user: User): Promise<Response> {
    const start = await this.get('/admin/login');
    assert.equal(start.status, 302);
    const back = server.approve(start.headers.get('location')!, user);
    assert.ok(back.startsWith(`${PUBLIC}/admin/callback?`), back);
    return this.get(back.slice(PUBLIC.length));
  }
}

describe('the admin panel on Fluxer', () => {
  let server: FluxerServer;
  let ordis: Ordis;
  let base = '';
  let close: () => Promise<void>;
  let general: Channel;
  let mia: User;
  const dataDir = mkdtempSync(join(tmpdir(), 'ordis-fluxer-panel-'));

  before(async () => {
    configureWorldState({ enabled: false });
    server = await FluxerServer.start();
    server.redirects.push(`${PUBLIC}/admin/callback`);
    server.owner.avatar = 'a1b2c3';
    const category = server.addChannel('🌌 WARFRAME', { type: ChannelType.GuildCategory });
    general = server.addChannel('general', { parent_id: category.id });
    server.addChannel('mod-log', { parent_id: category.id });
    mia = server.addMember('mia', { user: { global_name: 'Mia' } });
    ordis = await startOrdis(server, { env: { FLUXER_CLIENT_SECRET: server.clientSecret, PUBLIC_URL: `${PUBLIC}/`, PANEL_OWNER_IDS: server.owner.id, DATA_DIR: dataDir } });
    const http = startHttpServer({ ...ordis.ctx, config: Object.assign(ordis.ctx.config, { HTTP_PORT: 0, HTTP_HOST: '127.0.0.1' }) });
    await new Promise<void>((resolve) => http.once('listening', resolve));
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    close = () => {
      http.closeAllConnections();
      return new Promise<void>((resolve) => http.close(() => resolve()));
    };
  });
  after(async () => {
    await close();
    await ordis.stop();
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('lets an admin in with a Fluxer account, once per code', async () => {
    const browser = new Browser(base);
    const first = await browser.page('/admin/');
    assert.match(first, /Log in with Fluxer/);
    const start = await browser.get('/admin/login');
    const address = new URL(start.headers.get('location')!);
    assert.equal(address.origin + address.pathname, `${server.url}/api/v1/oauth2/authorize`);
    const { state, ...ask } = Object.fromEntries(address.searchParams);
    assert.deepEqual(ask, { client_id: server.bot.id, response_type: 'code', scope: 'identify', redirect_uri: `${PUBLIC}/admin/callback` });
    assert.ok(state && state.length <= 256);

    const back = server.approve(address.href, server.owner).slice(PUBLIC.length);
    assert.equal((await new Browser(base).get(back)).status, 400, 'a link somebody else started lets nobody in');
    const entered = await browser.get(back);
    assert.deepEqual([entered.status, entered.headers.get('location')], [302, '/admin/']);
    const home = await browser.page('/admin/');
    assert.match(home, new RegExp(`<img src="${server.url}/media/avatars/${server.owner.id}/a1b2c3\\.png\\?size=64"`));
    assert.match((await browser.get('/')).headers.get('content-security-policy')!, new RegExp(`img-src 'self' ${server.url}[; ]`), 'the status page shows pictures of the instance');

    // The same code a second time, now with a login of its own.
    const again = new Browser(base);
    const second = new URL((await again.get('/admin/login')).headers.get('location')!);
    const used = await again.get(`/admin/callback?${new URLSearchParams({ code: new URLSearchParams(back.split('?')[1]).get('code')!, state: second.searchParams.get('state')! })}`);
    assert.equal(used.status, 400);
    assert.match(await used.text(), /Fluxer rejected the login/);
  });

  it('keeps everybody else out, and says which ID an admin has to add', async () => {
    const browser = new Browser(base);
    const res = await browser.login(server, mia);
    assert.equal(res.status, 403);
    assert.match(await res.text(), new RegExp(`Your Fluxer account \\(<code>${mia.id}</code>\\) isn&#39;t|Your Fluxer account \\(<code>${mia.id}</code>\\) isn't`));
    assert.equal((await browser.get('/admin/settings')).status, 302);
  });

  it('speaks of Fluxer on every page', async () => {
    const browser = new Browser(base);
    await browser.login(server, server.owner);
    for (const path of ['', 'settings', 'announce', 'events', 'members', 'messages', 'backups', 'admins', 'config', 'rivens', 'sstest']) {
      const page = await browser.page(`/admin/${path}`);
      assert.match(page, /Cephalon Ordis/, path);
      const other = /.{0,80}(Discord|slash command|Developer Portal|RSVP button).{0,40}/i.exec(page);
      assert.equal(other, null, `/admin/${path}: ${other?.[0]}`);
    }
    assert.match(await browser.page('/admin/settings'), /#general \(🌌 WARFRAME\)/);
    for (const path of ['/', '/status.json']) assert.doesNotMatch(await browser.page(path), /Discord/i, path);
    assert.deepEqual(await (await browser.get('/health')).json(), { status: 'ok', discord: true }, 'the shape the watcher outside reads');
  });

  it('works as it does on Discord: settings, announcements, events, messages, members, backups, admins', async () => {
    const browser = new Browser(base);
    await browser.login(server, server.owner);
    const log = [...server.channels.values()].find((c) => c.name === 'mod-log')!;
    assert.equal(await browser.send('/admin/settings', { announcementsChannelId: general.id, modLogChannelId: log.id }), 'Settings saved.');
    assert.equal(ordis.ctx.store.getSettings(server.guildId).announcementsChannelId, general.id);
    await until(() => written(server, log).some((m) => /Changed bot channel settings/.test(textOf(m)) && textOf(m).includes(`<#${general.id}>`)), 'the note for the staff');

    await browser.send('/admin/announce', { title: 'News', message: 'Baro is here' });
    const said = await until(() => written(server, general).find((m) => /Baro is here/.test(textOf(m))), 'the announcement');
    await browser.send('/admin/events', { title: 'Eidolon hunt', when: new Date(Date.now() + 7_200_000).toISOString().slice(0, 16), description: 'Bring a lure.' });
    await until(() => written(server, general).find((m) => /Eidolon hunt/.test(textOf(m)))?.pinned, 'the event, pinned');
    assert.match(await browser.page('/admin/events'), /Eidolon hunt/);

    const list = await browser.page(`/admin/messages?channel=${general.id}`);
    assert.ok(list.includes(`https://fluxer.example/channels/${server.guildId}/${general.id}/${said.id}`) && list.includes('open in Fluxer'));
    assert.equal(list.match(/action="\/admin\/messages\/edit"/g)?.length, written(server, general).filter((m) => m.type !== 6).length, 'the messages he wrote, not the notice that one was pinned');
    await browser.send('/admin/messages/edit', { channel: general.id, message: said.id, content: 'He is gone again' });
    assert.equal(server.of(general).find((m) => m.id === said.id)!.content, 'He is gone again');

    ordis.ctx.store.upsertMember({ guildId: server.guildId, userId: mia.id, ign: 'MiaPrime', masteryRank: 30, platform: null });
    assert.match(await browser.page('/admin/members'), /MiaPrime/);
    await browser.send(`/admin/members/${mia.id}/remove`, { confirm: 'yes' });
    assert.doesNotMatch(await browser.page('/admin/members'), /MiaPrime/);
    await browser.send('/admin/backups', { label: 'from the panel' });
    assert.match(await browser.page('/admin/backups'), /from the panel/);
    await browser.send('/admin/admins', { user_id: mia.id });
    const hers = new Browser(base);
    assert.equal((await hers.login(server, mia)).status, 302);
    assert.match(await hers.page('/admin/'), new RegExp(`${server.url}/static/avatars/${BigInt(mia.id) % 6n}\\.png`));
  });
});

describe('a panel that is not set up yet', () => {
  it('names the settings by their name on Fluxer', async () => {
    const server = await FluxerServer.start();
    const ordis = await startOrdis(server, { env: { PUBLIC_URL: PUBLIC } });
    const http = startHttpServer({ ...ordis.ctx, config: Object.assign(ordis.ctx.config, { HTTP_PORT: 0, HTTP_HOST: '127.0.0.1' }) });
    await new Promise<void>((resolve) => http.once('listening', resolve));
    const res = await fetch(`http://127.0.0.1:${(http.address() as AddressInfo).port}/admin/`);
    assert.equal(res.status, 503);
    const page = await res.text();
    assert.match(page, /<code>FLUXER_CLIENT_SECRET<\/code>/);
    assert.doesNotMatch(page, /Discord/i);
    http.closeAllConnections();
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await ordis.stop();
    await server.close();
  });
});
