import { z } from 'zod';
import { validTimeZone } from './time.js';

const bool = z
  .enum(['true', 'false', '1', '0', 'yes', 'no'])
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

/** An address the bot calls or is reached at: a web address only (http or https), never `file:`, `data:` or another scheme. */
const httpUrl = z
  .string()
  .url()
  .refine((v) => /^https?:\/\//i.test(v), 'must start with http:// or https://');

/**
 * The clan's owners on its Fluxer instance (fluxer.chiavino.de), where it lives since 2026-12-22: Flavio and Tumba. They are the panel's
 * owners unless PANEL_OWNER_IDS names others; their Discord accounts no longer count.
 */
export const CLAN_OWNERS = ['1577042751994724352', '1577073991946862597'] as const;

export const EnvSchema = z.object({
  /** The chat service Ordis serves: Discord, or Fluxer (src/fluxer/). One running bot serves one of them. */
  CHAT_PLATFORM: z.enum(['discord', 'fluxer']).default('discord'),
  /** Where the Fluxer instance is found; its `/.well-known/fluxer` page names its API, gateway and picture addresses. */
  FLUXER_URL: httpUrl.default('https://fluxer.app').transform((v) => v.replace(/\/+$/, '')),
  /**
   * On Fluxer, an admin key of the instance (`fa_…`, made in its admin panel under Admin API Keys): the MCP tools that manage the instance
   * itself use it (src/fluxer/admin.ts). Not checked here, so a mistyped key costs those tools and not the start.
   */
  FLUXER_ADMIN_KEY: z.string().optional(),
  DISCORD_TOKEN: z.string({ error: 'is required (the bot token)' }),
  DISCORD_GUILD_ID: z.string({ error: 'is required (the ID of the clan server)' }).regex(/^\d+$/, 'must be the numeric ID of the clan server'),
  CLAN_NAME: z.string().default('The Rats Den 69'),
  BOT_NAME: z.string().min(2).max(32).default('Cephalon Ordis'),
  /** The clan's time zone (a name such as Europe/Berlin): a repeating event keeps its time of day there when the clocks change. */
  CLAN_TIMEZONE: z.string().default('Europe/Berlin').refine(validTimeZone, 'must be a time zone name such as Europe/Berlin or UTC'),
  WARFRAME_PLATFORM: z.enum(['pc', 'ps4', 'xbox', 'switch', 'mobile']).default('pc'),
  DATA_DIR: z.string().default('./data'),
  /** Fetch the live world state (from warframestat.us) at all. Off by default; alerts, fissures and the world tiles are paused while it is off. */
  WORLDSTATE_ENABLED: bool.default(false),
  /** A warframestat.us-compatible world state endpoint to read instead of api.warframestat.us/<platform>, e.g. a self-hosted one. */
  WORLDSTATE_URL: httpUrl.optional(),
  /** Refresh when something in the world state is due to change instead of on a fixed timer (see nextRefreshDelay in warframe/worldstate.ts). */
  WORLDSTATE_SMART_POLL: bool.default(false),
  /** The longest the world state is left without a refresh when smart polling is on. */
  WORLDSTATE_MAX_POLL_MINUTES: z.coerce.number().int().min(5).max(720).default(30),
  /** Minimum seconds between calls to the worldstate feed (everything shares one cached copy). */
  WORLDSTATE_POLL_SECONDS: z.coerce.number().int().min(60).default(600),
  ENABLE_WELCOME: bool.default(false),
  HTTP_HOST: z.string().default('0.0.0.0'),
  HTTP_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  MCP_AUTH_TOKEN: z.string().min(24, 'MCP_AUTH_TOKEN must be at least 24 characters').optional(),
  /** Switch on the Server Members intent just for the audit log (joins and leaves). Also enable it in the Developer Portal. */
  ENABLE_MEMBER_LOGGING: bool.default(false),
  /** Lets Ordis read every message in the /setup chat channel; needs the privileged Message Content intent. */
  ENABLE_MESSAGE_CONTENT: bool.default(false),
  /** Keep a local searchable copy of the Warframe wiki so Ordis can answer most questions from it. */
  WIKI_INDEX: bool.default(true),
  /** Optional free-tier vision model (any OpenAI-compatible API) that reads profile screenshots OCR can't. Off without a key. */
  FREE_AI_KEY: z.string().min(8).optional(),
  FREE_AI_URL: httpUrl.default('https://generativelanguage.googleapis.com/v1beta/openai'),
  FREE_AI_MODEL: z.string().default('gemini-flash-latest'),
  FREE_AI_FALLBACK_MODEL: z.string().default('gemini-3.5-flash-lite'),
  FREE_AI_DAILY_LIMIT: z.coerce.number().int().min(1).default(150),
  /** Self-hosted Ollama (OpenAI-compatible, e.g. http://100.64.0.1:11434/v1), tried before the free cloud endpoint. */
  LOCAL_AI_URL: httpUrl.optional(),
  LOCAL_AI_MODEL: z.string().optional(),
  LOCAL_AI_KEY: z.string().optional(),
  LOCAL_AI_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(300).default(60),
  /** Watchtower's HTTP API inside the stack, so an admin can trigger an update from the MCP without opening Portainer. */
  WATCHTOWER_URL: httpUrl.optional(),
  WATCHTOWER_TOKEN: z.string().min(8).optional(),
  // Web admin panel (/admin): login with the chat service's account, whitelisted admins only. Off until both are set.
  DISCORD_CLIENT_SECRET: z.string().min(1).optional(),
  PUBLIC_URL: httpUrl.optional().transform((v) => v?.replace(/\/+$/, '')),
  /** Always-admins who can't be removed from the panel; others are added in the panel itself. Built in: the clan's owners on Fluxer (CLAN_OWNERS). */
  PANEL_OWNER_IDS: z
    .string()
    .default(CLAN_OWNERS.join(','))
    .transform((v) => v.split(',').map((s) => s.trim()).filter((s) => /^\d{15,22}$/.test(s))),
  /** Third-party API etiquette (warframe/fetch.ts): the gap between requests to one host, a global cap, the pause after a 403, retries, and cache lifetimes. */
  API_MIN_INTERVAL_MS: z.coerce.number().int().min(0).max(10_000).default(500),
  API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(5).max(600).default(60),
  API_COOLDOWN_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
  API_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  API_PRICE_CACHE_SECONDS: z.coerce.number().int().min(10).max(3600).default(120),
  API_STABLE_CACHE_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  /** The queue for screenshot reads (queue.ts): this many run at a time, the rest wait in order. */
  QUEUE_SCREENSHOTS_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  /** How many may wait in the queue; beyond that people are asked to try again later. */
  QUEUE_MAX_WAITING: z.coerce.number().int().min(1).max(100).default(20),
  /** Riven analyzer (rivens/): the slow background read of warframe.market's riven listings (one weapon per interval), how old a weapon may get before it is read again, and the price line that counts as high value. */
  RIVEN_CRAWL_ENABLED: bool.default(true),
  RIVEN_CRAWL_INTERVAL_SECONDS: z.coerce.number().int().min(10).max(3600).default(45),
  RIVEN_REFRESH_DAYS: z.coerce.number().int().min(1).max(30).default(3),
  RIVEN_HIGH_PRICE: z.coerce.number().int().min(50).max(100_000).default(1000),
  /** A self-hosted SearXNG (JSON format enabled), e.g. http://192.168.178.45:8888: adds fresh Warframe web results to answers. */
  SEARXNG_URL: httpUrl.optional(),
  MCP_ALLOWED_HOSTS: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((h) => h.trim()).filter(Boolean) : undefined)),
});

