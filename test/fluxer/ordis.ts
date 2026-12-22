import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { type Client, Events } from 'discord.js';
import { type Config, loadConfig } from '../../src/config.js';
import type { AppContext } from '../../src/context.js';
import { Store } from '../../src/db.js';
import { COMMANDS, attachHandlers, createClient } from '../../src/discord/bot.js';
import { discoverFluxer, fluxerPlatform } from '../../src/fluxer/discovery.js';
import { type FluxerBot, connectFluxer, fluxerClientOptions } from '../../src/fluxer/index.js';
import { startHttpServer } from '../../src/http.js';
import { attachAuditLogging } from '../../src/logging/service.js';
import { usePlatform } from '../../src/platform.js';
import { configureApi } from '../../src/warframe/fetch.js';
import { type Channel, type FluxerServer, type Message, type User, until } from './server.js';

/** The real bot, wired like src/index.ts does it, connected to the simulated server. */
export interface Ordis {
  ctx: AppContext;
  client: Client;
  fluxer: FluxerBot;
  stop(): Promise<void>;
}

/** Answers of the outside world, by the beginning of the address. Anything else is offline. */
export const outside = new Map<string, (url: string, init?: RequestInit) => Response | Promise<Response>>();
/** What was asked of the outside world and had no answer here. */
export const refused: string[] = [];

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.startsWith('http://127.0.0.1:')) return realFetch(input, init);
  for (const [start, answer] of outside) if (url.startsWith(start)) return answer(url, init);
  refused.push(url);
  throw new TypeError('fetch failed: the tests are offline');
}) as typeof fetch;

export interface StartOptions {
  /** The bot that was stopped before: this one goes on with its data, as after a restart (or with `store`, when that is given too). */
  after?: Ordis;
  store?: Store;
  env?: Record<string, string>;
  /** What is set up before the bot connects. */
  prepare?: (store: Store, config: Config) => void;
  /** The bot is not in the server yet, so there is nothing to wait for. */
  outside?: boolean;
}

export async function startOrdis(server: FluxerServer, options: StartOptions = {}): Promise<Ordis> {
  configureApi({ limits: { minIntervalMs: 0, perMinute: 100_000, maxRetries: 0 } });
  const config = loadConfig({ CHAT_PLATFORM: 'fluxer', FLUXER_URL: server.url, FLUXER_TOKEN: server.token, FLUXER_GUILD_ID: server.guildId, ...options.env });
  const store = options.store ?? options.after?.ctx.store ?? new Store(':memory:');
  options.prepare?.(store, config);
  const endpoints = await discoverFluxer(config.FLUXER_URL, store);
  usePlatform(fluxerPlatform(endpoints));
  const client = createClient(config, fluxerClientOptions(endpoints));
  // In one process the parts that exist once keep the context they were made with, so a second start fills in the same one.
  const ctx: AppContext = Object.assign(options.after?.ctx ?? {}, { config, store, client });
  const fluxer = connectFluxer(ctx, COMMANDS);
  attachHandlers(ctx, fluxer);
  attachAuditLogging(ctx);
  const ready = new Promise<void>((resolve) => client.once(Events.ClientReady, () => resolve()));
  await client.login(config.DISCORD_TOKEN);
  await ready;
  if (!options.outside) await settled(server, client);
  return {
    ctx,
    client,
    fluxer,
    stop: async () => {
      await fluxer.idle();
      await client.destroy();
    },
  };
}

/** Waits until Ordis knows the server and is known there: his name and picture are the last thing the start sets. */
export async function settled(server: FluxerServer, client: Client): Promise<void> {
  await until(() => client.guilds.cache.get(server.guildId)?.members.cache.size === server.members.size, 'the member list');
  await until(() => server.members.get(server.bot.id)?.avatar, 'the start to finish');
}

/** The messages Ordis wrote in a channel, or to somebody in private. */
export const written = (server: FluxerServer, where: Channel | User): Message[] => server.of('username' in where ? server.dmOf(where as User) : (where as Channel)).filter((m) => m.author.id === server.bot.id);

/** The next message Ordis writes there, after what `act` does. */
export async function answerTo(server: FluxerServer, where: Channel | User, act: () => unknown, what = 'an answer'): Promise<Message> {
  const before = new Set(written(server, where).map((m) => m.id));
  await act();
  return until(() => written(server, where).find((m) => !before.has(m.id)), what);
}

/** Everything a message says, embeds included, to look for words in it. */
export const textOf = (m: Message): string =>
  [m.content, ...m.embeds.flatMap((e) => [e.author?.name, e.title, e.description, ...(e.fields ?? []).flatMap((f: { name: string; value: string }) => [f.name, f.value]), e.footer?.text])].filter(Boolean).join('\n');

const TOKEN = 'a-token-for-the-tests-of-the-mcp-server';

/** A test talking to the bot's MCP server. */
export interface McpTools {
  client: McpClient;
  /** Calls a tool and gives what it answered; an error of the tool fails the test. */
  call: <T = Record<string, unknown>>(name: string, args?: Record<string, unknown>) => Promise<T>;
  /** Calls a tool that has to refuse, and gives what it says. */
  refuse: (name: string, args?: Record<string, unknown>) => Promise<string>;
  close: () => Promise<void>;
}

/** The bot's own MCP server, talked to over HTTP like Claude Code does it; `config` changes settings for this connection only (an admin key, say). */
export async function connectMcp(ordis: Ordis, config: Partial<Config> = {}): Promise<McpTools> {
  const http = startHttpServer({ ...ordis.ctx, config: { ...ordis.ctx.config, HTTP_PORT: 0, HTTP_HOST: '127.0.0.1', MCP_AUTH_TOKEN: TOKEN, ...config } });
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
