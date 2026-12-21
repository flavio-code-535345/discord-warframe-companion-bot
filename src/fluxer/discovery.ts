import { z } from 'zod';
import type { Store } from '../db.js';
import type { Platform } from '../platform.js';

/**
 * Where a Fluxer instance has its API, gateway and pictures. fluxer.com and every self-hosted instance publish the same small document
 * at `/.well-known/fluxer`, so `FLUXER_URL` is the only address that has to be set. The last good answer is kept in bot_meta: a restart
 * while that page is down continues with it.
 */
const address = (schemes: RegExp) =>
  z
    .string()
    .max(500)
    .regex(schemes)
    .refine((v) => URL.canParse(v))
    .transform((v) => v.replace(/\/+$/, ''));

const Endpoints = z.object({
  api_public: address(/^https?:\/\//i),
  gateway: address(/^wss?:\/\//i),
  media: address(/^https?:\/\//i),
  static_cdn: address(/^https?:\/\//i),
  webapp: address(/^https?:\/\//i),
});

export type FluxerEndpoints = z.infer<typeof Endpoints>;

const KEY = 'fluxer_endpoints';
const TIMEOUT_MS = 15_000;

const saved = z.object({ url: z.string(), endpoints: Endpoints });

function lastGood(store: Pick<Store, 'getMeta'>, url: string): FluxerEndpoints | null {
  try {
    const kept = saved.parse(JSON.parse(store.getMeta(KEY) ?? 'null'));
    return kept.url === url ? kept.endpoints : null;
  } catch {
    return null;
  }
}

/** Reads the instance's addresses. Falls back to the last ones that worked; without any, the start fails with the reason. */
export async function discoverFluxer(url: string, store: Pick<Store, 'getMeta' | 'setMeta'>, fetcher: typeof fetch = fetch): Promise<FluxerEndpoints> {
  try {
    const res = await fetcher(`${url}/.well-known/fluxer`, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { endpoints?: unknown } | null;
    const parsed = Endpoints.safeParse(body?.endpoints);
    if (!parsed.success) throw new Error(`its /.well-known/fluxer page has no usable "${parsed.error.issues[0]?.path.join('.') || 'endpoints'}"`);
    store.setMeta(KEY, JSON.stringify({ url, endpoints: parsed.data }));
    return parsed.data;
  } catch (err) {
    const kept = lastGood(store, url);
    if (!kept) throw new Error(`Could not read the Fluxer instance at ${url}: ${(err as Error).message}`);
    console.warn(`[fluxer] ${url} did not answer (${(err as Error).message}); using the addresses it gave last time.`);
    return kept;
  }
}

/** The instance as the platform the rest of the bot asks for links, pictures and its name (src/platform.ts). */
export const fluxerPlatform = (e: FluxerEndpoints): Platform => ({
  id: 'fluxer',
  name: 'Fluxer',
  webApp: e.webapp,
  media: e.media,
  assets: e.static_cdn,
  api: `${e.api_public}/v1`,
  authorize: `${e.api_public}/v1/oauth2/authorize`,
});
