import { UserError } from '../errors.js';
import { platform } from '../platform.js';
import { readText } from '../warframe/fetch.js';
import { fieldErrors } from './errors.js';

/**
 * Fluxer's admin API, the one the instance's own admin panel uses: its settings and limits, the sign-ups that wait for approval, people
 * and reports.
 * It takes an admin key made in that panel under Admin API Keys (`FLUXER_ADMIN_KEY`, sent as `Authorization: Admin fa_…`), never the
 * bot's token. A key holds only the permissions ticked for it, and Fluxer lets no key make keys or hand out rights. Fluxer's public API
 * document leaves these routes out: they were read in its source (fluxer_api/src/api/admin/controllers, fluxer-schema's AdminSchemas).
 * The MCP tools of src/mcp/fluxer-instance.ts use it, and Ordis himself for the admins' trait (admin-trait.ts) and the level badges
 * (badges.ts).
 */

/** The permissions of an admin key that Ordis and the MCP tools use, with what each is for. */
export const ADMIN_PERMISSIONS = {
  'instance:config:view': 'read the instance settings',
  'instance:config:update': 'change the instance settings',
  'instance:limit_config:view': 'read the limits (the largest upload and the like)',
  'instance:limit_config:update': 'change the limits',
  'registration:review': 'see and decide the sign-ups that wait for approval',
  'user:lookup': 'look people up',
  'user:update:traits': "give people a trait (Ordis keeps one on the community's admins)",
  'user:update:badges': 'give people badges (Ordis gives the ones for levels)',
  'badge:list': 'see the badges of the instance',
  'badge:create': "make the clan's badges",
  'badge:update': "change the clan's badges",
  'report:view': 'read reports',
  'report:resolve': 'resolve reports',
} as const;

export type AdminPermission = keyof typeof ADMIN_PERMISSIONS;

/** How long one request may take. */
const TIMEOUT_MS = 15_000;
/** The largest answer read: the instance settings are some tens of kB. */
const MAX_ANSWER_BYTES = 2 * 1024 * 1024;
/** How much of a text from Fluxer goes into an error. */
const MAX_SAID = 300;

export const NO_ADMIN_KEY = `No admin key is set. In Fluxer's admin panel, under Admin API Keys, make a key with the permissions ${Object.keys(ADMIN_PERMISSIONS).join(', ')}; set it as FLUXER_ADMIN_KEY in the bot's environment and restart the bot.`;

export interface AdminRequest {
  method: 'GET' | 'PATCH' | 'POST' | 'PUT';
  /** The route below the API's address, e.g. /admin/instance/config. */
  route: string;
  /** A list is sent as the parameter repeated (user_id=1&user_id=2). */
  query?: Record<string, string | number | readonly string[] | undefined>;
  body?: unknown;
  /** The permission the route needs: named when the key lacks it. */
  needs: AdminPermission;
  /** A 404 answers null instead of failing (a lookup that found nobody). */
  missingIsNull?: boolean;
}

/** Fluxer refused because the key lacks a permission: a job can tell "not set up for this" from a real failure. */
export class MissingAdminPermission extends UserError {
  constructor(
    readonly permission: AdminPermission,
    said: string,
  ) {
    super(`The admin key lacks the permission ${permission} (to ${ADMIN_PERMISSIONS[permission]}): tick it for the key under Admin API Keys in Fluxer's admin panel. Fluxer said: ${said}`);
  }
}

const short = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_SAID ? `${flat.slice(0, MAX_SAID - 1)}…` : flat;
};
const reason = (err: unknown): string => short(err instanceof Error ? err.message : String(err));

/** The answer as JSON: null when it is empty, undefined when it is something else. */
function parse(text: string): unknown {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** What a refusal means for the person who has to do something about it. */
function refusal(res: Response, data: unknown, needs: AdminPermission): UserError {
  const body = data !== null && typeof data === 'object' ? (data as { code?: unknown; message?: unknown }) : {};
  const code = typeof body.code === 'string' ? body.code : '';
  const said = typeof body.message === 'string' && body.message.trim() ? short(body.message) : code || `HTTP ${res.status}`;
  if (res.status === 401) {
    return new UserError("Fluxer refused the admin key (FLUXER_ADMIN_KEY): it is wrong, expired or revoked, or its owner may no longer sign in. Make a new one under Admin API Keys in Fluxer's admin panel.");
  }
  // Only Fluxer's own answer means the key lacks a permission: a 403 page of something in front of the instance does not.
  if (res.status === 403 && code === 'MISSING_ACL') return new MissingAdminPermission(needs, said);
  if (res.status === 429) {
    const wait = Number(res.headers.get('retry-after'));
    return new UserError(`Fluxer is holding back admin requests for now${wait > 0 ? `: try again in ${Math.ceil(wait)} s` : ''}.`);
  }
  const fields = fieldErrors(data).map((f) => `${f.path || '?'}: ${short(f.message)}`);
  return new UserError([`Fluxer refused this (HTTP ${res.status}${code ? `, ${code}` : ''}): ${said}`, ...fields].join('\n'));
}

/** One request to the admin API. Every refusal and failure comes back as a UserError that says what to do about it. */
export async function adminRequest<T>(key: string | undefined, req: AdminRequest): Promise<T> {
  if (!key) throw new UserError(NO_ADMIN_KEY);
  const url = new URL(`${platform().api}${req.route}`);
  for (const [name, value] of Object.entries(req.query ?? {})) {
    if (Array.isArray(value)) for (const one of value) url.searchParams.append(name, String(one));
    else if (value !== undefined) url.searchParams.set(name, String(value));
  }
  let res: Response;
  try {
    res = await fetch(url, {
      method: req.method,
      headers: {
        Authorization: `Admin ${key}`,
        Accept: 'application/json',
        'User-Agent': 'CephalonOrdis',
        ...(req.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: req.body === undefined ? undefined : JSON.stringify(req.body),
      // The key goes to the instance's API and nowhere else.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new UserError(`Fluxer's admin API did not answer: ${reason(err)}`);
  }
  let text: string;
  try {
    text = await readText(res, MAX_ANSWER_BYTES);
  } catch (err) {
    throw new UserError(`Fluxer's answer could not be read: ${reason(err)}`);
  }
  const data = parse(text);
  if (res.status === 404 && req.missingIsNull) return null as T;
  if (!res.ok) throw refusal(res, data, req.needs);
  if (data === undefined) throw new UserError(`Fluxer's admin API answered with something that is not JSON (HTTP ${res.status}).`);
  return data as T;
}

/** Fluxer looks up at most 100 people by ID at once. */
const MAX_IDS = 100;

/** The people with these IDs, as the admin API shows them (private things included: never pass one on whole). Who has no account is left out. */
export async function adminUsers(key: string | undefined, ids: readonly string[]): Promise<({ id: string } & Record<string, unknown>)[]> {
  const found: ({ id: string } & Record<string, unknown>)[] = [];
  for (let i = 0; i < ids.length; i += MAX_IDS) {
    const page = await adminRequest<{ users?: unknown } | null>(key, { method: 'GET', route: '/admin/users', query: { user_id: ids.slice(i, i + MAX_IDS), limit: MAX_IDS }, needs: 'user:lookup' });
    for (const user of Array.isArray(page?.users) ? page.users : []) if (typeof user?.id === 'string') found.push(user);
  }
  return found;
}
