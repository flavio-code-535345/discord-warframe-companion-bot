import { appendFileSync } from 'node:fs';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AuditLogEvent as Audit, ChannelType as Kind, PermissionFlagsBits as P, SnowflakeUtil } from 'discord.js';
import { type WebSocket, WebSocketServer } from 'ws';
import { declaredSize } from '../../src/imaging/size.js';

/**
 * A small Fluxer for the tests: its HTTP API and its gateway as the documentation describes them, with one server in memory. It is strict
 * where Ordis could go wrong: a field Fluxer doesn't know, a rule for mentions it refuses, or a permission the bot lacks is answered with
 * the error the real service gives. The helpers at the end are what people do in the app. Nothing leaves the machine.
 *
 * `FLUXER_REQUEST_LOG=<file>` writes every request with its answer to a file, to compare them with Fluxer's OpenAPI document.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = Record<string, any>;

export interface User {
  id: string;
  username: string;
  discriminator: string;
  global_name: string | null;
  avatar: string | null;
  avatar_color: number | null;
  flags: number;
  bot?: boolean;
}

export interface Member {
  user: User;
  nick: string | null;
  avatar: string | null;
  banner: null;
  accent_color: null;
  roles: string[];
  joined_at: string;
  mute: boolean;
  deaf: boolean;
  communication_disabled_until: string | null;
}

export interface Role {
  id: string;
  name: string;
  color: number;
  position: number;
  hoist_position: null;
  permissions: string;
  hoist: boolean;
  mentionable: boolean;
  icon: null;
  unicode_emoji: null;
  managed: boolean;
  tags?: { bot_id?: string };
}

export interface Overwrite {
  id: string;
  type: 0 | 1;
  allow: string;
  deny: string;
}

export interface Channel extends Json {
  id: string;
  type: number;
  name?: string;
  parent_id?: string | null;
  position?: number;
  topic?: string | null;
  permission_overwrites?: Overwrite[];
  recipients?: User[];
}

export interface Message extends Json {
  id: string;
  channel_id: string;
  author: User;
  content: string;
  embeds: Json[];
  attachments: Json[];
  type: number;
  pinned: boolean;
}

export interface Request {
  method: string;
  path: string;
  query: Record<string, string>;
  body: Json | null;
  files: { name: string; size: number }[];
  reason: string | null;
  status: number;
  answer: unknown;
}

interface Call extends Omit<Request, 'status' | 'answer' | 'files'> {
  /** The Authorization header: the bot's token, or that of a person who logged in on the panel. */
  auth: string;
  /** The query with its repeated parameters (`query` keeps the last of each). */
  search: URLSearchParams;
  files: Upload[];
  params: string[];
}

interface Upload {
  name: string;
  size: number;
  bytes: Buffer;
}

/** What `GET /users/@me` tells an account about itself, the bot or a person logged in on the panel (no email without the scope for it). */
const ownProfile = (user: User): Json => ({
  ...user,
  is_staff: false,
  acls: [],
  traits: [],
  email: null,
  verified: false,
  has_verified_phone: false,
  mfa_enabled: false,
  bio: null,
  pronouns: null,
  accent_color: null,
  banner: null,
  banner_color: null,
  premium_type: null,
  premium_since: null,
  premium_until: null,
  premium_will_cancel: false,
  premium_billing_cycle: null,
  premium_lifetime_sequence: null,
  premium_grace_ends_at: null,
  premium_discriminator: false,
  hidden_profile_badges: [],
  premium_badge_hidden: false,
  premium_badge_masked: false,
  premium_badge_timestamp_hidden: false,
  premium_badge_sequence_hidden: false,
  premium_purchase_disabled: false,
  premium_enabled_override: false,
  premium_perks_disabled: false,
  password_last_changed_at: null,
  last_voice_activity_sharing_change_at: null,
  required_actions: [],
  nsfw_allowed: false,
  has_dismissed_premium_onboarding: false,
  has_ever_purchased: false,
  has_unread_gift_inventory: false,
  unread_gift_inventory_count: 0,
  pending_bulk_message_deletion: null,
  terms_agreed_at: null,
  privacy_agreed_at: null,
});

/** An answer of Fluxer that says no. */
class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly errors?: { path: string; code: string; message: string }[],
    readonly extra: Json = {},
  ) {
    super(code);
  }
}

const badForm = (path: string, code: string, message = code): Refused => new Refused(400, 'INVALID_FORM_BODY', [{ path, code, message }]);
const forbidden = () => new Refused(403, 'MISSING_PERMISSIONS');

/** Who is in a channel may only be hidden by a client that says it knows this permission; from others Fluxer keeps what is stored. */
const VIEW_CHANNEL_MEMBERS = 1n << 54n;
/** The region of a call, who is in a channel, leading a stage, seeing votes: these four Discord doesn't have. */
const EVERYTHING = Object.values(P).reduce((all, bit) => all | bit, 0n) | (1n << 53n) | VIEW_CHANNEL_MEMBERS | (1n << 55n) | (1n << 56n);
/** Permissions that mean nothing to Fluxer are dropped from what is written. */
const NOT_ON_FLUXER = [P.ViewGuildInsights, P.UseApplicationCommands, P.ManageEvents, P.UseEmbeddedActivities, P.ViewCreatorMonetizationAnalytics, P.UseSoundboard, P.CreateEvents, P.UseExternalSounds, P.SendVoiceMessages, 1n << 48n, P.UseExternalApps].reduce((a, b) => a | b, 0n);
const known = (mask: bigint): bigint => mask & EVERYTHING & ~NOT_ON_FLUXER;
export const MEMBER_PERMISSIONS = P.ViewChannel | P.SendMessages | P.SendMessagesInThreads | P.EmbedLinks | P.AttachFiles | P.ReadMessageHistory | P.AddReactions | P.UseExternalEmojis | P.Connect | P.Speak | P.Stream | P.UseVAD | P.ChangeNickname;

const isVoice = (c: { type: number }): boolean => c.type === Kind.GuildVoice || c.type === Kind.GuildStageVoice;
const isCategory = (c: { type: number }): boolean => c.type === Kind.GuildCategory;
const textNamed = (type: number): boolean => [Kind.GuildText, Kind.GuildAnnouncement, Kind.GuildForum, Kind.GuildMedia].includes(type);
const id = (): string => SnowflakeUtil.generate().toString();
const older = (a: string, b: string): number => (BigInt(a) < BigInt(b) ? -1 : a === b ? 0 : 1);
const iso = (ms = Date.now()): string => new Date(ms).toISOString();
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\u{FE0F}?\u{20E3})/u;
/** A picture of one dot, for everything that is asked for as a picture. */
const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** Refuses what Fluxer has no field for: what reaches this server must be written for Fluxer. */
function only(body: Json, fields: string, where: string): void {
  const allowed = new Set(fields.split(' '));
  for (const key of Object.keys(body)) if (!allowed.has(key)) throw badForm(key, 'UNKNOWN_FIELD', `${where} has no field "${key}"`);
}

const range = (path: string, v: unknown, min: number, max: number): void => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw badForm(path, 'NUMBER_OUT_OF_RANGE', `${path} must be between ${min} and ${max}, and is ${String(v)}`);
};
const length = (path: string, v: unknown, min: number, max: number): void => {
  if (typeof v !== 'string' || v.length < min || v.length > max) throw badForm(path, 'STRING_LENGTH_INVALID', `${path} must have ${min} to ${max} characters, and is ${typeof v === 'string' ? v.length : String(v)}`);
};

/** An embed as Fluxer gives it back: every field says whether it stands beside others, and pictures carry their marks. */
const shownEmbed = (e: Json): Json => ({
  type: 'rich',
  ...e,
  ...(e.fields ? { fields: (e.fields as Json[]).map((f) => ({ ...f, inline: Boolean(f.inline) })) } : {}),
  ...Object.fromEntries(['image', 'thumbnail'].filter((k) => e[k]).map((k) => [k, { ...e[k], flags: 0 }])),
});

