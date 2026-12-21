import { AuditLogEvent, type Client, Events, type Guild } from 'discord.js';
import { auditEntry } from './audit.js';
import type { Json } from './render.js';
import { withColours } from './rest.js';

/**
 * Fluxer's gateway speaks Discord's protocol: the same opcodes, and events of the same names. Where an event is shaped differently it is
 * changed here, in the `raw` event discord.js emits before it reads a packet; where Fluxer has an event Discord doesn't know, it is
 * taken apart or left out. Only events of the list below reach discord.js, so a new one of Fluxer's can't trip it.
 */

export interface ReactionEvent {
  added: boolean;
  userId: string;
  channelId: string;
  messageId: string;
  guildId: string | null;
  emoji: { name: string; id: string | null };
}

export interface GatewayHooks {
  /** Someone reacted, or took a reaction back (Ordis's own are left out). */
  reaction(event: ReactionEvent): void;
  /** These messages are gone. */
  deleted(messageIds: string[]): void;
  /** Someone cleared a message's reactions: all of them, or those with one emoji. */
  cleared(messageId: string, emoji: ReactionEvent['emoji'] | null): void;
}

interface Packet {
  t: string | null;
  d: Json;
}

const PASSED: ReadonlySet<string> = new Set([
  'READY', 'RESUMED', 'RATE_LIMITED', 'USER_UPDATE',
  'GUILD_CREATE', 'GUILD_UPDATE', 'GUILD_DELETE', 'GUILD_AUDIT_LOG_ENTRY_CREATE', 'GUILD_BAN_ADD', 'GUILD_BAN_REMOVE',
  'GUILD_ROLE_CREATE', 'GUILD_ROLE_UPDATE', 'GUILD_ROLE_DELETE', 'GUILD_EMOJIS_UPDATE',
  'GUILD_MEMBER_ADD', 'GUILD_MEMBER_UPDATE', 'GUILD_MEMBER_REMOVE', 'GUILD_MEMBERS_CHUNK',
  'CHANNEL_CREATE', 'CHANNEL_UPDATE', 'CHANNEL_DELETE', 'CHANNEL_PINS_UPDATE',
  'THREAD_CREATE', 'THREAD_UPDATE', 'THREAD_DELETE', 'THREAD_LIST_SYNC', 'THREAD_MEMBER_UPDATE',
  'MESSAGE_CREATE', 'MESSAGE_UPDATE', 'MESSAGE_DELETE', 'MESSAGE_DELETE_BULK',
  'MESSAGE_REACTION_ADD', 'MESSAGE_REACTION_REMOVE', 'MESSAGE_REACTION_REMOVE_ALL', 'MESSAGE_REACTION_REMOVE_EMOJI',
  'VOICE_STATE_UPDATE',
]);

/** An audit entry about a deleted message waits this long for the event that says who had written it. */
const AUDIT_WAIT_MS = 2000;
const KEPT_AUTHORS = 500;

/** A link in the channel list and a person's own notes: channel types only Fluxer has. */
const isForeign = (channel: Json): boolean => channel.type === 998 || channel.type === 999;
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);

/** An emoji of a server as discord.js compares it: Fluxer's have no roles of their own and can always be used. */
export const wholeEmoji = (emoji: Json): Json => ({ roles: [], require_colons: true, managed: false, available: true, ...emoji });

/** What discord.js keeps to itself but the conversion needs: its managers' `_add`, and the way packets are handled. */
interface Internals {
  members: { _add(data: Json): unknown };
}
interface Dispatcher {
  shards: Map<number, unknown>;
  handlePacket(packet?: Packet, shard?: unknown): boolean;
}

/** The voice connections of each member: on Fluxer one person can be in voice with several apps at once. */
export class VoiceConnections {
  private readonly byMember = new Map<string, Map<string, Json>>();

  private key = (guildId: unknown, userId: unknown) => `${String(guildId)}:${String(userId)}`;

  /** All connections of a server, as Fluxer lists them when Ordis connects; back comes one state per member. */
  reset(guildId: string, states: Json[]): Json[] {
    for (const key of this.byMember.keys()) if (key.startsWith(`${guildId}:`)) this.byMember.delete(key);
    const latest = new Map<string, Json>();
    for (const s of states) latest.set(String(s.user_id), this.update({ ...s, guild_id: guildId }));
    return [...latest.values()];
  }