export type Config = z.infer<typeof EnvSchema>;

/**
 * What a bot on Fluxer is given under its own names, so one `.env` (or one stack) can hold the values of both bots. Inside the code
 * they are the same settings: the token, the server and the login secret of the service this bot serves.
 */
const FLUXER_NAMES = { DISCORD_TOKEN: 'FLUXER_TOKEN', DISCORD_GUILD_ID: 'FLUXER_GUILD_ID', DISCORD_CLIENT_SECRET: 'FLUXER_CLIENT_SECRET' } as const;

/** The variable a setting is read from. */
export const envName = (key: string, service: Config['CHAT_PLATFORM']): string => (service === 'fluxer' ? ((FLUXER_NAMES as Record<string, string>)[key] ?? key) : key);

/** The environment as a bot on Fluxer reads it. */
function forFluxer(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const own = Object.fromEntries(Object.entries(FLUXER_NAMES).map(([key, name]) => [key, env[name]]));
  return {
    ...env,
    // Never Discord's values: a token sent to the wrong service, or a server ID that doesn't exist there, would only fail later.
    ...own,
    // Fluxer has no privileged intents: a bot reads messages and member changes without asking for them.
    ENABLE_MESSAGE_CONTENT: 'true',
    ENABLE_MEMBER_LOGGING: 'true',
    ENABLE_WELCOME: env.ENABLE_WELCOME ?? 'true',
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat empty strings (common in .env templates and compose files) as unset.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ''));
  const service = cleaned.CHAT_PLATFORM === 'fluxer' ? 'fluxer' : 'discord';
  // The built-in owners are Fluxer accounts: on Discord the owner has to be named ('-' lets nobody in).
  const parsed = EnvSchema.safeParse(service === 'fluxer' ? forFluxer(cleaned) : { PANEL_OWNER_IDS: '-', ...cleaned });
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${envName(i.path.join('.'), service)}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  return parsed.data;
}