/** The embeds of a message by the rules of the documentation. */
function checkEmbeds(embeds: Json[]): void {
  if (!Array.isArray(embeds) || embeds.length > 10) throw badForm('embeds', 'TOO_MANY_EMBEDS');
  let total = 0;
  embeds.forEach((e, i) => {
    const at = `embeds.${i}`;
    only(e, 'title description url color timestamp footer image thumbnail author fields', at);
    if (e.title !== undefined) length(`${at}.title`, e.title, 0, 256);
    if (e.description !== undefined) length(`${at}.description`, e.description, 0, 4096);
    if (e.color !== undefined) range(`${at}.color`, e.color, 0, 0xffffff);
    if (e.footer) {
      only(e.footer, 'text icon_url', `${at}.footer`);
      length(`${at}.footer.text`, e.footer.text, 1, 2048);
    }
    if (e.author) {
      only(e.author, 'name url icon_url', `${at}.author`);
      length(`${at}.author.name`, e.author.name, 1, 256);
    }
    for (const key of ['image', 'thumbnail']) {
      if (!e[key]) continue;
      only(e[key], 'url description', `${at}.${key}`);
      if (!/^(https?|attachment):\/\//.test(e[key].url)) throw badForm(`${at}.${key}.url`, 'INVALID_URL');
    }
    for (const url of [e.url, e.author?.url, e.author?.icon_url, e.footer?.icon_url]) if (url !== undefined && !/^https?:\/\//.test(url)) throw badForm(`${at}.url`, 'INVALID_URL', `not an address: ${String(url)}`);
    if ((e.fields?.length ?? 0) > 25) throw badForm(`${at}.fields`, 'TOO_MANY_EMBED_FIELDS');
    (e.fields ?? []).forEach((f: Json, k: number) => {
      only(f, 'name value inline', `${at}.fields.${k}`);
      length(`${at}.fields.${k}.name`, f.name, 1, 256);
      length(`${at}.fields.${k}.value`, f.value, 1, 1024);
      total += f.name.length + f.value.length;
    });
    total += (e.title?.length ?? 0) + (e.description?.length ?? 0) + (e.footer?.text.length ?? 0) + (e.author?.name.length ?? 0);
    if (!e.title && !e.description && !e.image && !e.thumbnail && !e.author && !e.footer && !e.fields?.length) throw badForm(at, 'EMPTY_EMBED');
  });
  if (total > 6000) throw badForm('embeds', 'EMBED_TOTAL_TOO_LONG', `the embeds have ${total} characters together, and 6000 fit`);
}

function checkMentions(m: Json | null | undefined): void {
  if (!m) return;
  only(m, 'parse users roles replied_user', 'allowed_mentions');
  if (m.parse && (m.users?.length || m.roles?.length)) throw badForm('allowed_mentions', 'PARSE_AND_IDS', '"parse" can\'t be combined with "users" or "roles"');
  for (const p of m.parse ?? []) if (!['users', 'roles', 'everyone'].includes(p)) throw badForm('allowed_mentions.parse', 'INVALID_PARSE');
  if ((m.users?.length ?? 0) > 100 || (m.roles?.length ?? 0) > 100) throw badForm('allowed_mentions', 'TOO_MANY_IDS');
}

export interface ServerOptions {
  /** What the role of the bot allows; everything Fluxer knows when it isn't given. */
  permissions?: bigint;
  /** False: nobody has invited the bot yet (`invite()` does). */
  invited?: boolean;
}

/** What Fluxer gives every new community; all but the last can't be switched off by its staff. */
export const COMMUNITY_FEATURES = ['ANIMATED_ICON', 'ANIMATED_BANNER', 'BANNER', 'INVITE_SPLASH', 'VISITS_ENABLED'];

/** Some of Fluxer's limits as its admin API describes them (fluxer-constants' LimitConfigMetadata): real names, labels, units and ranges. */
const LIMIT_METADATA: Record<string, Json> = {
  max_attachments_per_message: { key: 'max_attachments_per_message', label: 'Max Attachments per Message', description: 'Maximum number of attachments per message.', category: 'files', scope: 'both', isToggle: false, unit: 'count' },
  max_attachment_file_size: { key: 'max_attachment_file_size', label: 'Max Attachment File Size', description: 'Maximum size of each attachment file.', category: 'files', scope: 'both', isToggle: false, unit: 'bytes' },
  max_bot_attachment_file_size: { key: 'max_bot_attachment_file_size', label: 'Max Bot Attachment File Size', description: 'Maximum size of each attachment file of a bot.', category: 'files', scope: 'both', isToggle: false, unit: 'bytes', min: 0 },
  max_message_length: { key: 'max_message_length', label: 'Max Message Length', description: 'Maximum length of a message.', category: 'messages', scope: 'user', isToggle: false, unit: 'count' },
  max_screen_share_resolution: { key: 'max_screen_share_resolution', label: 'Max Screen Share Resolution', description: 'Highest screen share resolution.', category: 'media', scope: 'user', isToggle: false, unit: 'count', min: 720, max: 2160 },
  feature_higher_video_quality: { key: 'feature_higher_video_quality', label: 'Higher Video Quality', description: 'Access to higher video streaming quality', category: 'features', scope: 'user', isToggle: true },
};
/** Their values in the premium model "everyone", where one rule is for everyone. */
const LIMIT_DEFAULTS: Record<string, number> = {
  max_attachments_per_message: 10, max_attachment_file_size: 500 * 1024 * 1024, max_bot_attachment_file_size: 50 * 1024 * 1024, max_message_length: 4000, max_screen_share_resolution: 720, feature_higher_video_quality: 1,
};

/**
 * What the instance's admin API works on (the one its admin panel uses, reached with an admin key): the keys with their permissions,
 * the settings, the limits, the badges, the sign-ups that wait for approval, the decisions about them and the reports. The routes were
 * read in Fluxer's source, since its public API document leaves them out.
 */
export interface AdminState {
  keys: Map<string, Set<string>>;
  config: Json;
  /** The limits (Limit Config in the admin panel): rules with a number for each limit, always sent back as the whole list. */
  limits: { traitDefinitions: string[]; rules: { id: string; filters?: Json; limits: Record<string, number> }[] };
  /** The traits of people, by user ID (a limit rule can be for the people with a trait). */
  traits: Map<string, string[]>;
  /** The badges of the instance in the order they are shown, and the IDs of the ones people wear, by user ID (at most `maxWorn` each). */
  badges: Json[];
  worn: Map<string, string[]>;
  maxWorn: number;
  signups: Json[];
  decisions: { userId: string; status: string }[];
  reports: Json[];
}

export class FluxerServer {
  readonly guildId = id();
  readonly users = new Map<string, User>();
  readonly members = new Map<string, Member>();
  readonly roles = new Map<string, Role>();
  /** The channels of the server, and the private conversations of the bot. */
  readonly channels = new Map<string, Channel>();
  /** The messages of every channel, oldest first. */
  readonly messages = new Map<string, Message[]>();
  readonly reactions = new Map<string, { emoji: { id?: string; name: string; animated?: boolean }; users: string[] }[]>();
  readonly emojis = new Map<string, { id: string; name: string; animated: boolean; nsfw: boolean; user: User }>();
  /** What the attached files hold, as long as their message is there. */
  readonly files = new Map<string, Buffer>();
  readonly bans = new Map<string, { reason: string | null; expires_at: null; banned_at: string; moderator_id: string }>();
  readonly webhooks = new Map<string, Json>();
  readonly voice = new Map<string, Json>();
  readonly audit: Json[] = [];
  readonly requests: Request[] = [];
  /** People whose settings let nobody they don't know write to them. */
  readonly closedDms = new Set<string>();
  /** Answers the next requests that match with this instead: a rate limit, a lock, an outage. */
  readonly troubles: { method: string; path: RegExp; status: number; code: string; times: number; headers?: Record<string, string>; body?: Json }[] = [];
  /** Answers these requests this much later than what they do can be seen: people read a message before the bot knows it is there. */
  lag: { method: string; path: RegExp; ms: number } | null = null;
  readonly presences: Json[] = [];
  readonly admin: AdminState;
  guild: Json;
  readonly bot: User;
  readonly owner: User;
  readonly token: string;
  readonly clientSecret = 'client-secret';
  /** Where the page a person logs in on may send them back to, as registered for the application. */
  readonly redirects: string[] = [];
  /** Codes and access tokens of people who approved the application, once each. */
  private readonly grants = new Map<string, { user: User; redirect: string }>();
  url = '';

  private readonly http: Server;
  private readonly ws: WebSocketServer;
  private readonly sockets = new Map<WebSocket, { ready: boolean }>();
  private sessionId = '';
  private seq = 0;
  private readonly sent: Json[] = [];
  /** Whether the request that is being answered declared the permission to see who is in a channel. */
  private declared = false;
  /** When the bot last asked the gateway for the whole member list. */
  private listedAt = 0;
  private readonly routes: { method: string; path: RegExp; open: boolean; run: (c: Call) => unknown }[] = [];

  constructor(options: ServerOptions = {}) {
    this.guild = {
      id: this.guildId, name: 'The Rats Den 69', icon: null, banner: null, banner_width: null, banner_height: null, splash: null, splash_width: null, splash_height: null, splash_card_alignment: 0, embed_splash: null, embed_splash_width: null, embed_splash_height: null,
      vanity_url_code: null, owner_id: '', system_channel_id: null, system_channel_flags: 0, rules_channel_id: null, afk_channel_id: null, afk_timeout: 300, max_stage_video_channel_users: 300, features: [...COMMUNITY_FEATURES], badge_ids: [], verification_level: 1, mfa_level: 0, nsfw_level: 0, nsfw: false,
      content_warning_level: 0, content_warning_text: null, explicit_content_filter: 0, default_message_notifications: 1, disabled_operations: 0, message_history_cutoff: null, self_assignable_role_sections: [],
    };
    this.addRole('@everyone', { id: this.guildId, position: 0, permissions: MEMBER_PERMISSIONS });
    this.owner = this.addMember('kira', { nick: 'Kira' });
    this.guild.owner_id = this.owner.id;
    this.bot = this.addUser('CephalonOrdis', { bot: true });
    this.token = `${this.bot.id}.secret`;
    if (options.invited !== false) this.letIn(options.permissions);
    this.defineRoutes();
    this.admin = {
      keys: new Map(), config: this.instanceConfig(), limits: { traitDefinitions: [], rules: [{ id: 'default', limits: { ...LIMIT_DEFAULTS } }] }, traits: new Map(), badges: [], worn: new Map(), maxWorn: 100, signups: [],
      decisions: [], reports: [],
    };
    this.defineAdminRoutes();
    this.http = createServer((req, res) => void this.answer(req, res));
    // The gateway sits at a path, as on a self-hosted instance (wss://<host>/gateway): a client that drops the path is refused.
    this.ws = new WebSocketServer({ server: this.http, path: '/gateway' });
    this.ws.on('connection', (socket, req) => this.connected(socket, req));
  }

  private letIn(permissions = known(EVERYTHING)): void {
    const role = this.addRole('Cephalon Ordis', { permissions, managed: true, tags: { bot_id: this.bot.id } });
    this.members.set(this.bot.id, this.member(this.bot, { roles: [role.id] }));
  }

  /** Somebody follows the link that invites the bot. */
  invite(permissions?: bigint): void {
    this.letIn(permissions);
    this.dispatch('GUILD_CREATE', this.guildReady(false));
  }

  /** Somebody opens the page the panel sent them to and approves it. Returns the address they are sent back to. */
  approve(address: string, user: User): string {
    const url = new URL(address);
    const ask = Object.fromEntries(url.searchParams);
    if (url.origin !== this.url || url.pathname !== '/api/v1/oauth2/authorize') throw new Error(`not the login page: ${address}`);
    if (ask.response_type !== 'code' || ask.client_id !== this.bot.id || ask.scope !== 'identify' || !ask.redirect_uri || !this.redirects.includes(ask.redirect_uri)) throw new Error(`the login page refuses: ${address}`);
    const code = `code-${id()}`;
    this.grants.set(code, { user, redirect: ask.redirect_uri });
    return `${ask.redirect_uri}?${new URLSearchParams({ code, ...(ask.state ? { state: ask.state } : {}) })}`;
  }

  static async start(options: ServerOptions = {}): Promise<FluxerServer> {
    const server = new FluxerServer(options);
    await new Promise<void>((resolve) => server.http.listen(0, '127.0.0.1', resolve));
    server.url = `http://127.0.0.1:${(server.http.address() as AddressInfo).port}`;
    return server;
  }

  async close(): Promise<void> {
    for (const socket of this.sockets.keys()) socket.terminate();
    this.ws.close();
    this.http.closeAllConnections();
    await new Promise<void>((resolve) => this.http.close(() => resolve()));
  }

  /** Where the gateway is reached. */
  get gateway(): string {
    return `${this.url.replace('http', 'ws')}/gateway`;
  }

  /** The instance's own list of addresses, at /.well-known/fluxer. */
  get wellKnown(): Json {
    return {
      api_code_version: 1,
      endpoints: { api: `${this.url}/api`, api_client: `${this.url}/api`, api_public: `${this.url}/api`, gateway: this.gateway, media: `${this.url}/media`, static_cdn: `${this.url}/static`, webapp: 'https://fluxer.example', invite: 'https://fluxer.example' },
      features: { self_hosted: true },
    };
  }

  // --- what is in the server ---

  addUser(username: string, extra: Partial<User> = {}): User {
    const user: User = { id: id(), username, discriminator: '0001', global_name: null, avatar: null, avatar_color: null, flags: 0, ...extra };
    this.users.set(user.id, user);
    return user;
  }

  /** An admin key made in the admin panel, with these permissions. */
  addAdminKey(...acls: string[]): string {
    const key = `fa_${id()}`;
    this.admin.keys.set(key, new Set(acls));
    return key;
  }

  /** An admin makes a badge for profiles in the admin panel. */
  addBadge(name: string, extra: Json = {}): Json {
    const last = this.admin.badges.at(-1);
    const badge: Json = { id: id(), type: 'user', position: String(BigInt(last?.position ?? 0) + (1n << 32n)), name, description: null, asset_url: `${this.url}/media/custom-badges/${id()}.webp`, href: null, ...extra };
    this.admin.badges.push(badge);
    return badge;
  }

  /** An admin deletes a badge there. As in Fluxer, its ID stays in the lists of the people who wear it. */
  deleteBadge(name: string): void {
    this.admin.badges = this.admin.badges.filter((b) => b.name !== name);
  }

  /** Somebody signs up while new accounts need approval: the account waits. */
  addSignup(username: string, extra: Partial<User> = {}): User {
    const user = this.addUser(username, extra);
    this.admin.signups.push({
      user_id: user.id, username: user.username, discriminator: Number(user.discriminator), global_name: user.global_name, email: `${username}@mail.example`, requested_at: iso(),
      registration_url_id: null, client_ip: '203.0.113.7', invite_code: null,
    });
    return user;
  }

  /** The owner reports a message `about` wrote in a channel (status 0: waiting, 1: resolved; type 0: about a message). */
  addReport(about: User, channel: Channel, extra: Json = {}): Json {
    const tag = (u: User) => `${u.username}#${u.discriminator}`;
    const report: Json = {
      report_id: id(), reporter_id: this.owner.id, reporter_tag: tag(this.owner), reporter_username: this.owner.username, reporter_global_name: null, reporter_discriminator: this.owner.discriminator,
      reporter_email: 'kira@mail.example', reporter_full_legal_name: 'Kira Example', reporter_country_of_residence: 'DE', reported_at: iso(), status: 0, report_type: 0,
      category: 'spam', additional_info: 'Posts the same link in every channel', reported_user_id: about.id, reported_user_tag: tag(about), reported_user_username: about.username,
      reported_user_global_name: about.global_name, reported_user_discriminator: about.discriminator, reported_user_avatar_hash: null, reported_guild_id: this.guildId,
      reported_guild_name: this.guild.name, reported_guild_icon_hash: null, reported_message_id: id(), reported_channel_id: channel.id, reported_channel_name: channel.name ?? null,
      resolved_at: null, resolved_by_admin_id: null, public_comment: null, reporter_outcome: null, ...extra,
    };
    this.admin.reports.push(report);
    return report;
  }

  private member(user: User, extra: Partial<Member> = {}): Member {
    return { user, nick: null, avatar: null, banner: null, accent_color: null, roles: [], joined_at: iso(), mute: false, deaf: false, communication_disabled_until: null, ...extra };
  }

  /** Someone who is in the server. */
  addMember(username: string, extra: Partial<Omit<Member, 'user'>> & { user?: Partial<User> } = {}): User {
    const { user: about, ...rest } = extra;
    const user = this.addUser(username, about);
    this.members.set(user.id, this.member(user, rest));
    this.dispatch('GUILD_MEMBER_ADD', { guild_id: this.guildId, ...this.members.get(user.id) });
    return user;
  }

  addRole(name: string, extra: { id?: string; permissions?: bigint; position?: number; managed?: boolean; tags?: Role['tags']; color?: number; hoist?: boolean; mentionable?: boolean } = {}): Role {
    const { permissions = 0n, ...rest } = extra;
    const role: Role = { id: id(), name, color: 0, position: 1 + Math.max(-1, ...[...this.roles.values()].map((r) => r.position)), hoist_position: null, permissions: permissions.toString(), hoist: false, mentionable: false, icon: null, unicode_emoji: null, managed: false, ...rest };
    this.roles.set(role.id, role);
    this.dispatch('GUILD_ROLE_CREATE', { guild_id: this.guildId, role });
    return role;
  }

  /** An admin gives a member exactly these roles, in the app. */
  setRoles(userId: string, roleIds: string[]): void {
    this.setMember(userId, { roles: [...roleIds] });
  }

  /** An admin changes what a role may do, in the app (the server's ID is @everyone). */
  setRolePermissions(roleId: string, permissions: bigint): Role {
    const role = this.roles.get(roleId)!;
    role.permissions = permissions.toString();
    this.dispatch('GUILD_ROLE_UPDATE', { guild_id: this.guildId, role });
    return role;
  }

  addChannel(name: string, extra: Partial<Channel> = {}): Channel {
    const type = extra.type ?? Kind.GuildText;
    const c: Channel = {
      id: id(), guild_id: this.guildId, type, name, topic: null, position: 0, parent_id: null, permission_overwrites: [], nsfw: false, nsfw_override: null, content_warning_level: 0, content_warning_text: null, rate_limit_per_user: 0, last_message_id: null, last_pin_timestamp: null,
      ...(isVoice({ type }) ? { bitrate: 64_000, user_limit: 0, voice_connection_limit: 5, rtc_region: null } : {}),
      ...extra,
    };
    c.position = extra.position ?? this.nextPosition(type, c.parent_id ?? null);
    this.channels.set(c.id, c);
    this.dispatch('CHANNEL_CREATE', c, c.id);
    return c;
  }

  /** An emoji of the server. */
  addEmoji(name: string, animated = false): { id: string; name: string; animated: boolean } {
    const e = { id: id(), name, animated, nsfw: false, user: this.owner };
    this.emojis.set(e.id, e);
    return e;
  }

  /** The private conversation of the bot with somebody. */
  dmOf(user: User): Channel {
    const there = [...this.channels.values()].find((c) => c.type === Kind.DM && c.recipients![0]!.id === user.id);
    if (there) return there;
    const c: Channel = { id: id(), type: Kind.DM, recipients: [user], last_message_id: null, last_pin_timestamp: null };
    this.channels.set(c.id, c);
    return c;
  }

  of(channel: Channel | string): Message[] {
    return this.messages.get(typeof channel === 'string' ? channel : channel.id) ?? [];
  }

  private guildChannels = (): Channel[] => [...this.channels.values()].filter((c) => c.guild_id);
  private everyone = (): Role => this.roles.get(this.guildId)!;

  // --- permissions ---

  permissions(userId: string, channelId?: string): bigint {
    if (userId === this.guild.owner_id) return known(EVERYTHING);
    const member = this.members.get(userId);
    if (!member) return 0n;
    const roles = member.roles.map((r) => this.roles.get(r)!).filter(Boolean);
    const base = roles.reduce((all, r) => all | BigInt(r.permissions), BigInt(this.everyone().permissions));
    if (base & P.Administrator) return known(EVERYTHING);
    const overwrites = (channelId ? this.channels.get(channelId)?.permission_overwrites : undefined) ?? [];
    let can = base;
    const apply = (list: Overwrite[]) => {
      can &= ~list.reduce((all, o) => all | BigInt(o.deny), 0n);
      can |= list.reduce((all, o) => all | BigInt(o.allow), 0n);
    };
    apply(overwrites.filter((o) => o.id === this.guildId));
    apply(overwrites.filter((o) => o.type === 0 && o.id !== this.guildId && member.roles.includes(o.id)));
    apply(overwrites.filter((o) => o.type === 1 && o.id === userId));
    return can;
  }

  private can = (bit: bigint, channelId?: string): boolean => (this.permissions(this.bot.id, channelId) & bit) === bit;
  private need = (bit: bigint, channelId?: string): void => {
    if (!this.can(bit, channelId)) throw forbidden();
  };

  /** Of two roles the higher one; with the same number, the older one. */
  private above = (a: Role, b: Role): boolean => a.position > b.position || (a.position === b.position && older(a.id, b.id) < 0);
  private top(userId: string): Role {
    return (this.members.get(userId)?.roles ?? []).map((r) => this.roles.get(r)!).reduce((best, r) => (this.above(r, best) ? r : best), this.everyone());
  }
  private manages = (role: Role): boolean => role.id !== this.guildId && this.above(this.top(this.bot.id), role);
  private outranks(userId: string): void {
    if (userId === this.guild.owner_id || !this.above(this.top(this.bot.id), this.top(userId))) throw forbidden();
  }

  // --- the gateway ---

  /** An event for the bot, when it may see the channel it is about. */
  dispatch(t: string, d: Json, channelId?: string): void {
    const channel = channelId ? this.channels.get(channelId) : undefined;
    if (channel?.guild_id && !this.can(P.ViewChannel, channel.id)) return;
    if (!this.sessionId || (d.guild_id && !this.members.has(this.bot.id))) return;
    const packet = { op: 0, t, s: ++this.seq, d: JSON.parse(JSON.stringify(d)) as Json };
    this.sent.push(packet);
    for (const [socket, state] of this.sockets) if (state.ready) socket.send(JSON.stringify(packet));
  }

  /** The connection breaks off, as it does now and then; `forget`: and Fluxer no longer knows the session, as after an outage. */
  drop(forget = false): void {
    if (forget) this.sessionId = 'gone';
    for (const socket of this.sockets.keys()) socket.close(4000, 'Unknown error');
  }

  private connected(socket: WebSocket, req: IncomingMessage): void {
    const params = new URL(req.url ?? '/', this.url).searchParams;
    if (params.get('v') !== '1' || params.get('encoding') !== 'json' || params.has('compress')) return socket.close(4002, 'Invalid version');
    const state = { ready: false };
    this.sockets.set(socket, state);
    const say = (packet: Json) => socket.send(JSON.stringify(packet));
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('message', (raw) => {
      const { op, d } = JSON.parse(String(raw)) as { op: number; d: Json };
      if (op === 1) return say({ op: 11 });
      if (op === 2) {
        if (!d?.token || !d.properties?.os || !d.properties.browser || !d.properties.device) return socket.close(4002, 'Invalid identify payload');
        if (d.token !== this.token) return socket.close(4004, 'Invalid token');
        this.sessionId = id();
        this.seq = 0;
        this.sent.length = 0;
        if (d.presence) this.presences.push(d.presence);
        state.ready = true;
        this.dispatch('READY', { session_id: this.sessionId, version: 1, user: { ...this.bot, verified: true, mfa_enabled: false, bio: null }, guilds: this.members.has(this.bot.id) ? [{ id: this.guildId, unavailable: true }] : [], private_channels: [...this.channels.values()].filter((c) => c.type === Kind.DM), relationships: [], presences: [], users: [], sessions: [], read_states: [], user_settings: null, user_guild_settings: [], notes: {}, pinned_dms: [], rtc_regions: [], country_code: 'US', geoip_country_code: null, stage_channels: true, stage_channels_everyone: true });
        if (this.members.has(this.bot.id)) this.dispatch('GUILD_CREATE', this.guildReady(true));
        return;
      }
      if (op === 6) {
        if (d.session_id !== this.sessionId) return say({ op: 9, d: false });
        state.ready = true;
        for (const p of this.sent.filter((x) => x.s > d.seq)) say(p);
        return this.dispatch('RESUMED', {});
      }
      if (!state.ready) return socket.close(4003, 'Not authenticated');
      if (op === 3) {
        if (!['online', 'idle', 'dnd', 'invisible', 'offline'].includes(d?.status)) return socket.close(4002, 'Invalid presence payload');
        return void this.presences.push(d);
      }
      if (op === 8 && !d.query && !d.limit && !d.user_ids?.length) {
        // The whole list: for a bot only once in 30 seconds.
        const wait = this.listedAt + 30_000 - Date.now();
        if (wait > 0) return this.dispatch('RATE_LIMITED', { opcode: 8, retry_after: wait / 1000, meta: { guild_id: this.guildId, ...(d.nonce ? { nonce: d.nonce } : {}) } });
        this.listedAt = Date.now();
      }
      if (op === 8) return this.dispatch('GUILD_MEMBERS_CHUNK', { guild_id: this.guildId, members: [...this.members.values()], chunk_index: 0, chunk_count: 1, ...(d.nonce ? { nonce: d.nonce } : {}) });
      socket.close(4001, 'Unknown opcode');
    });
    say({ op: 10, d: { heartbeat_interval: 41_250 } });
  }

  /** The server as the gateway sends it: without most of its members, and right after READY with nothing but their IDs. */
  private guildReady(bare: boolean): Json {
    const seen = [...this.members.values()].filter((m) => m.user.id === this.bot.id || this.voice.has(m.user.id));
    return {
      id: this.guildId,
      properties: this.guild,
      roles: [...this.roles.values()],
      channels: this.guildChannels().filter((c) => this.can(P.ViewChannel, c.id)),
      emojis: [...this.emojis.values()].map(({ user: _user, ...e }) => e),
      stickers: [],
      members: seen.map((m) => (bare ? { ...m, user: { id: m.user.id } } : m)),
      member_count: this.members.size,
      online_count: 1,
      presences: [],
      voice_states: [...this.voice.values()],
      joined_at: iso(),
      threads: [],
      stage_instances: [],
      stage_counts: [],
    };
  }

  private log(action: Audit, target: string | null, more: { by?: string; options?: Json; changes?: Json[]; reason?: string | null } = {}): void {
    const entry = { id: id(), action_type: action, user_id: more.by ?? this.bot.id, target_id: target, ...(more.reason ? { reason: more.reason } : {}), ...(more.options ? { options: more.options } : {}), ...(more.changes ? { changes: more.changes } : {}) };
    this.audit.push(entry);
    if (this.can(P.ViewAuditLog)) this.dispatch('GUILD_AUDIT_LOG_ENTRY_CREATE', { guild_id: this.guildId, ...entry });
  }

  // --- HTTP ---

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url ?? '/', this.url);
    const reply = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
      if (Buffer.isBuffer(body)) return res.writeHead(status, { 'Content-Type': 'image/png', ...headers }).end(body);
      res.writeHead(status, { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }).end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (url.pathname === '/.well-known/fluxer') return void reply(200, this.wellKnown);
    const file = /^\/media\/attachments\/\d+\/(\d+)\//.exec(url.pathname);
    if (file) {
      const there = this.files.get(file[1]!);
      return void (there ? reply(200, there) : reply(404));
    }
    if (/^\/(media|static)\//.test(url.pathname)) return void reply(200, DOT);
    if (!url.pathname.startsWith('/api/v1/')) return void reply(404, { code: 'NOT_FOUND', message: 'Not found' });

    const path = url.pathname.slice('/api/v1'.length);
    const method = req.method ?? 'GET';
    const header = req.headers['x-audit-log-reason'];
    const call: Call = {
      auth: req.headers.authorization ?? '', method, path, query: Object.fromEntries(url.searchParams), search: url.searchParams, body: null, files: [],
      reason: typeof header === 'string' ? decodeURIComponent(header) : null, params: [],
    };
    let status = 200;
    let answer: unknown;
    let headers: Record<string, string> = {};
    try {
      Object.assign(call, await readBody(raw, String(req.headers['content-type'] ?? '')));
      const trouble = this.troubles.find((x) => x.times > 0 && x.method === method && x.path.test(path));
      if (trouble) {
        trouble.times--;
        headers = trouble.headers ?? {};
        throw new Refused(trouble.status, trouble.code, undefined, trouble.body);
      }
      const route = this.routes.find((r) => r.method === method && r.path.test(path));
      if (!route) throw new Refused(404, 'NOT_FOUND');
      if (!route.open && call.auth !== `Bot ${this.token}`) throw new Refused(401, 'UNAUTHORIZED');
      if (path.startsWith(`/guilds/${this.guildId}`) && !this.members.has(this.bot.id)) throw new Refused(403, 'MISSING_ACCESS');
      this.declared = String(req.headers['x-fluxer-features'] ?? '').split(',').includes('view_channel_members_permission');
      call.params = route.path.exec(path)!.slice(1).map(decodeURIComponent);
      answer = await route.run(call);
      if (answer === undefined) status = 204;
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      status = err.status;
      answer = { code: err.code, message: err.code.toLowerCase().replaceAll('_', ' '), ...(err.errors ? { errors: err.errors } : {}), ...err.extra };
    }
    const { params: _params, auth: _auth, ...sent } = call;
    const about = { ...sent, files: call.files.map(({ name, size }) => ({ name, size })) };
    // As it was at this moment: the objects in it go on changing.
    const entry: Request = JSON.parse(JSON.stringify({ ...about, status, answer: answer ?? null })) as Request;
    this.requests.push(entry);
    if (process.env.FLUXER_REQUEST_LOG) appendFileSync(process.env.FLUXER_REQUEST_LOG, `${JSON.stringify(entry)}\n`);
    const as = JSON.stringify(answer);
    if (this.lag?.method === method && this.lag.path.test(path)) await sleep(this.lag.ms);
    reply(status, Buffer.isBuffer(answer) || answer === undefined ? answer : JSON.parse(as), headers);
  }

  /** The requests that were refused, for a test to say which ones it expects. */
  get refusals(): string[] {
    return this.requests.filter((r) => r.status >= 400).map((r) => `${r.method} ${r.path} ${r.status} ${JSON.stringify(r.answer)}`);
  }

  private channel(channelId: string): Channel {
    const c = this.channels.get(channelId);
    if (!c) throw new Refused(404, 'UNKNOWN_CHANNEL');
    if (c.guild_id) this.need(P.ViewChannel, c.id);
    return c;
  }

  private message(channelId: string, messageId: string): Message {
    this.channel(channelId);
    const m = this.of(channelId).find((x) => x.id === messageId);
    if (!m) throw new Refused(404, 'UNKNOWN_MESSAGE');
    return m;
  }

  /** The message as Fluxer sends it: with its reactions as the bot sees them, and the message it answers. */
  private shown(m: Message): Json {
    const reactions = (this.reactions.get(m.id) ?? []).map((r) => ({ emoji: r.emoji, count: r.users.length, me: r.users.includes(this.bot.id) }));
    const answered = m.message_reference && m.type === 19 ? this.of(m.channel_id).find((x) => x.id === m.message_reference!.message_id) : undefined;
    return { ...m, ...(reactions.length ? { reactions } : {}), ...(m.type === 19 ? { referenced_message: answered ?? null } : {}) };
  }

  private memberFields(userId: string): Json {
    const member = this.members.get(userId);
    if (!member) return {};
    const { user: _user, ...rest } = member;
    return { member: rest };
  }

  /** Puts a message into a channel, whoever wrote it. */
  private store(channel: Channel, author: User, m: { content?: string; embeds?: Json[]; attachments?: Json[]; type?: number; flags?: number; message_reference?: Json; mentions?: Json; webhook_id?: string }): Message {
    const direct = !channel.guild_id;
    const custom = author.bot ? this.emojis : null;
    // In a private conversation the custom emojis of a server are taken out of the text.
    const content = direct && custom ? (m.content ?? '').replace(/<a?:(\w+):\d+>/g, ':$1:') : (m.content ?? '');
    const named = [...new Set([...content.matchAll(/<@!?(\d+)>/g)].map((x) => x[1]!))].map((u) => this.users.get(u)).filter((u): u is User => Boolean(u));
    const allowed = m.mentions;
    // Whom the message answers counts as mentioned, except in private and when the sender says no.
    const answered = m.message_reference ? this.of(channel).find((x) => x.id === m.message_reference!.message_id)?.author : undefined;
    const pinged = answered && !direct && answered.id !== author.id && allowed?.replied_user !== false ? [answered] : [];
    const pings = (u: User) => !allowed || (allowed.parse ? allowed.parse.includes('users') : (allowed.users ?? []).includes(u.id));
    const roles = [...new Set([...content.matchAll(/<@&(\d+)>/g)].map((x) => x[1]!))].filter((r) => this.roles.has(r) && (!allowed || (allowed.parse ? allowed.parse.includes('roles') : (allowed.roles ?? []).includes(r))));
    const message: Message = {
      id: id(), channel_id: channel.id, author, type: m.type ?? (m.message_reference ? 19 : 0), flags: m.flags ?? 0, content, timestamp: iso(), edited_timestamp: null, pinned: false, mention_everyone: false, tts: false,
      mentions: [...new Set([...named.filter(pings), ...pinged])], mention_roles: roles, users: named.filter((u) => !pings(u)), embeds: (m.embeds ?? []).map(shownEmbed), attachments: m.attachments ?? [], stickers: [],
      ...(m.message_reference ? { message_reference: { channel_id: channel.id, ...(channel.guild_id ? { guild_id: this.guildId } : {}), type: 0, ...m.message_reference } } : {}),
      ...(m.webhook_id ? { webhook_id: m.webhook_id } : {}),
    };
    this.messages.set(channel.id, [...this.of(channel), message]);
    channel.last_message_id = message.id;
    this.dispatch('MESSAGE_CREATE', { ...this.shown(message), channel_type: channel.type, ...(channel.guild_id ? { guild_id: this.guildId, ...(m.webhook_id ? {} : this.memberFields(author.id)) } : {}) }, channel.id);
    return message;
  }

  /** Checks what is sent as a message, the way the documentation of "Create message" has it. */
  private checkBody(c: Call, channel: Channel, more = ''): { attachments: Json[] | null } {
    const body = c.body ?? {};
    only(body, `nonce content embeds attachments message_reference allowed_mentions flags sticker_ids poll tts${more}`, 'a message');
    if (body.content !== undefined && body.content !== null) length('content', body.content, 0, 4000);
    if (body.embeds) checkEmbeds(body.embeds);
    checkMentions(body.allowed_mentions);
    if (body.flags !== undefined && (body.flags & ~((1 << 2) | (1 << 12) | (1 << 13))) !== 0) throw badForm('flags', 'INVALID_FLAGS', `flags ${String(body.flags)} can't be set`);
    if (body.nonce !== undefined && String(body.nonce).length > 32) throw badForm('nonce', 'STRING_LENGTH_INVALID');
    if (channel.guild_id) {
      if (body.embeds?.length) this.need(P.EmbedLinks, channel.id);
      if (c.files.length) this.need(P.AttachFiles, channel.id);
    }
    if (!body.attachments && !c.files.length) return { attachments: null };
    const list = (body.attachments ?? c.files.map((f, i) => ({ id: i, filename: f.name }))) as Json[];
    if (list.length > 10) throw badForm('attachments', 'TOO_MANY_FILES');
    const attachments = list.map((a) => {
      if (typeof a.id === 'number') {
        only(a, 'id filename title description flags duration waveform', 'a new attachment');
        const file = c.files[a.id];
        if (!file) throw badForm('attachments', 'NO_FILE_FOR_ATTACHMENT_METADATA');
        const fileId = id();
        this.files.set(fileId, file.bytes);
        const picture = /\.(png|jpe?g|webp|gif)$/i.test(file.name);
        return { id: fileId, filename: file.name, title: a.title ?? null, description: a.description ?? null, content_type: picture ? 'image/png' : 'application/octet-stream', content_hash: null, size: file.size, url: `${this.url}/media/attachments/${channel.id}/${fileId}/${file.name}`, proxy_url: `${this.url}/media/attachments/${channel.id}/${fileId}/${file.name}`, width: picture ? 1 : null, height: picture ? 1 : null, placeholder: null, flags: 0, nsfw: false, duration: null, waveform: null, expires_at: null, expired: null };
      }
      only(a, 'id title description', 'an attachment that is kept');
      return { keep: a.id };
    });
    if (c.files.some((_, i) => !list.some((a) => a.id === i))) throw badForm('attachments', 'FILE_WITHOUT_METADATA');
    return { attachments };
  }

  private channelBody(body: Json, type: number): Json {
    if (body.name !== undefined) length('name', body.name, 1, 100);
    if (body.topic !== undefined && body.topic !== null) length('topic', body.topic, 1, type === Kind.GuildForum ? 4096 : 1024);
    if (body.rate_limit_per_user !== undefined) range('rate_limit_per_user', body.rate_limit_per_user, 0, 21_600);
    if (body.user_limit !== undefined) range('user_limit', body.user_limit, 0, 99);
    if (body.bitrate !== undefined) range('bitrate', body.bitrate, 8000, 384_000);
    const out = { ...body };
    if (body.name !== undefined && textNamed(type) && !this.guild.features.includes('TEXT_CHANNEL_FLEXIBLE_NAMES')) {
      out.name = body.name.toLowerCase().trim().replace(/\s+/g, '-').replace(/[!"#$%&'()*+,/:;<=>?@[\\\]^`{|}~]/g, '');
      if (!out.name) throw badForm('name', 'NAME_EMPTY_AFTER_NORMALIZATION');
    }
    if (body.bitrate !== undefined) out.bitrate = Math.min(96_000, body.bitrate);
    return out;
  }

  /**
   * Overwrites as they are written over `before`. A bot gives only what it may do itself in that channel (in the category, for a new one),
   * and taking a denial away is giving, too.
   */
  private overwrites(list: Json[], within: string | null, before: Overwrite[] = []): Overwrite[] {
    this.need(P.ManageRoles, within ?? undefined);
    const mine = this.permissions(this.bot.id, within ?? undefined);
    const stored = (target: string, key: 'allow' | 'deny') => before.find((o) => o.id === target)?.[key];
    const after = list.map((o, i) => {
      only(o, 'id type allow deny', `permission_overwrites.${i}`);
      const type = o.id === this.guildId ? 0 : o.type;
      // A role that was deleted keeps its overwrites where they are, but they can't be put on another channel.
      if (type === 0 && !this.roles.has(o.id) && !before.some((b) => b.id === o.id && b.type === 0)) throw badForm(`permission_overwrites.${i}.id`, 'INVALID_ROLE_ID');
      return { id: String(o.id), type: Number(type) === 1 ? (1 as const) : (0 as const), allow: this.writable(o.allow, stored(String(o.id), 'allow')).toString(), deny: this.writable(o.deny, stored(String(o.id), 'deny')).toString() };
    });
    for (const target of new Set([...before, ...after].map((o) => o.id))) {
      const [a, b] = [before, after].map((of) => of.find((o) => o.id === target));
      const given = (BigInt(b?.allow ?? 0) & ~BigInt(a?.allow ?? 0)) | (BigInt(a?.deny ?? 0) & ~BigInt(b?.deny ?? 0));
      if (given & ~mine) throw forbidden();
    }
    return after;
  }

  /** What is stored of a mask that was sent. */
  private writable(sent: unknown, stored: unknown = 0): bigint {
    const wanted = known(BigInt((sent ?? 0) as string));
    return this.declared ? wanted : (wanted & ~VIEW_CHANNEL_MEMBERS) | (BigInt(stored as string) & VIEW_CHANNEL_MEMBERS);
  }

  private nextPosition(type: number, parent: string | null): number {
    const highest = (list: Channel[]) => Math.max(0, ...list.map((c) => c.position ?? 0));
    const all = this.guildChannels();
    if (!parent || type === Kind.GuildCategory) return highest(all) + 1;
    const inside = all.filter((c) => c.parent_id === parent);
    const [voices, texts] = [inside.filter(isVoice), inside.filter((c) => !isVoice(c))];
    if (isVoice({ type }) && voices.length) return highest(voices) + 1;
    return (texts.length ? highest(texts) : (this.channels.get(parent)?.position ?? 0)) + 1;
  }

  /** The channel list as the app shows it: in a category the voice channels stand under the others. */
  listed(): Channel[] {
    const all = this.guildChannels().sort((a, b) => a.position! - b.position! || older(a.id, b.id));
    const inside = (parent: string) => all.filter((c) => c.parent_id === parent).sort((a, b) => Number(isVoice(a)) - Number(isVoice(b)));
    return all.filter((c) => !c.parent_id).flatMap((c) => (isCategory(c) ? [c, ...inside(c.id)] : [c]));
  }

  private move(entry: Json): void {
    only(entry, 'id position parent_id preceding_sibling_id lock_permissions', 'a channel position');
    const target = this.channels.get(entry.id)!;
    const before = target.parent_id ?? null;
    const parent: string | null = entry.parent_id === undefined ? before : entry.parent_id;
    if (parent && isCategory(target)) throw badForm('parent_id', 'CATEGORIES_CANNOT_HAVE_PARENTS');
    if (parent && !isCategory(this.channels.get(parent)!)) throw badForm('parent_id', 'PARENT_MUST_BE_CATEGORY');
    const list = this.listed();
    const block = list.filter((c) => c.id === target.id || (isCategory(target) && c.parent_id === target.id));
    const rest = list.filter((c) => !block.includes(c));
    let at = parent ? rest.findIndex((c) => c.id === parent) + 1 : 0;
    if (entry.preceding_sibling_id) {
      const sibling = this.channels.get(entry.preceding_sibling_id)!;
      if (block.includes(sibling)) throw badForm('preceding_sibling_id', 'CANNOT_POSITION_CHANNEL_RELATIVE_TO_ITSELF');
      if ((sibling.parent_id ?? null) !== parent) throw badForm('preceding_sibling_id', 'PRECEDING_CHANNEL_MUST_SHARE_PARENT');
      at = rest.indexOf(sibling) + 1;
      while (isCategory(sibling) && rest[at]?.parent_id === sibling.id) at++;
    }
    rest.splice(at, 0, ...block);
    if (parent) {
      const inside = rest.filter((c) => (c === target ? parent : c.parent_id) === parent);
      const i = inside.indexOf(target);
      if (isVoice(target) ? inside[i + 1] && !isVoice(inside[i + 1]!) : inside[i - 1] && isVoice(inside[i - 1]!)) throw badForm('preceding_sibling_id', 'VOICE_CHANNELS_CANNOT_BE_ABOVE_TEXT_CHANNELS');
    }
    target.parent_id = parent;
    rest.forEach((c, i) => {
      c.position = i + 1;
    });
    if (entry.lock_permissions && parent && parent !== before) target.permission_overwrites = structuredClone(this.channels.get(parent)!.permission_overwrites);
    this.dispatch('CHANNEL_UPDATE_BULK', { guild_id: this.guildId, channels: this.guildChannels().filter((c) => this.can(P.ViewChannel, c.id)) });
  }

  private roleBody(body: Json, name = body.name, stored?: string): Json {
    if (name !== undefined) length('name', name, 1, 100);
    if (body.color !== undefined) range('color', body.color, 0, 0xffffff);
    if (body.permissions === undefined) return body;
    const wanted = this.writable(body.permissions, stored);
    if (wanted & ~this.permissions(this.bot.id)) throw forbidden();
    return { ...body, permissions: wanted.toString() };
  }

  private emojiOf(channel: Channel, text: string): { id?: string; name: string; animated?: boolean } {
    const custom = /^(\w{2,32}):(\d+)$/.exec(text);
    if (!custom) {
      if (!EMOJI.test(text)) throw badForm('emoji', 'INVALID_EMOJI', `not an emoji: ${text}`);
      return { name: text };
    }
    const emoji = this.emojis.get(custom[2]!);
    if (!emoji || !channel.guild_id) throw badForm('emoji', 'INVALID_EMOJI', `not an emoji that can be used here: ${text}`);
    return { id: emoji.id, name: emoji.name, animated: emoji.animated };
  }

  private setReaction(m: Message, userId: string, emoji: { id?: string; name: string; animated?: boolean }, on: boolean): void {
    const channel = this.channels.get(m.channel_id)!;
    const list = this.reactions.get(m.id) ?? [];
    this.reactions.set(m.id, list);
    let entry = list.find((r) => (emoji.id ? r.emoji.id === emoji.id : r.emoji.name === emoji.name));
    if (on === Boolean(entry?.users.includes(userId))) return;
    if (on) {
      if (!entry) {
        if (list.length >= 30) throw new Refused(400, 'MAX_REACTIONS');
        list.push((entry = { emoji, users: [] }));
      }
      entry.users.push(userId);
    } else {
      entry!.users = entry!.users.filter((u) => u !== userId);
      if (!entry!.users.length) list.splice(list.indexOf(entry!), 1);
    }
    const { animated: _animated, ...bare } = emoji;
    this.dispatch(on ? 'MESSAGE_REACTION_ADD' : 'MESSAGE_REACTION_REMOVE', { user_id: userId, channel_id: channel.id, message_id: m.id, emoji: bare, ...(channel.guild_id ? { guild_id: this.guildId, member: this.members.get(userId) } : { session_id: 'app' }) }, channel.id);
  }

  private remove(m: Message, by: string, reason: string | null = null): void {
    const channel = this.channels.get(m.channel_id)!;
    this.messages.set(channel.id, this.of(channel).filter((x) => x !== m));
    this.reactions.delete(m.id);
    this.dropFiles(m);
    this.dispatch('MESSAGE_DELETE', { id: m.id, channel_id: channel.id, content: m.content, author_id: m.author.id, ...(channel.guild_id ? { guild_id: this.guildId, ...this.memberFields(m.author.id) } : {}) }, channel.id);
    if (channel.guild_id) this.log(Audit.MessageDelete, m.id, { by, options: { channel_id: channel.id }, reason });
  }

  /** Fluxer deletes a message's files from its storage together with the message. */
  private dropFiles(m: Message): void {
    for (const a of m.attachments) this.files.delete(a.id as string);
  }

  private setVoice(userId: string, channelId: string | null): void {
    const before = this.voice.get(userId);
    const state = { guild_id: this.guildId, channel_id: channelId, user_id: userId, member: this.members.get(userId), connection_id: before?.connection_id ?? id(), session_id: `s${userId}`, mute: false, deaf: false, self_mute: false, self_deaf: false, self_video: false, self_stream: false, is_mobile: false, version: 1 };
    if (channelId) this.voice.set(userId, state);
    else this.voice.delete(userId);
    this.dispatch('VOICE_STATE_UPDATE', state, channelId ?? before?.channel_id);
  }

  private setMember(userId: string, patch: Json): Member {
    const member = this.members.get(userId)!;
    Object.assign(member, patch);
    this.dispatch('GUILD_MEMBER_UPDATE', { guild_id: this.guildId, ...member });
    return member;
  }

  private takeOut(userId: string): void {
    this.members.delete(userId);
    this.dispatch('GUILD_MEMBER_REMOVE', { guild_id: this.guildId, user: { id: userId } });
  }

  private route(method: string, path: string, run: (c: Call) => unknown, open = false): void {
    this.routes.push({ method, path: new RegExp(`^${path.replaceAll(/:\w+/g, '([^/]+)')}$`), run, open });
  }

  /** The instance's settings as its admin API shows them: some of the real parts, with the real names. */
  private instanceConfig(): Json {
    return {
      registration: { mode: 'open', admin_registration_urls_enabled: true, pending_approval_message: null, allowed_email_domains: [], urls: [] },
      policy: {
        single_community_enabled: true, single_community_guild_id: this.guildId, direct_messages_disabled: false, direct_messages_locked: false, friends_disabled: false,
        personal_notes_enabled: true, guild_create_access: false, premium_mode: 'everyone', services: { gif_enabled: null, youtube_enabled: null, bluesky_enabled: null },
      },
      integrations: { smtp: { host: 'mail.example', port: 587, username: 'fluxer', password_set: true } },
      self_hosted: true,
      notice: null,
    };
  }

  /**
   * The admin API: reached with `Authorization: Admin <key>` and only with the permission each route needs (403 MISSING_ACL otherwise).
   * As in Fluxer, a change names only what changes, and a part or field it doesn't know is dropped without a word.
   */
  private defineAdminRoutes(): void {
    const a = this.admin;
    const admin = (method: string, path: string, acl: string, run: (c: Call) => unknown) =>
      this.route(
        method,
        path,
        (c) => {
          const granted = c.auth.startsWith('Admin ') ? a.keys.get(c.auth.slice('Admin '.length)) : undefined;
          if (!granted) throw new Refused(401, 'UNAUTHORIZED');
          if (!granted.has(acl)) throw new Refused(403, 'MISSING_ACL', undefined, { message: `Missing the admin permission ${acl}` });
          return run(c);
        },
        true,
      );
    /** Sets the fields of `change` that `into` has; objects inside are merged the same way. */
    const merge = (into: Json, change: Json) => {
      for (const [k, v] of Object.entries(change)) {
        if (!Object.hasOwn(into, k)) continue;
        if (v && typeof v === 'object' && !Array.isArray(v) && into[k] && typeof into[k] === 'object' && !Array.isArray(into[k])) merge(into[k], v);
        else into[k] = v;
      }
    };

    admin('GET', '/admin/instance/config', 'instance:config:view', () => ({ ...a.config, warnings: [] }));
    admin('PATCH', '/admin/instance/config', 'instance:config:update', (c) => {
      // Worked out on a copy, so a refused change leaves nothing behind.
      const next: Json = structuredClone(a.config);
      for (const [part, change] of Object.entries((c.body ?? {}) as Json)) {
        if (!['registration', 'policy', 'integrations', 'notice'].includes(part) || change === undefined || change === null) continue;
        if (part === 'notice') next.notice = change;
        else if (typeof change !== 'object' || Array.isArray(change)) throw badForm(part, 'INVALID_FORMAT', 'Expected an object');
        else merge(next[part], change);
      }
      if (!['open', 'approval', 'closed'].includes(next.registration.mode)) throw badForm('registration.mode', 'INVALID_ENUM_VALUE', 'Invalid option: expected open, approval or closed');
      // An empty message is kept as none.
      if (next.registration.pending_approval_message === '') next.registration.pending_approval_message = null;
      const warnings = next.registration.mode === 'closed' && !next.registration.admin_registration_urls_enabled ? ['Nobody can create an account now.'] : [];
      a.config = next;
      return { ...next, warnings };
    });

    const limits = () => {
      // As in Fluxer's answer, a rule of its own names the limits that differ from its defaults.
      const shown = {
        ...a.limits,
        rules: a.limits.rules.map((r) => {
          const modified = r.id === 'default' ? Object.keys(r.limits).filter((k) => r.limits[k] !== LIMIT_DEFAULTS[k]) : [];
          return { ...r, ...(modified.length ? { modifiedFields: modified } : {}) };
        }),
      };
      return {
        limit_config: shown, limit_config_json: JSON.stringify(shown, null, 2), self_hosted: true, defaults: { default: LIMIT_DEFAULTS }, metadata: LIMIT_METADATA,
        categories: { files: 'Files', messages: 'Messages', media: 'Media', features: 'Features' }, limit_keys: Object.keys(LIMIT_METADATA),
      };
    };
    admin('GET', '/admin/limit-config', 'instance:limit_config:view', limits);
    admin('PUT', '/admin/limit-config', 'instance:limit_config:update', (c) => {
      // As Fluxer's schema has it: the whole list comes back, and every limit must be one Fluxer knows, within its range.
      const sent = (c.body as Json | null)?.limit_config;
      if (!sent || typeof sent !== 'object' || !Array.isArray(sent.rules)) throw badForm('limit_config.rules', 'INVALID_FORMAT', 'Expected an array');
      sent.rules.forEach((rule: Json, i: number) => {
        if (typeof rule?.id !== 'string' || !rule.id) throw badForm(`limit_config.rules.${i}.id`, 'INVALID_FORMAT', 'Expected a rule identifier');
        for (const [name, value] of Object.entries((rule.filters ?? {}) as Json)) {
          if ((name !== 'traits' && name !== 'guildFeatures') || !Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
            throw badForm(`limit_config.rules.${i}.filters.${name}`, 'INVALID_FORMAT', 'Expected a list of traits or community features');
          }
        }
        for (const [key, value] of Object.entries((rule.limits ?? {}) as Json)) {
          const meta = LIMIT_METADATA[key];
          const where = `limit_config.rules.${i}.limits.${key}`;
          if (!meta) throw badForm(where, 'INVALID_FORMAT', 'Unknown limit');
          if (!Number.isSafeInteger(value) || value < (meta.min ?? 0) || (meta.max !== undefined && value > meta.max)) throw badForm(where, 'INVALID_FORMAT', 'Out of range');
        }
      });
      a.limits = { traitDefinitions: sent.traitDefinitions ?? [], rules: sent.rules.map((r: Json) => ({ id: r.id, ...(r.filters ? { filters: r.filters } : {}), limits: { ...r.limits } })) };
      return limits();
    });

    admin('GET', '/admin/instance/pending-registrations', 'registration:review', () => ({ pending_registrations: a.signups }));
    admin('PATCH', '/admin/instance/pending-registrations/:user_id', 'registration:review', (c) => {
      const status = (c.body as Json | null)?.status;
      if (status !== 'approved' && status !== 'rejected') throw badForm('status', 'INVALID_ENUM_VALUE', 'Invalid option: expected approved or rejected');
      // Like Fluxer, it decides about any account it is given, waiting or not.
      a.decisions.push({ userId: c.params[0]!, status });
      a.signups = a.signups.filter((s) => s.user_id !== c.params[0]);
      return { pending_registrations: a.signups };
    });

    const adminUser = (u: User): Json => ({
      id: u.id, username: u.username, discriminator: Number(u.discriminator), global_name: u.global_name, bot: u.bot === true, system: false, flags: String(u.flags), premium_flags: 0,
      avatar: u.avatar, banner: null, bio: null, pronouns: null, accent_color: null, email: u.bot ? null : `${u.username}@mail.example`, email_verified: !u.bot, email_bounced: false,
      email_bounce: null, date_of_birth: u.bot ? null : '2000-02-29', locale: 'en-US', premium_type: null, premium_since: null, premium_until: null, temp_banned_until: null,
      pending_deletion_at: null, acls: [], traits: a.traits.get(u.id) ?? [], badge_ids: [...(a.worn.get(u.id) ?? [])], has_totp: false, has_password: !u.bot, claimed: true, account_tier: 'verified', authenticator_types: [],
      last_active_at: iso(), last_active_ip: '203.0.113.9', last_active_ip_reverse: null, last_active_location: 'Berlin, DE',
    });
    admin('GET', '/admin/users', 'user:lookup', (c) => {
      const limit = Math.min(200, Math.max(1, Number(c.query.limit ?? 50)));
      let found: User[];
      const ids = c.search.getAll('user_id');
      if (ids.length > 100) throw badForm('user_id', 'TOO_BIG', 'At most 100 users');
      if (ids.length) {
        found = ids.map((wanted) => this.users.get(wanted)).filter((u): u is User => u !== undefined);
      } else if (c.query.resolve) {
        const wanted = c.query.resolve;
        const tag = /^(.+)#(\d{1,4})$/.exec(wanted);
        const one = [...this.users.values()].find((u) => u.id === wanted || (tag && u.username === tag[1] && Number(u.discriminator) === Number(tag[2])));
        if (!one) throw new Refused(404, 'UNKNOWN_USER');
        found = [one];
      } else {
        const q = String(c.query.q ?? '').toLowerCase();
        found = [...this.users.values()].filter((u) => u.username.toLowerCase().includes(q) || (u.global_name ?? '').toLowerCase().includes(q));
      }
      return { users: found.slice(0, limit).map(adminUser), total: found.length };
    });
    // As in Fluxer: the list replaces the person's traits, made lowercase; the traits Fluxer manages itself can't be set or taken away.
    const managed = (t: string) => ['sso', 'passkey', 'registration_pending_approval', 'registration_rejected', 'dob_deferred', 'dob_skipped', 'below_minimum_age'].includes(t) || /^sso(_provider|_identity)?:/.test(t);
    admin('PUT', '/admin/users/:user_id/traits', 'user:update:traits', (c) => {
      const user = this.users.get(c.params[0]!);
      if (!user) throw new Refused(404, 'UNKNOWN_USER');
      const sent = (c.body as Json | null)?.traits;
      if (!Array.isArray(sent) || sent.length > 100 || !sent.every((t) => typeof t === 'string' && t.length >= 1 && t.length <= 128)) throw badForm('traits', 'INVALID_FORMAT', 'Expected up to 100 traits');
      const kept = (a.traits.get(user.id) ?? []).filter(managed);
      const next = [...new Set([...sent.map((t: string) => t.toLowerCase()).filter((t: string) => !managed(t)), ...kept])];
      if (next.length) a.traits.set(user.id, next);
      else a.traits.delete(user.id);
      return { user: adminUser(user) };
    });

    // The badges (fluxer_api's BadgeAdminController and fluxer-schema's AdminBadgeSchemas): a name of 1 to 64 characters, a description of
    // 1 to 256 or none, a picture of 128 to 1024 pixels a side. Making one takes what is left out as none; changing one names it all.
    const badgeText = (b: Json, field: string, max: number): string => {
      const text = typeof b[field] === 'string' ? b[field].trim() : '';
      if (text.length < 1 || text.length > max) throw badForm(field, 'STRING_LENGTH_INVALID', `Must be 1 to ${max} characters`);
      return text;
    };
    const badgeLook = (b: Json) => {
      if (b.href !== null && b.href !== undefined && !/^https:\/\/\S+$/.test(String(b.href))) throw badForm('href', 'INVALID_URL_FORMAT');
      return { name: badgeText(b, 'name', 64), description: b.description === null || b.description === undefined ? null : badgeText(b, 'description', 256), href: b.href ?? null };
    };
    const badgePicture = (image: unknown): string => {
      const data = /^data:image\/(?:png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof image === 'string' ? image : '');
      const size = data ? declaredSize(Buffer.from(data[1]!, 'base64')) : null;
      if (!size) throw badForm('image', 'INVALID_IMAGE_FORMAT');
      if (Math.min(size.width, size.height) < 128 || Math.max(size.width, size.height) > 1024) throw badForm('image', 'IMAGE_DIMENSIONS_OUT_OF_RANGE');
      return `${this.url}/media/custom-badges/${id()}.webp`;
    };
    admin('GET', '/admin/badges', 'badge:list', (c) => {
      const { type, ids, after, query, limit = '100' } = c.query as Record<string, string | undefined>;
      if (type !== undefined && type !== 'user' && type !== 'guild') throw badForm('type', 'INVALID_ENUM_VALUE');
      const all = a.badges.filter((b) => !type || b.type === type);
      const answer = (badges: Json[], next: string | null = null) => ({
        badges, next, version: 'v1', settings: { max_per_user: a.maxWorn, max_per_guild: 50 },
        built_in: ['staff', 'premium', 'guild_verified', 'guild_partnered', 'guild_discoverable'].map((kind) => ({ kind, asset_url: null, built_in_asset: null, hidden: false })),
      });
      if (ids !== undefined) {
        if (!/^[0-9]{1,20}(?:,[0-9]{1,20}){0,99}$/.test(ids) || after !== undefined || query !== undefined) throw badForm('ids', 'INVALID_FORMAT');
        return answer(all.filter((b) => ids.split(',').includes(b.id)));
      }
      if (!/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 200) throw badForm('limit', 'VALUE_MUST_BE_INTEGER_IN_RANGE');
      if (after !== undefined && !/^[gu]-?[0-9]{1,19}$/.test(after)) throw badForm('after', 'INVALID_FORMAT');
      const rest = after === undefined ? all : all.filter((b) => BigInt(b.position) > BigInt(after.slice(1)));
      const page = rest.slice(0, Number(limit));
      return answer(page, rest.length > page.length ? `${page.at(-1)!.type[0]}${page.at(-1)!.position}` : null);
    });
    admin('POST', '/admin/badges', 'badge:create', (c) => {
      const b = (c.body ?? {}) as Json;
      if (b.type !== 'user' && b.type !== 'guild') throw badForm('type', 'INVALID_ENUM_VALUE');
      const look = badgeLook(b);
      return this.addBadge(look.name, { ...look, type: b.type, asset_url: badgePicture(b.image) });
    });
    admin('PATCH', '/admin/badges/:badge_id', 'badge:update', (c) => {
      const badge = a.badges.find((b) => b.id === c.params[0]);
      if (!badge) throw new Refused(404, 'UNKNOWN_BADGE');
      const b = (c.body ?? {}) as Json;
      for (const field of ['name', 'description', 'href']) if (b[field] === undefined) throw badForm(field, 'INVALID_FORMAT', 'Required');
      return Object.assign(badge, badgeLook(b), b.image === undefined ? {} : { asset_url: badgePicture(b.image) });
    });
    // The list replaces what the person wears. A badge that is gone is refused, and so is a new one above the limit.
    admin('PATCH', '/admin/users/:user_id/badges', 'user:update:badges', (c) => {
      const user = this.users.get(c.params[0]!);
      if (!user) throw new Refused(404, 'UNKNOWN_USER');
      const sent = (c.body as Json | null)?.badge_ids;
      if (!Array.isArray(sent) || !sent.every((b) => /^\d{1,20}$/.test(String(b)))) throw badForm('badge_ids', 'INVALID_SNOWFLAKE');
      if (!sent.every((b) => a.badges.some((x) => x.type === 'user' && x.id === b))) throw new Refused(404, 'UNKNOWN_BADGE');
      const next: string[] = [...new Set<string>(sent)];
      if (next.length > a.maxWorn && next.some((b) => !a.worn.get(user.id)?.includes(b))) throw new Refused(400, 'MAX_BADGES', undefined, { max_badges: a.maxWorn });
      if (next.length) a.worn.set(user.id, next);
      else a.worn.delete(user.id);
      return { user: adminUser(user) };
    });

    admin('GET', '/admin/reports', 'report:view', (c) => {
      const status = c.query.status;
      if (status !== undefined && status !== 'pending' && status !== 'resolved') throw badForm('status', 'INVALID_ENUM_VALUE', 'Invalid option');
      const limit = Number(c.query.limit ?? 50);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw badForm('limit', 'VALUE_MUST_BE_INTEGER_IN_RANGE', 'Must be a whole number from 1 to 200');
      const order = c.query.sort_order === 'asc' ? 1 : -1;
      const matching = a.reports.filter((r) => !status || r.status === (status === 'resolved' ? 1 : 0)).sort((x, y) => order * (Date.parse(x.reported_at) - Date.parse(y.reported_at)));
      return { reports: matching.slice(0, limit), total: matching.length, offset: 0, limit };
    });
    admin('PATCH', '/admin/reports/:report_id', 'report:resolve', (c) => {
      const report = a.reports.find((r) => r.report_id === c.params[0]);
      if (!report) throw new Refused(404, 'UNKNOWN_REPORT');
      const b = (c.body ?? {}) as Json;
      if (b.status !== 'resolved') throw badForm('status', 'INVALID_LITERAL', 'Expected resolved');
      if (!['actioned', 'no_violation', 'duplicate'].includes(b.resolution)) throw badForm('resolution', 'INVALID_ENUM_VALUE', 'Invalid option');
      if (b.outcome !== undefined && !['removed', 'warned', 'restricted', 'action_taken', 'no_violation', 'support_offered'].includes(b.outcome)) throw badForm('outcome', 'INVALID_ENUM_VALUE', 'Invalid option');
      if (b.resolution === 'actioned' && (!b.outcome || ['no_violation', 'support_offered'].includes(b.outcome))) throw badForm('outcome', 'INVALID_FORMAT', 'An actioned report needs what was done');
      if ((b.resolution === 'duplicate') !== (b.duplicate_of !== undefined)) throw badForm('duplicate_of', 'INVALID_FORMAT', 'Only and always with duplicate');
      Object.assign(report, {
        status: 1, resolved_at: iso(), resolved_by_admin_id: this.owner.id, public_comment: b.public_comment ?? null,
        reporter_outcome: b.outcome ?? (b.resolution === 'no_violation' ? 'no_violation' : null),
      });
      return { report_id: report.report_id, status: report.status, resolved_at: report.resolved_at, public_comment: report.public_comment };
    });
  }

  private defineRoutes(): void {
    const g = `/guilds/${this.guildId}`;
    const member = (userId: string): Member => {
      if (!/^\d+$/.test(userId)) throw badForm('user_id', 'INVALID_SNOWFLAKE');
      const m = this.members.get(userId);
      if (!m) throw new Refused(404, 'UNKNOWN_MEMBER');
      return m;
    };
    const role = (roleId: string): Role => {
      const r = this.roles.get(roleId);
      if (!r) throw new Refused(404, 'UNKNOWN_ROLE');
      return r;
    };

    this.route('GET', '/gateway/bot', () => ({ url: this.gateway, shards: 1, session_start_limit: { total: 1000, remaining: 999, reset_after: 14_400_000, max_concurrency: 1 } }));
    this.route(
      'GET',
      '/users/@me',
      ({ auth }) => {
        if (auth === `Bot ${this.token}`) return ownProfile(this.bot);
        const person = auth.startsWith('Bearer ') && this.grants.get(auth.slice('Bearer '.length));
        if (!person) throw new Refused(401, 'UNAUTHORIZED');
        return ownProfile(person.user);
      },
      true,
    );
    this.route(
      'POST',
      '/oauth2/token',
      ({ body }) => {
        const grant = this.grants.get(String(body?.code));
        if (body?.client_id !== this.bot.id || body.client_secret !== this.clientSecret) throw new Refused(400, 'INVALID_CLIENT', undefined, { error: 'invalid_client' });
        this.grants.delete(String(body.code));
        if (!grant || body.grant_type !== 'authorization_code' || body.redirect_uri !== grant.redirect) throw new Refused(400, 'INVALID_GRANT', undefined, { error: 'invalid_grant' });
        const token = `access-${id()}`;
        this.grants.set(token, grant);
        return { access_token: token, token_type: 'Bearer', expires_in: 604_800, refresh_token: `refresh-${id()}`, scope: 'identify' };
      },
      true,
    );
    this.route('GET', '/users/:user', ({ params: [user] }) => {
      const found = this.users.get(user!);
      if (!found) throw new Refused(404, 'UNKNOWN_USER');
      return found;
    });
    this.route('POST', '/users/@me/channels', ({ body }) => {
      only(body!, 'recipient_id', 'a private conversation');
      const user = this.users.get(body!.recipient_id);
      if (!user) throw new Refused(404, 'UNKNOWN_USER');
      return this.dmOf(user);
    });

    // --- messages ---
    this.route('GET', '/channels/:channel/messages', ({ params: [channel], query }) => {
      this.channel(channel!);
      if (query.limit) range('limit', Number(query.limit), 1, 100);
      const all = this.of(channel!);
      const limit = Number(query.limit ?? 50);
      if (query.after) return all.filter((m) => older(m.id, query.after!) > 0).slice(0, limit).reverse().map((m) => this.shown(m));
      return all.filter((m) => !query.before || older(m.id, query.before) < 0).slice(-limit).reverse().map((m) => this.shown(m));
    });
    this.route('GET', '/channels/:channel/messages/pins', ({ params: [channel] }) => ({ items: this.of(this.channel(channel!)).filter((m) => m.pinned).map((message) => ({ message: this.shown(message), pinned_at: iso() })), has_more: false }));
    this.route('GET', '/channels/:channel/messages/:message', ({ params: [channel, message] }) => this.shown(this.message(channel!, message!)));
    this.route('POST', '/channels/:channel/messages', (c) => {
      const channel = this.channel(c.params[0]!);
      if (isCategory(channel)) throw new Refused(400, 'CANNOT_SEND_MESSAGES_IN_NON_TEXT_CHANNEL');
      if (channel.guild_id) this.need(P.SendMessages, channel.id);
      else if (this.closedDms.has(channel.recipients![0]!.id)) throw new Refused(400, 'CANNOT_SEND_MESSAGES_TO_USER');
      const { attachments } = this.checkBody(c, channel);
      const body = c.body ?? {};
      if (body.message_reference) {
        only(body.message_reference, 'message_id channel_id guild_id type', 'message_reference');
        const answered = this.of(channel).find((m) => m.id === body.message_reference.message_id);
        if (!answered) throw new Refused(404, 'UNKNOWN_MESSAGE');
        if (answered.type !== 0 && answered.type !== 19) throw new Refused(400, 'CANNOT_REPLY_TO_SYSTEM_MESSAGE');
      }
      if (!body.content && !body.embeds?.length && !attachments?.length) throw new Refused(400, 'CANNOT_SEND_EMPTY_MESSAGE');
      return this.shown(this.store(channel, this.bot, { content: body.content ?? '', embeds: body.embeds, attachments: attachments ?? [], flags: body.flags, message_reference: body.message_reference, mentions: body.allowed_mentions ?? undefined }));
    });
    this.route('PATCH', '/channels/:channel/messages/:message', (c) => {
      const m = this.message(c.params[0]!, c.params[1]!);
      const channel = this.channels.get(m.channel_id)!;
      if (m.author.id !== this.bot.id || m.webhook_id) throw new Refused(403, 'CANNOT_EDIT_OTHER_USER_MESSAGE');
      const { attachments } = this.checkBody(c, channel);
      const body = c.body ?? {};
      if (body.content !== undefined) m.content = channel.guild_id ? (body.content ?? '') : (body.content ?? '').replace(/<a?:(\w+):\d+>/g, ':$1:');
      if (body.embeds !== undefined) m.embeds = body.embeds.map(shownEmbed);
      if (attachments) m.attachments = attachments.map((a) => (a.keep ? m.attachments.find((x) => x.id === a.keep)! : a)).filter(Boolean);
      if (body.flags !== undefined) m.flags = body.flags;
      if (!m.content && !m.embeds.length && !m.attachments.length) throw new Refused(400, 'CANNOT_SEND_EMPTY_MESSAGE');
      m.edited_timestamp = iso();
      this.dispatch('MESSAGE_UPDATE', { ...this.shown(m), channel_type: channel.type, ...(channel.guild_id ? { guild_id: this.guildId, ...this.memberFields(m.author.id) } : {}) }, channel.id);
      return this.shown(m);
    });
    this.route('DELETE', '/channels/:channel/messages/:message', ({ params: [channel, message], reason }) => {
      const m = this.message(channel!, message!);
      if (m.author.id !== this.bot.id) this.need(P.ManageMessages, channel);
      this.remove(m, this.bot.id, reason);
    });
    this.route('POST', '/channels/:channel/messages/bulk-delete', ({ params: [channel], body }) => {
      only(body!, 'messages message_ids', 'a bulk delete');
      const c = this.channel(channel!);
      if (!c.guild_id) throw new Refused(400, 'INVALID_CHANNEL_TYPE');
      this.need(P.ManageMessages, c.id);
      const ids = (body!.messages ?? body!.message_ids) as string[];
      range('messages', ids.length, 1, 100);
      for (const m of this.of(c)) if (ids.includes(m.id)) this.dropFiles(m);
      this.messages.set(c.id, this.of(c).filter((m) => !ids.includes(m.id)));
      this.dispatch('MESSAGE_DELETE_BULK', { ids, channel_id: c.id, guild_id: this.guildId }, c.id);
      this.log(Audit.MessageBulkDelete, null, { options: { channel_id: c.id, count: ids.length } });
    });
    this.route('POST', '/channels/:channel/typing', ({ params: [channel] }) => {
      this.channel(channel!);
      return undefined;
    });

    // --- reactions ---
    const reactions = '/channels/:channel/messages/:message/reactions';
    this.route('PUT', `${reactions}/:emoji/@me`, ({ params: [channel, message, emoji] }) => {
      const m = this.message(channel!, message!);
      const c = this.channels.get(m.channel_id)!;
      const e = this.emojiOf(c, emoji!);
      if (c.guild_id) {
        this.need(P.ReadMessageHistory, c.id);
        if (!(this.reactions.get(m.id) ?? []).some((r) => (e.id ? r.emoji.id === e.id : r.emoji.name === e.name))) this.need(P.AddReactions, c.id);
      }
      this.setReaction(m, this.bot.id, e, true);
    });
    this.route('DELETE', `${reactions}/:emoji/@me`, ({ params: [channel, message, emoji] }) => {
      const m = this.message(channel!, message!);
      this.setReaction(m, this.bot.id, this.emojiOf(this.channels.get(m.channel_id)!, emoji!), false);
    });
    this.route('DELETE', `${reactions}/:emoji/:user`, ({ params: [channel, message, emoji, user] }) => {
      const m = this.message(channel!, message!);
      const c = this.channels.get(m.channel_id)!;
      if (!c.guild_id) throw forbidden();
      this.need(P.ManageMessages, c.id);
      this.setReaction(m, user!, this.emojiOf(c, emoji!), false);
    });
    this.route('DELETE', `${reactions}/:emoji`, ({ params: [channel, message, emoji] }) => {
      const m = this.message(channel!, message!);
      const c = this.channels.get(m.channel_id)!;
      this.need(P.ManageMessages, c.id);
      const e = this.emojiOf(c, emoji!);
      this.reactions.set(m.id, (this.reactions.get(m.id) ?? []).filter((r) => (e.id ? r.emoji.id !== e.id : r.emoji.name !== e.name)));
      this.dispatch('MESSAGE_REACTION_REMOVE_EMOJI', { channel_id: c.id, message_id: m.id, guild_id: this.guildId, emoji: e }, c.id);
    });

    // --- pins ---
    const pin = (on: boolean) => ({ params: [channel, message], reason }: Call) => {
      const m = this.message(channel!, message!);
      const c = this.channels.get(m.channel_id)!;
      this.need(P.PinMessages, c.id);
      if (on && m.type !== 0 && m.type !== 19) throw new Refused(400, 'CANNOT_EXECUTE_ON_SYSTEM_MESSAGE');
      if (m.pinned === on) return undefined;
      m.pinned = on;
      this.dispatch('CHANNEL_PINS_UPDATE', { guild_id: this.guildId, channel_id: c.id, last_pin_timestamp: iso() }, c.id);
      if (on) this.store(c, this.bot, { type: 6, message_reference: { message_id: m.id } });
      this.log(on ? Audit.MessagePin : Audit.MessageUnpin, m.id, { options: { channel_id: c.id, message_id: m.id }, reason });
      return undefined;
    };
    this.route('PUT', '/channels/:channel/pins/:message', pin(true));
    this.route('DELETE', '/channels/:channel/pins/:message', pin(false));

    // --- channels ---
    this.route('GET', '/channels/:channel', ({ params: [channel] }) => this.channel(channel!));
    this.route('GET', `${g}/channels`, () => this.guildChannels().filter((c) => this.can(P.ViewChannel, c.id)));
    this.route('POST', `${g}/channels`, ({ body, reason }) => {
      only(body!, 'type name topic url parent_id bitrate user_limit voice_connection_limit rate_limit_per_user permission_overwrites nsfw nsfw_override content_warning_level content_warning_text default_auto_archive_duration default_thread_rate_limit_per_user available_tags default_reaction_emoji default_sort_order default_forum_layout flags', 'a new channel');
      const parent: string | null = body!.parent_id ?? null;
      if (parent && !this.channels.has(parent)) throw badForm('parent_id', 'INVALID_PARENT_CHANNEL');
      if (parent && !isCategory(this.channels.get(parent)!)) throw badForm('parent_id', 'PARENT_MUST_BE_CATEGORY');
      if (parent && body!.type === Kind.GuildCategory) throw badForm('parent_id', 'CATEGORIES_CANNOT_HAVE_PARENTS');
      this.need(P.ManageChannels, parent ?? undefined);
      const { permission_overwrites: asked, topic, ...rest } = this.channelBody(body!, body!.type);
      const overwrites = asked ? this.overwrites(asked, parent) : structuredClone((parent && this.channels.get(parent)!.permission_overwrites) || []);
      const c = this.addChannel(rest.name, { ...rest, topic: topic ?? null, parent_id: parent, permission_overwrites: overwrites });
      this.dispatch('CHANNEL_CREATE', c, c.id);
      this.log(Audit.ChannelCreate, c.id, { options: { type: String(c.type) }, changes: [{ key: 'name', new_value: c.name }], reason });
      return c;
    });
    this.route('PATCH', `${g}/channels`, ({ body }) => {
      this.need(P.ManageChannels);
      const list = body as unknown as Json[];
      for (const entry of list) for (const [key, code] of [['id', 'CHANNEL_NOT_FOUND'], ['parent_id', 'INVALID_PARENT_CHANNEL'], ['preceding_sibling_id', 'INVALID_CHANNEL_ID']] as const) if (entry[key] && !this.channels.has(entry[key])) throw badForm(key, code);
      for (const entry of list) this.move(entry);
    });
    this.route('PATCH', '/channels/:channel', ({ params: [channel], body, reason }) => {
      const c = this.channel(channel!);
      this.need(P.ManageChannels, c.id);
      only(body!, 'type name topic url icon owner_id parent_id bitrate user_limit voice_connection_limit rtc_region rate_limit_per_user permission_overwrites nsfw nsfw_override content_warning_level content_warning_text default_auto_archive_duration default_thread_rate_limit_per_user available_tags default_reaction_emoji default_sort_order default_forum_layout flags', 'a channel');
      if (body!.type !== undefined && body!.type !== c.type) throw badForm('type', 'CHANNEL_TYPE_CANNOT_CHANGE');
      const { permission_overwrites: asked, ...rest } = this.channelBody(body!, c.type);
      if (rest.parent_id && !isCategory(this.channels.get(rest.parent_id) ?? { type: -1 })) throw badForm('parent_id', 'INVALID_PARENT_CHANNEL');
      const changes = Object.entries(rest).filter(([k, v]) => JSON.stringify(c[k]) !== JSON.stringify(v)).map(([key, v]) => ({ key, old_value: c[key], new_value: v }));
      if (asked) c.permission_overwrites = this.overwrites(asked, c.id, c.permission_overwrites);
      Object.assign(c, rest);
      this.dispatch('CHANNEL_UPDATE', c, c.id);
      if (changes.length) this.log(Audit.ChannelUpdate, c.id, { options: { type: String(c.type) }, changes, reason });
      return c;
    });
    this.route('DELETE', '/channels/:channel', ({ params: [channel], reason }) => {
      const c = this.channel(channel!);
      this.need(P.ManageChannels, c.id);
      this.dispatch('CHANNEL_DELETE', c, c.id);
      this.channels.delete(c.id);
      for (const child of this.guildChannels()) if (child.parent_id === c.id) child.parent_id = null;
      this.log(Audit.ChannelDelete, c.id, { options: { type: String(c.type) }, reason });
    });
    this.route('PUT', '/channels/:channel/permissions/:id', ({ params: [channel, target], body, reason }) => {
      const c = this.channel(channel!);
      only(body!, 'type allow deny id', 'an overwrite');
      const there = c.permission_overwrites!.find((o) => o.id === target);
      const [wanted] = this.overwrites([{ ...body!, id: target }], c.id, there ? [there] : []);
      c.permission_overwrites = [...c.permission_overwrites!.filter((o) => o !== there), wanted!];
      this.dispatch('CHANNEL_UPDATE', c, c.id);
      this.log(there ? Audit.ChannelOverwriteUpdate : Audit.ChannelOverwriteCreate, target!, { options: { id: target, type: wanted!.type, channel_id: c.id, ...(this.roles.get(target!) ? { role_name: this.roles.get(target!)!.name } : {}) }, changes: [{ key: 'allow', new_value: wanted!.allow }], reason });
    });
    this.route('DELETE', '/channels/:channel/permissions/:id', ({ params: [channel, target], reason }) => {
      const c = this.channel(channel!);
      this.need(P.ManageRoles, c.id);
      const there = c.permission_overwrites!.find((o) => o.id === target);
      if (!there) return;
      if (BigInt(there.deny) & ~this.permissions(this.bot.id, c.id)) throw forbidden();
      c.permission_overwrites = c.permission_overwrites!.filter((o) => o !== there);
      this.dispatch('CHANNEL_UPDATE', c, c.id);
      this.log(Audit.ChannelOverwriteDelete, target!, { options: { id: target, type: there.type, channel_id: c.id }, reason });
    });

    // --- the server ---
    this.route('GET', g, () => ({ ...this.guild, roles: [...this.roles.values()], emojis: [], stickers: [], channels: this.guildChannels(), member_count: this.members.size, online_count: 1 }));
    this.route('PATCH', g, ({ body, reason }) => {
      this.need(P.ManageGuild);
      only(body!, 'name icon banner splash embed_splash splash_card_alignment system_channel_id system_channel_flags afk_channel_id afk_timeout default_message_notifications verification_level mfa_level nsfw_level nsfw content_warning_level content_warning_text explicit_content_filter features message_history_cutoff password', 'a server');
      if (body!.verification_level !== undefined) range('verification_level', body!.verification_level, 0, 3);
      if (body!.explicit_content_filter !== undefined) range('explicit_content_filter', body!.explicit_content_filter, 0, 2);
      if (body!.default_message_notifications !== undefined) range('default_message_notifications', body!.default_message_notifications, 0, 1);
      if (body!.afk_timeout !== undefined) range('afk_timeout', body!.afk_timeout, 60, 3600);
      if (body!.system_channel_flags !== undefined) range('system_channel_flags', body!.system_channel_flags, 0, 1);
      if (body!.icon) {
        if (!/^data:image\/\w+;base64,/.test(body!.icon)) throw badForm('icon', 'INVALID_IMAGE_DATA');
        body!.icon = 'newicon';
      }
      Object.assign(this.guild, body);
      this.dispatch('GUILD_UPDATE', { ...this.guild, guild_id: this.guildId });
      this.log(Audit.GuildUpdate, this.guildId, { changes: Object.entries(body!).map(([key, v]) => ({ key, new_value: v })), reason });
      return this.guild;
    });

    // --- roles ---
    this.route('GET', `${g}/roles`, () => [...this.roles.values()]);
    this.route('POST', `${g}/roles`, ({ body, reason }) => {
      this.need(P.ManageRoles);
      only(body!, 'name color permissions icon unicode_emoji icon_source_role_id', 'a new role');
      const { permissions, ...rest } = this.roleBody(body!, body!.name ?? '');
      const r = this.addRole(rest.name, { color: rest.color ?? 0, position: 1, permissions: BigInt(permissions ?? this.everyone().permissions) });
      this.dispatch('GUILD_ROLE_CREATE', { guild_id: this.guildId, role: r });
      this.log(Audit.RoleCreate, r.id, { changes: [{ key: 'name', new_value: r.name }], reason });
      return r;
    });
    this.route('PATCH', `${g}/roles`, ({ body }) => {
      this.need(P.ManageRoles);
      const order = [...this.roles.values()].filter((r) => r.id !== this.guildId).sort((a, b) => (this.above(a, b) ? -1 : 1));
      const asked = new Map((body as unknown as { id: string; position?: number }[]).map((e) => [e.id, e.position]));
      for (const [roleId, position] of asked) {
        if (roleId === this.guildId) throw badForm('id', 'CANNOT_REORDER_EVERYONE_ROLE');
        const r = this.roles.get(roleId);
        if (!r) throw badForm('id', 'INVALID_ROLE_ID');
        if (!this.manages(r) && position !== undefined && position !== r.position) throw forbidden();
      }
      const at = (r: Role) => asked.get(r.id) ?? r.position;
      const slots = order.flatMap((r, i) => (this.manages(r) ? [i] : []));
      const sorted = slots.map((i) => order[i]!).sort((a, b) => at(b) - at(a) || order.indexOf(a) - order.indexOf(b));
      const next = [...order];
      slots.forEach((slot, k) => (next[slot] = sorted[k]!));
      const changed = next.filter((r, i) => r.position !== next.length - i);
      next.forEach((r, i) => (r.position = next.length - i));
      if (changed.length) this.dispatch('GUILD_ROLE_UPDATE_BULK', { guild_id: this.guildId, roles: changed });
      return undefined;
    });
    this.route('PATCH', `${g}/roles/:role`, ({ params: [roleId], body, reason }) => {
      this.need(P.ManageRoles);
      const r = role(roleId!);
      if (r.id !== this.guildId && !this.manages(r)) throw forbidden();
      only(body!, 'name color permissions icon unicode_emoji hoist hoist_position mentionable', 'a role');
      const patch = this.roleBody(body!, body!.name, r.permissions);
      const changes = Object.entries(patch).filter(([k, v]) => (r as unknown as Json)[k] !== v).map(([key, v]) => ({ key, old_value: (r as unknown as Json)[key], new_value: v }));
      Object.assign(r, r.id === this.guildId ? { permissions: patch.permissions ?? r.permissions } : patch);
      this.dispatch('GUILD_ROLE_UPDATE', { guild_id: this.guildId, role: r });
      this.log(Audit.RoleUpdate, r.id, { options: { role_name: r.name }, changes, reason });
      return r;
    });
    this.route('DELETE', `${g}/roles/:role`, ({ params: [roleId], reason }) => {
      this.need(P.ManageRoles);
      const r = role(roleId!);
      if (!this.manages(r)) throw forbidden();
      if (r.managed) throw new Refused(400, 'MANAGED_ROLE_CANNOT_BE_DELETED');
      this.roles.delete(r.id);
      for (const m of this.members.values()) m.roles = m.roles.filter((x) => x !== r.id);
      this.dispatch('GUILD_ROLE_DELETE', { guild_id: this.guildId, role_id: r.id });
      this.log(Audit.RoleDelete, r.id, { reason });
    });

    // --- members ---
    this.route('GET', `${g}/members`, ({ query }) => {
      range('limit', Number(query.limit ?? 1), 1, 1000);
      return [...this.members.values()].sort((a, b) => older(a.user.id, b.user.id)).filter((m) => !query.after || older(m.user.id, query.after) > 0).slice(0, Number(query.limit ?? 1));
    });
    this.route('GET', `${g}/members/@me`, () => member(this.bot.id));
    this.route('GET', `${g}/members/:user`, ({ params: [user] }) => member(user!));
    this.route('PATCH', `${g}/members/@me`, ({ body }) => {
      only(body!, 'nick avatar banner bio pronouns accent_color profile_flags mention_flags', 'the own membership');
      const patch: Json = {};
      // Without the permission the name simply stays.
      if (body!.nick !== undefined && this.can(P.ChangeNickname)) patch.nick = body!.nick || null;
      if (body!.avatar !== undefined) {
        if (body!.avatar && !/^data:image\/\w+;base64,/.test(body!.avatar)) throw badForm('avatar', 'INVALID_IMAGE_DATA');
        patch.avatar = body!.avatar ? 'serveravatar' : null;
      }
      return this.setMember(this.bot.id, patch);
    });
    this.route('PATCH', `${g}/members/:user`, ({ params: [user], body, reason }) => {
      const m = member(user!);
      only(body!, 'nick roles mute deaf communication_disabled_until timeout_reason channel_id connection_id', 'a member');
      if (body!.nick !== undefined) {
        this.need(P.ManageNicknames);
        this.outranks(user!);
        if (body!.nick) length('nick', body!.nick, 1, 32);
      }
      if (body!.communication_disabled_until !== undefined) {
        this.need(P.ModerateMembers);
        this.outranks(user!);
        if (this.permissions(user!) & P.Administrator) throw forbidden();
      }
      if (body!.channel_id !== undefined) {
        this.need(P.MoveMembers);
        if (!this.voice.has(user!)) throw badForm('channel_id', 'USER_NOT_IN_VOICE');
        this.setVoice(user!, body!.channel_id);
      }
      if (body!.roles) {
        if (body!.roles.includes(this.guildId)) throw badForm('roles', 'INVALID_ROLE_ID');
        this.need(P.ManageRoles);
        for (const r of new Set([...body!.roles, ...m.roles].filter((x: string) => body!.roles.includes(x) !== m.roles.includes(x)))) if (!this.manages(role(r))) throw forbidden();
      }
      const { channel_id: _c, connection_id: _n, timeout_reason: _t, ...patch } = body!;
      if (!Object.keys(patch).length) return m;
      const changes = Object.entries(patch).map(([key, v]) => ({ key, old_value: (m as unknown as Json)[key], new_value: v }));
      this.setMember(user!, patch);
      this.log(patch.roles ? Audit.MemberRoleUpdate : Audit.MemberUpdate, user!, { changes, reason });
      return m;
    });
    this.route('DELETE', `${g}/members/:user`, ({ params: [user], reason }) => {
      member(user!);
      this.need(P.KickMembers);
      this.outranks(user!);
      this.takeOut(user!);
      this.log(Audit.MemberKick, user!, { reason });
    });
    const give = (on: boolean) => ({ params: [user, roleId], reason }: Call) => {
      const m = member(user!);
      this.need(P.ManageRoles);
      const r = role(roleId!);
      if (!this.manages(r)) throw forbidden();
      if (m.roles.includes(r.id) === on) return;
      const before = m.roles;
      this.setMember(user!, { roles: on ? [...before, r.id] : before.filter((x) => x !== r.id) });
      this.log(Audit.MemberRoleUpdate, user!, { options: { role_name: r.name }, changes: [{ key: 'roles', old_value: before, new_value: m.roles }], reason });
    };
    this.route('PUT', `${g}/members/:user/roles/:role`, give(true));
    this.route('DELETE', `${g}/members/:user/roles/:role`, give(false));

    // --- bans ---
    this.route('GET', `${g}/bans`, () => {
      this.need(P.BanMembers);
      return [...this.bans].map(([user, ban]) => ({ user: this.users.get(user), ...ban }));
    });
    this.route('GET', `${g}/bans/:user`, ({ params: [user] }) => {
      this.need(P.BanMembers);
      const ban = this.bans.get(user!);
      if (!ban) throw new Refused(404, 'UNKNOWN_BAN');
      return { user: this.users.get(user!), ...ban };
    });
    this.route('PUT', `${g}/bans/:user`, ({ params: [user], body, reason }) => {
      this.need(P.BanMembers);
      if (body) only(body, 'delete_message_seconds delete_message_days reason ban_duration_seconds', 'a ban');
      if (!this.users.has(user!)) throw new Refused(404, 'UNKNOWN_USER');
      if (this.members.has(user!)) this.outranks(user!);
      this.bans.set(user!, { reason: body?.reason ?? reason, moderator_id: this.bot.id, banned_at: iso(), expires_at: null });
      if (this.members.has(user!)) this.takeOut(user!);
      const since = Date.now() - (body?.delete_message_seconds ?? 0) * 1000;
      if (body?.delete_message_seconds) for (const [channel, list] of this.messages) this.messages.set(channel, list.filter((m) => m.author.id !== user || Date.parse(m.timestamp) < since));
      this.dispatch('GUILD_BAN_ADD', { guild_id: this.guildId, user: { id: user } });
      this.log(Audit.MemberBanAdd, user!, { reason });
    });
    this.route('DELETE', `${g}/bans/:user`, ({ params: [user], reason }) => {
      this.need(P.BanMembers);
      if (!this.bans.delete(user!)) throw badForm('user_id', 'USER_IS_NOT_BANNED');
      this.dispatch('GUILD_BAN_REMOVE', { guild_id: this.guildId, user: { id: user } });
      this.log(Audit.MemberBanRemove, user!, { reason });
    });

    // --- emojis ---
    this.route('GET', `${g}/emojis`, () => [...this.emojis.values()]);
    this.route('POST', `${g}/emojis`, ({ body, reason }) => {
      this.need(P.CreateGuildExpressions);
      only(body!, 'name image', 'a new emoji');
      if (!/^\w{2,32}$/.test(body!.name)) throw badForm('name', 'INVALID_EMOJI_NAME');
      const data = /^data:image\/(\w+);base64,(.+)$/s.exec(body!.image);
      if (!data) throw badForm('image', 'INVALID_IMAGE_DATA');
      if (Buffer.from(data[2]!, 'base64').length > 512 * 1024) throw badForm('image', 'FILE_SIZE_TOO_LARGE');
      const e = { id: id(), name: body!.name as string, animated: data[1] === 'gif', nsfw: false, user: this.bot };
      this.emojis.set(e.id, e);
      const { user: _user, ...bare } = e;
      this.dispatch('GUILD_EMOJIS_UPDATE', { guild_id: this.guildId, emojis: [...this.emojis.values()].map(({ user: _u, ...x }) => x) });
      this.log(Audit.EmojiCreate, e.id, { changes: [{ key: 'name', new_value: e.name }], reason });
      return bare;
    });

    this.route('DELETE', `${g}/emojis/:emoji`, ({ params: [emoji], reason }) => {
      const e = this.emojis.get(emoji!);
      if (!e) throw new Refused(404, 'UNKNOWN_EMOJI');
      this.need(e.user.id === this.bot.id ? P.CreateGuildExpressions : P.ManageGuildExpressions);
      this.emojis.delete(e.id);
      this.dispatch('GUILD_EMOJIS_UPDATE', { guild_id: this.guildId, emojis: [...this.emojis.values()].map(({ user: _u, ...x }) => x) });
      this.log(Audit.EmojiDelete, e.id, { changes: [{ key: 'name', old_value: e.name }], reason });
      return undefined;
    });

    // --- webhooks ---
    this.route('POST', '/channels/:channel/webhooks', ({ params: [channel], body }) => {
      const c = this.channel(channel!);
      this.need(P.ManageWebhooks, c.id);
      only(body!, 'name avatar', 'a new webhook');
      length('name', body!.name, 1, 80);
      const hook = { id: id(), type: 1, guild_id: this.guildId, channel_id: c.id, name: body!.name, avatar: null, token: `hook${id()}`, user: this.bot };
      this.webhooks.set(hook.id, hook);
      return hook;
    });
    this.route('POST', '/webhooks/:hook/:token', (c) => {
      const hook = this.webhooks.get(c.params[0]!);
      if (!hook || hook.token !== c.params[1]) throw new Refused(404, 'UNKNOWN_WEBHOOK');
      const channel = this.channels.get(hook.channel_id)!;
      const { attachments } = this.checkBody(c, channel, ' username avatar_url');
      const body = c.body!;
      if (body.username !== undefined) length('username', body.username, 1, 80);
      const author: User = { ...this.addUser(body.username ?? hook.name), id: hook.id, bot: true };
      const m = this.store(channel, author, { content: body.content ?? '', embeds: body.embeds, attachments: attachments ?? [], mentions: body.allowed_mentions, webhook_id: hook.id });
      return c.query.wait === 'true' ? this.shown(m) : undefined;
    }, true);
    const dropHook = ({ params: [hook] }: Call) => {
      if (!this.webhooks.delete(hook!)) throw new Refused(404, 'UNKNOWN_WEBHOOK');
    };
    this.route('DELETE', '/webhooks/:hook', dropHook);
    this.route('DELETE', '/webhooks/:hook/:token', dropHook, true);
  }

  // --- what people do in the app ---

  /** Somebody writes a message in a channel, or to Ordis in private when no channel is named. */
  say(user: User, channel: Channel | null, content: string, more: { reply?: Message; files?: (string | { name: string; bytes: Uint8Array; type?: string })[] } = {}): Message {
    // The app runs these itself and never sends them as a message.
    if (/^\/(nick|kick|ban|msg|me|spoiler|tts|saved|favorites|sticker|gif)(\s|$)/.test(content)) throw new Error(`Fluxer's app keeps ${content.split(' ')[0]} for itself`);
    const where = channel ?? this.dmOf(user);
    const attachments = (more.files ?? []).map((f) => {
      const { name, bytes, type } = typeof f === 'string' ? { name: f, bytes: DOT, type: 'image/png' } : { type: 'image/png', ...f };
      const fileId = id();
      this.files.set(fileId, Buffer.from(bytes));
      return { id: fileId, filename: name, title: null, description: null, content_type: type, content_hash: null, size: bytes.length, url: `${this.url}/media/attachments/${where.id}/${fileId}/${name}`, proxy_url: `${this.url}/media/attachments/${where.id}/${fileId}/${name}`, width: 1, height: 1, placeholder: null, flags: 0, nsfw: false, duration: null, waveform: null, expires_at: null, expired: null };
    });
    return this.store(where, user, { content, attachments, ...(more.reply ? { message_reference: { message_id: more.reply.id } } : {}) });
  }

  /** Taps a reaction: puts it down, or takes the own one away again. */
  tap(user: User, message: Message, emoji: string): void {
    const entry = (this.reactions.get(message.id) ?? []).find((r) => r.emoji.name === emoji || r.emoji.id === emoji);
    if (!entry) throw new Error(`there is no ${emoji} under the message, only ${this.under(message).join(' ') || 'nothing'}`);
    this.setReaction(message, user.id, entry.emoji, !entry.users.includes(user.id));
  }

  /** The reactions the bot put under a message, in their order. */
  under(message: Message): string[] {
    return (this.reactions.get(message.id) ?? []).filter((r) => r.users.includes(this.bot.id)).map((r) => r.emoji.name);
  }

  /** Somebody deletes a message in the app. */
  deleteMessage(user: User, message: Message): void {
    this.remove(message, user.id);
  }

  edit(message: Message, content: string): void {
    message.content = content;
    message.edited_timestamp = iso();
    const channel = this.channels.get(message.channel_id)!;
    this.dispatch('MESSAGE_UPDATE', { ...this.shown(message), channel_type: channel.type, ...(channel.guild_id ? { guild_id: this.guildId, ...this.memberFields(message.author.id) } : {}) }, channel.id);
  }

  /** Joins a voice channel, moves to another one, or leaves (null). */
  speak(user: User, channel: Channel | null): void {
    this.setVoice(user.id, channel?.id ?? null);
  }

  leave(user: User): void {
    this.takeOut(user.id);
  }

  deleteChannel(user: User, channel: Channel): void {
    this.dispatch('CHANNEL_DELETE', channel, channel.id);
    this.channels.delete(channel.id);
    this.log(Audit.ChannelDelete, channel.id, { by: user.id, options: { type: String(channel.type) } });
  }
}

/** A body as JSON, or a form with files. */
async function readBody(raw: Buffer, type: string): Promise<Pick<Call, 'body' | 'files'>> {
  if (!raw.length) return { body: null, files: [] };
  if (type.startsWith('application/x-www-form-urlencoded')) return { body: Object.fromEntries(new URLSearchParams(raw.toString('utf8'))), files: [] };
  if (!type.startsWith('multipart/form-data')) return { body: JSON.parse(raw.toString('utf8')) as Json, files: [] };
  const form = await new Response(new Uint8Array(raw), { headers: { 'content-type': type } }).formData();
  const files: Upload[] = [];
  for (const [key, value] of form) {
    const n = /^files\[(\d+)\]$/.exec(key)?.[1];
    if (n !== undefined && value instanceof File) files[Number(n)] = { name: value.name, size: value.size, bytes: Buffer.from(await value.arrayBuffer()) };
  }
  const payload = form.get('payload_json');
  return { body: typeof payload === 'string' ? (JSON.parse(payload) as Json) : null, files };
}

/** Waits until something is there, and says what was missing when it never comes. */
export async function until<T>(find: () => T, what: string, ms = 5000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const found = find();
    if (found) return found as NonNullable<T>;
    if (Date.now() > end) throw new Error(`waited ${ms} ms in vain for ${what}`);
    await sleep(5);
  }
}
