import { DiscordAPIError, type InternalRequest, type REST, type RawFile } from 'discord.js';
import type { OwnPlace } from './access.js';
import { withTimeout } from '../timeout.js';
import { fluxerCode, translateError } from './errors.js';
import { type ChannelPosition, type OrderedChannel, type RolePosition, channelMoves, positionsFor, rolePositions } from './order.js';
import type { Controls, Json, Rendered } from './render.js';
import type { Owner } from './state.js';

/**
 * Discord's HTTP API spoken to Fluxer. Fluxer kept most of Discord's routes and bodies, so discord.js talks to it directly; what differs
 * is changed here, in the one function every request of discord.js goes through (`REST#request`): bodies and routes on the way out, a few
 * answers on the way back, and errors (errors.ts). Discord's interaction service has no counterpart: those routes are answered by
 * interactions.ts and never leave the process.
 */
export interface RestHooks {
  /** What a message for this channel looks like on Fluxer (render.ts); `messageId` when it is an edit. */
  outgoing(channelId: string | null, messageId: string | null, body: Json): Rendered;
  /** The message is there with these controls: keep them and put its reactions under it. `owner` says whose private answer it is. */
  sent(message: Json, controls: Controls, owner: Owner | null): void;
  /** Answers a route of the interaction service, or null when the request is not one of them. */
  interaction(req: InternalRequest): Promise<unknown> | null;
  /** The bot's roles in a server, null when it owns the server. */
  ownRoles(guildId: string): Promise<ReadonlySet<string> | null>;
  /** Keeps what the bot may do in a channel it closes for @everyone. */
  place: Pick<OwnPlace, 'inNewChannel' | 'inChannel' | 'before'>;
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface CallOptions {
  body?: unknown;
  files?: RawFile[];
  reason?: string;
  query?: URLSearchParams;
}

/** Fluxer's own API, past the conversion: for the parts of this folder that know they talk to Fluxer. */
export interface Api {
  call<T = Json>(method: Method, route: string, options?: CallOptions): Promise<T>;
  /** Sends a message written for Discord to a channel, like discord.js does. */
  send(channelId: string, body: Json, files?: RawFile[], owner?: Owner): Promise<Json>;
  edit(channelId: string, messageId: string, body: Json, files?: RawFile[]): Promise<Json>;
  /** Resolves when the messages on their way to a channel are there and their controls known; after a few seconds it waits no longer. */
  settled(channelId: string): Promise<void>;
}

/** Channel types only Fluxer has (a link in the channel list, a person's own notes): Ordis has no use for them. */
const FOREIGN_CHANNELS = new Set([998, 999]);
/** How often a request is tried while another one holds what it wants to change (HTTP 423), one, two and four seconds apart. */
const LOCK_TRIES = 4;
/** How long an answer waits at most for the message it may belong to. */
const SETTLE_MS = 5000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** A request's body as it would go over the wire: bitfields as strings, no undefined. */
const plain = (body: unknown): Json => (body === undefined || body === null ? {} : (JSON.parse(JSON.stringify(body)) as Json));
const isList = (v: unknown): v is Json[] => Array.isArray(v);

/** discord.js reads a role's colours from an object Fluxer doesn't send. */
export const withColours = (role: Json): Json => ('colors' in role ? role : { ...role, colors: { primary_color: role.color ?? 0, secondary_color: null, tertiary_color: null } });

/** The body of a role: one colour, and only what Fluxer takes when a role is made. */
function roleBody(body: Json): Json {
  const { colors, ...rest } = body;
  const colour = (colors as Json | undefined)?.primary_color;
  return { ...rest, ...(typeof colour === 'number' ? { color: colour } : {}) };
}

/** The files of a message with what describes them, and the files already there that an edit keeps. */
export function withFiles(body: Json, attachments: unknown, files: RawFile[] = []): Json {
  const given = isList(attachments) ? attachments : null;
  if (!files.length) return given ? { ...body, attachments: given.map((a) => ({ id: String(a.id) })) } : body;
  const isNew = (a: Json) => /^\d{1,2}$/.test(String(a.id)) && Number(a.id) < files.length;
  const described = (a: Json | undefined): Json => ({ ...(a?.title ? { title: a.title } : {}), ...(a?.description ? { description: a.description } : {}) });
  return {
    ...body,
    attachments: [
      ...files.map((f, i) => ({ id: i, filename: f.name, ...described(given?.find((a) => isNew(a) && Number(a.id) === i)) })),
      ...(given ?? []).filter((a) => !isNew(a)).map((a) => ({ id: String(a.id), ...described(a) })),
    ],
  };
}

/** Settings of a server that Fluxer doesn't have are left out, and the strictest verification level is one lower there. */
function guildBody(body: Json): Json {
  const known = ['name', 'icon', 'banner', 'splash', 'system_channel_id', 'afk_channel_id', 'afk_timeout', 'default_message_notifications', 'explicit_content_filter', 'features'];
  const out = Object.fromEntries(known.filter((k) => body[k] !== undefined).map((k) => [k, body[k]])) as Json;
  if (typeof body.verification_level === 'number') out.verification_level = Math.min(3, body.verification_level);
  if (typeof body.system_channel_flags === 'number') out.system_channel_flags = body.system_channel_flags & 1;
  if (typeof out.afk_timeout === 'number') out.afk_timeout = Math.max(60, Math.min(3600, out.afk_timeout));
  return out;
}

/** A channel's settings: an empty topic takes it away, which Fluxer writes as null. */
const channelBody = (body: Json): Json => (body.topic === '' ? { ...body, topic: null } : body);

interface Route {
  method: Method;
  path: RegExp;
  run(params: string[], req: InternalRequest): Promise<unknown>;
}

export function connectRest(rest: REST, hooks: RestHooks): Api {
  const send = rest.request.bind(rest);

  const call = async (req: InternalRequest): Promise<unknown> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await send(req);
      } catch (err) {
        if (!(err instanceof DiscordAPIError) || err.status !== 423 || attempt >= LOCK_TRIES) throw translateError(err);
        await sleep(1000 * 2 ** (attempt - 1));
      }
    }
  };
  const ask = (method: Method, fullRoute: string, options: CallOptions = {}) => call({ method, fullRoute, ...options } as InternalRequest);

  /** The messages on their way, by channel: somebody can read one, and answer it, before Fluxer has confirmed it here. */
  const underway = new Map<string, Set<Promise<Json>>>();
  function onTheWay(channelId: string, sending: Promise<Json>): Promise<Json> {
    const list = underway.get(channelId) ?? new Set();
    underway.set(channelId, list.add(sending));
    const done = () => {
      list.delete(sending);
      if (!list.size) underway.delete(channelId);
    };
    sending.then(done, done);
    return sending;
  }

  async function createMessage(channelId: string, req: InternalRequest, owner: Owner | null = null): Promise<Json> {
    const body = plain(req.body);
    const { body: out, controls } = hooks.outgoing(channelId, null, body);
    const reference = out.message_reference as Json | undefined;
    const optional = reference?.fail_if_not_exists === false;
    if (reference) delete reference.fail_if_not_exists;
    const payload = withFiles(out, req.files?.length ? body.attachments : undefined, req.files);
    let message: Json;
    try {
      message = (await call({ ...req, body: payload })) as Json;
    } catch (err) {
      // The message it answers was deleted: Discord then sends it as a plain message when the sender asked for that.
      if (!reference || !optional || !['UNKNOWN_MESSAGE', 'CANNOT_REPLY_TO_SYSTEM_MESSAGE'].includes(fluxerCode(err) ?? '')) throw err;
      const { message_reference: _gone, ...without } = payload;
      message = (await call({ ...req, body: without })) as Json;
    }
    if (controls?.items.length) hooks.sent(message, controls, owner);
    return message;
  }

  async function editMessage(channelId: string, messageId: string, req: InternalRequest): Promise<Json> {
    const body = plain(req.body);
    const { body: out, controls } = hooks.outgoing(channelId, messageId, body);
    const message = (await call({ ...req, body: withFiles(out, body.attachments, req.files) })) as Json;
    if (controls) hooks.sent(message, controls, null);
    return message;
  }

  const channelsOf = async (guildId: string) => (await ask('GET', `/guilds/${guildId}/channels`)) as (Json & OrderedChannel)[];

  async function moveChannels(guildId: string, reason: string | undefined, positions: (channels: OrderedChannel[]) => ChannelPosition[]): Promise<void> {
    const channels = await channelsOf(guildId);
    const moves = channelMoves(channels, positions(channels));
    if (moves.length) await ask('PATCH', `/guilds/${guildId}/channels`, { body: moves, ...(reason ? { reason } : {}) });
  }

  const listRoles = async (guildId: string) => (await ask('GET', `/guilds/${guildId}/roles`)) as (Json & { id: string; position: number })[];

  const routes: Route[] = [
    // --- messages ---
    { method: 'POST', path: /^\/channels\/(\d+)\/messages$/, run: ([channel], req) => onTheWay(channel!, createMessage(channel!, req)) },
    { method: 'PATCH', path: /^\/channels\/(\d+)\/messages\/(\d+)$/, run: ([channel, message], req) => onTheWay(channel!, editMessage(channel!, message!, req)) },
    { method: 'PUT', path: /^\/channels\/(\d+)\/messages\/pins\/(\d+)$/, run: ([channel, message], req) => call({ ...req, fullRoute: `/channels/${channel}/pins/${message}` }) },
    { method: 'DELETE', path: /^\/channels\/(\d+)\/messages\/pins\/(\d+)$/, run: ([channel, message], req) => call({ ...req, fullRoute: `/channels/${channel}/pins/${message}` }) },
    {
      method: 'POST',
      path: /^\/webhooks\/\d+\/[^/]+$/,
      run: (_, req) => {
        const body = plain(req.body);
        return call({ ...req, body: withFiles(hooks.outgoing(null, null, body).body, req.files?.length ? body.attachments : undefined, req.files) });
      },
    },
    // --- channels ---
    { method: 'GET', path: /^\/guilds\/(\d+)\/channels$/, run: async ([guild]) => (await channelsOf(guild!)).filter((c) => !FOREIGN_CHANNELS.has(c.type)) },
    {
      method: 'POST',
      path: /^\/guilds\/(\d+)\/channels$/,
      run: async ([guild], req) => {
        const { position, lock_permissions: _lock, ...body } = channelBody(plain(req.body));
        if (isList(body.permission_overwrites)) body.permission_overwrites = hooks.place.inNewChannel(guild!, (body.parent_id as string | null | undefined) ?? null, body.permission_overwrites);
        const made = (await call({ ...req, body })) as Json;
        // A new channel goes to the end of its category; where it was asked for, it is moved in a second step.
        if (typeof position === 'number') await moveChannels(guild!, req.reason, (channels) => positionsFor(channels, String(made.id), position));
        return made;
      },
    },
    {
      method: 'PATCH',
      path: /^\/guilds\/(\d+)\/channels$/,
      run: ([guild], req) => {
        const body = JSON.parse(JSON.stringify(req.body)) as ChannelPosition[];
        // A restored backup says itself what goes after what (backup/restore.ts).
        return body.some((p) => 'preceding_sibling_id' in p) ? call({ ...req, body }) : moveChannels(guild!, req.reason, () => body);
      },
    },
    {
      method: 'PATCH',
      path: /^\/channels\/(\d+)$/,
      run: ([channel], req) => {
        const { position: _position, lock_permissions: _lock, ...body } = channelBody(plain(req.body));
        if (isList(body.permission_overwrites)) body.permission_overwrites = hooks.place.inChannel(channel!, body.permission_overwrites);
        return call({ ...req, body });
      },
    },
    {
      method: 'PUT',
      path: /^\/channels\/(\d+)\/permissions\/(\d+)$/,
      run: async ([channel, target], req) => {
        const own = hooks.place.before(channel!, target!, plain(req.body));
        if (own) await ask('PUT', `/channels/${channel}/permissions/${own.id}`, { body: own, ...(req.reason ? { reason: req.reason } : {}) });
        return call(req);
      },
    },
    // --- roles ---
    { method: 'GET', path: /^\/guilds\/(\d+)\/roles$/, run: async ([guild]) => (await listRoles(guild!)).map(withColours) },
    {
      method: 'GET',
      path: /^\/guilds\/(\d+)\/roles\/(\d+)$/,
      run: async ([guild, id], req) => {
        const role = (await listRoles(guild!)).find((r) => r.id === id);
        if (!role) throw new DiscordAPIError({ code: 10011, message: 'Unknown Role' }, 10011, 404, 'GET', req.fullRoute, {});
        return withColours(role);
      },
    },
    {
      method: 'POST',
      path: /^\/guilds\/(\d+)\/roles$/,
      run: async ([guild], req) => {
        const { hoist, mentionable, ...body } = roleBody(plain(req.body));
        const made = (await call({ ...req, body: { ...body, name: body.name || 'new role' } })) as Json;
        // These two can't be given when a role is made.
        if (!hoist && !mentionable) return withColours(made);
        const after = { ...(hoist ? { hoist } : {}), ...(mentionable ? { mentionable } : {}) };
        return withColours((await ask('PATCH', `/guilds/${guild}/roles/${String(made.id)}`, { body: after, ...(req.reason ? { reason: req.reason } : {}) })) as Json);
      },
    },
    { method: 'PATCH', path: /^\/guilds\/(\d+)\/roles\/(\d+)$/, run: async (_, req) => withColours((await call({ ...req, body: roleBody(plain(req.body)) })) as Json) },
    {
      method: 'PATCH',
      path: /^\/guilds\/(\d+)\/roles$/,
      run: async ([guild], req) => {
        const asked = JSON.parse(JSON.stringify(req.body)) as RolePosition[];
        const body = rolePositions(await listRoles(guild!), asked, guild!, await hooks.ownRoles(guild!));
        return body.length ? call({ ...req, body }) : undefined;
      },
    },
    // --- members and the server ---
    {
      method: 'PATCH',
      path: /^\/guilds\/(\d+)\/members\/(\d+)$/,
      run: ([guild], req) => {
        // discord.js sends its own spelling of the time-out along with the real one, and @everyone in a member's list of roles.
        const { communicationDisabledUntil: _spelling, ...body } = plain(req.body);
        if (Array.isArray(body.roles)) body.roles = body.roles.filter((r: unknown) => r !== guild);
        return call({ ...req, body });
      },
    },
    { method: 'PATCH', path: /^\/guilds\/(\d+)$/, run: (_, req) => call({ ...req, body: guildBody(plain(req.body)) }) },
  ];

  rest.request = async (asked: InternalRequest): Promise<unknown> => {
    // discord.js escapes the "@" of "@me" and "@original", and then Fluxer (and interactions.ts) would take it for somebody's ID.
    const req = asked.fullRoute.includes('%40') ? { ...asked, fullRoute: asked.fullRoute.replaceAll('%40', '@') as InternalRequest['fullRoute'] } : asked;
    const answered = hooks.interaction(req);
    if (answered) return answered;
    for (const route of routes) {
      if (route.method !== req.method) continue;
      const params = route.path.exec(req.fullRoute);
      if (params) return route.run(params.slice(1), req);
    }
    return call(req);
  };

  return {
    call: async <T>(method: Method, route: string, options?: CallOptions) => (await ask(method, route, options)) as T,
    send: (channelId, body, files, owner) => onTheWay(channelId, createMessage(channelId, { method: 'POST', fullRoute: `/channels/${channelId}/messages`, body, ...(files?.length ? { files } : {}) } as InternalRequest, owner ?? null)),
    edit: (channelId, messageId, body, files) => onTheWay(channelId, editMessage(channelId, messageId, { method: 'PATCH', fullRoute: `/channels/${channelId}/messages/${messageId}`, body, ...(files?.length ? { files } : {}) } as InternalRequest)),
    settled: async (channelId) => {
      const waiting = underway.get(channelId);
      if (waiting) await withTimeout(Promise.allSettled(waiting), SETTLE_MS, () => new Error('a message is still on its way')).catch(() => {});
    },
  };
}