  /** One connection changed: the state its member is in now. Leaving with one app is no leaving while another one is still there. */
  update(state: Json): Json {
    const key = this.key(state.guild_id, state.user_id);
    const connections = this.byMember.get(key) ?? new Map<string, Json>();
    const id = String(state.connection_id ?? state.session_id ?? '');
    connections.delete(id);
    if (state.channel_id) {
      connections.set(id, state);
      this.byMember.set(key, connections);
      return state;
    }
    if (connections.size) return [...connections.values()].at(-1)!;
    this.byMember.delete(key);
    return state;
  }
}

/** Reads the whole member list, as Discord sends it on its own: Fluxer only sends Ordis and the people in voice. */
export async function loadMembers(guild: Guild): Promise<number> {
  const before = new Set(guild.members.cache.keys());
  const found = new Set<string>();
  for (let after: string | undefined; ; ) {
    const page = await guild.members.list({ limit: 1000, ...(after ? { after } : {}) });
    for (const id of page.keys()) found.add(id);
    after = page.lastKey();
    if (page.size < 1000 || !after) break;
  }
  // Who left while Ordis was away is still remembered from before.
  guild.members.cache.sweep((m) => before.has(m.id) && !found.has(m.id));
  return found.size;
}

export function connectGateway(client: Client, guildId: string, hooks: GatewayHooks): void {
  const ws = client.ws as unknown as Dispatcher;
  const voice = new VoiceConnections();
  /** Who wrote the messages that were deleted lately. */
  const authors = new Map<string, string>();
  const wrote = (messageId: string, authorId: string) => {
    authors.set(messageId, authorId);
    if (authors.size > KEPT_AUTHORS) authors.delete(authors.keys().next().value!);
  };
  const drop = (packet: Packet) => {
    packet.t = 'FLUXER_ONLY';
  };

  const guildCreate = (d: Json): void => {
    const id = String(d.id);
    Object.assign(d, d.properties ?? {}, { id });
    delete d.properties;
    d.channels = list(d.channels).filter((c) => !isForeign(c)).map((c) => ({ ...c, guild_id: id }));
    d.roles = list(d.roles).map(withColours);
    d.emojis = list(d.emojis).map(wholeEmoji);
    d.voice_states = voice.reset(id, list(d.voice_states));
    const guild = client.guilds.cache.get(id);
    if (guild) {
      // The members it names are added to the known ones: read as they are, discord.js would forget everyone else.
      for (const m of list(d.members)) (guild as unknown as Internals).members._add(m);
      delete d.members;
      // A server that was available all along is read again as well.
      guild.available = false;
    }
    if (id === guildId && !d.unavailable) {
      setImmediate(() => {
        const joined = client.guilds.cache.get(id);
        if (joined) loadMembers(joined).catch((err) => console.warn('[fluxer] could not read the member list:', err instanceof Error ? err.message : err));
      });
    }
  };

  const audit = (d: Json): Json | null => auditEntry(d, (id) => authors.get(id), (id) => client.guilds.cache.get(String(d.guild_id))?.roles.cache.get(id)?.name);

  /** Several events in one, handed on one by one. */
  const split = (packet: Packet, shard: unknown, name: string, entries: Json[]): void => {
    drop(packet);
    for (const d of entries) ws.handlePacket({ t: name, d }, shard);
  };

  const convert = (packet: Packet, shard: unknown): void => {
    const d = packet.d;
    switch (packet.t) {
      case 'READY':
        d.application ??= { id: (d.user as Json).id, flags: 0 };
        return;
      case 'GUILD_CREATE':
        return guildCreate(d);
      case 'GUILD_ROLE_CREATE':
      case 'GUILD_ROLE_UPDATE':
        d.role = withColours(d.role as Json);
        return;
      case 'GUILD_ROLE_UPDATE_BULK':
        return split(packet, shard, 'GUILD_ROLE_UPDATE', list(d.roles).map((role) => ({ guild_id: d.guild_id, role: withColours(role) })));
      case 'CHANNEL_UPDATE_BULK':
        return split(packet, shard, 'CHANNEL_UPDATE', list(d.channels).filter((c) => !isForeign(c)).map((c) => ({ guild_id: d.guild_id, ...c })));
      case 'CHANNEL_CREATE':
      case 'CHANNEL_UPDATE':
      case 'CHANNEL_DELETE':
        // Private conversations are looked up when they are needed; Discord doesn't announce them to bots either.
        if (isForeign(d) || !d.guild_id) drop(packet);
        return;
      case 'GUILD_EMOJIS_UPDATE':
        d.emojis = list(d.emojis).map(wholeEmoji);
        return;
      case 'GUILD_AUDIT_LOG_ENTRY_CREATE': {
        // Discord writes nothing down when a bot deletes a single message; the deletion itself is logged with the text all the same.
        if (d.action_type === AuditLogEvent.MessageDelete && String(d.user_id) === client.user?.id) return drop(packet);
        if (d.action_type === AuditLogEvent.MessageDelete && !authors.has(String(d.target_id))) {
          drop(packet);
          setTimeout(() => {
            const entry = audit(d);
            if (entry) ws.handlePacket({ t: 'GUILD_AUDIT_LOG_ENTRY_CREATE', d: entry }, shard);
          }, AUDIT_WAIT_MS).unref();
          return;
        }
        const entry = audit(d);
        if (entry) packet.d = entry;
        else drop(packet);
        return;
      }
      case 'VOICE_STATE_UPDATE':
        if (d.guild_id) packet.d = voice.update(d);
        else drop(packet);
        return;
      case 'MESSAGE_DELETE': {
        hooks.deleted([String(d.id)]);
        // Fluxer says what the message was: for the audit log that is as good as having seen it.
        const channel = client.channels.cache.get(String(d.channel_id));
        const author = d.author_id ?? (channel?.isTextBased() ? channel.messages.cache.get(String(d.id))?.author?.id : null);
        if (author) wrote(String(d.id), String(author));
        if (channel?.isTextBased() && typeof d.content === 'string' && d.author_id && !channel.messages.cache.has(String(d.id))) {
          (channel.messages as unknown as Internals['members'])._add({ id: d.id, channel_id: d.channel_id, guild_id: d.guild_id, type: 0, content: d.content, author: { id: d.author_id }, attachments: [], embeds: [] });
        }
        return;
      }
      case 'MESSAGE_DELETE_BULK':
        return hooks.deleted((d.ids as string[]).map(String));
      case 'MESSAGE_REACTION_ADD':
      case 'MESSAGE_REACTION_REMOVE': {
        const emoji = d.emoji as Json;
        if (d.user_id !== client.user?.id) {
          hooks.reaction({
            added: packet.t === 'MESSAGE_REACTION_ADD',
            userId: String(d.user_id),
            channelId: String(d.channel_id),
            messageId: String(d.message_id),
            guildId: d.guild_id ? String(d.guild_id) : null,
            emoji: { name: String(emoji.name), id: emoji.id ? String(emoji.id) : null },
          });
        }
        // Only a message discord.js knows keeps count of its reactions; for others it would remember an empty shell.
        const channel = client.channels.cache.get(String(d.channel_id));
        if (!channel?.isTextBased() || !channel.messages.cache.has(String(d.message_id))) drop(packet);
        return;
      }
      case 'MESSAGE_REACTION_REMOVE_ALL':
        return hooks.cleared(String(d.message_id), null);
      case 'MESSAGE_REACTION_REMOVE_EMOJI': {
        const emoji = d.emoji as Json;
        return hooks.cleared(String(d.message_id), { name: String(emoji.name), id: emoji.id ? String(emoji.id) : null });
      }
      default:
        if (!PASSED.has(packet.t ?? '')) drop(packet);
    }
  };

  // First in line: everything else that listens to raw packets sees them converted.
  client.prependListener(Events.Raw, (packet: Packet, shardId: number) => {
    try {
      convert(packet, ws.shards.get(shardId));
    } catch (err) {
      console.error(`[fluxer] could not read the event ${packet.t}:`, err);
      drop(packet);
    }
  });

  // An event of a shape nobody expected is logged and left out; it must not end the process.
  const handle = ws.handlePacket.bind(ws);
  ws.handlePacket = (packet, shard) => {
    try {
      return handle(packet, shard);
    } catch (err) {
      console.error(`[fluxer] could not handle the event ${packet?.t}:`, err);
      return false;
    }
  };
}
