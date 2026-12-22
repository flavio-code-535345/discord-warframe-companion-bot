import {
  type APIEmbed,
  ChannelType,
  type Guild,
  type GuildChannelCreateOptions,
  type GuildChannelEditOptions,
  type GuildMember,
  type NonThreadGuildBasedChannel,
  OverwriteType,
  PermissionFlagsBits,
  Routes,
  type Webhook,
} from 'discord.js';
import type { GuildSettings, Store } from '../db.js';
import { permissionLabels } from '../discord/permissions.js';
import { restoreMoves } from '../fluxer/order.js';
import { onFluxer, realPermissions } from '../platform.js';
import { type BackupChannel, type BackupOverwrite, type ServerBackup, isForeign } from './snapshot.js';

/**
 * Rebuilds a server from a snapshot. Two modes:
 * - "missing" (default): only recreates roles, channels, emojis and bans that no longer exist. Nothing that's
 *   still there is touched, so running it on a healthy server changes nothing.
 * - "sync": also resets existing roles, channels and server settings to how they were in the backup.
 * Nothing is ever deleted. IDs from the backup are mapped to the live (or newly created) objects.
 *
 * A backup of a server on the other service (Discord, Fluxer) moves the server over: roles, channels, emojis, messages and Ordis's
 * channel settings. People have other IDs there, so its bans and the permissions of single members are left out.
 *
 * In another server than its own a backup finds what is there by name (`counterparts`), so a restore that was cut short is finished by
 * running it again, and doesn't make everything twice.
 */
export type RestoreMode = 'missing' | 'sync';

export interface RestoreOptions {
  mode: RestoreMode;
  bans: boolean;
  messages: boolean;
}

export interface CurrentState {
  guildId: string;
  /** The live IDs, and those of the backup that have a counterpart in the server. */
  roleIds: Set<string>;
  channelIds: Set<string>;
  /** Channels of the backup whose counterpart in another server has no message yet. */
  emptyChannelIds?: Set<string>;
  emojiNames: Set<string>;
  banIds: Set<string>;
}

export interface RestorePlan {
  rolesCreate: string[];
  rolesUpdate: string[];
  /** Bot/integration roles that are gone: they come back when that bot is re-invited. */
  rolesSkipped: string[];
  channelsCreate: string[];
  channelsUpdate: string[];
  emojisCreate: string[];
  bansAdd: number;
  messageChannels: number;
}

export function planRestore(current: CurrentState, backup: ServerBackup, opts: RestoreOptions): RestorePlan {
  const plan: RestorePlan = { rolesCreate: [], rolesUpdate: [], rolesSkipped: [], channelsCreate: [], channelsUpdate: [], emojisCreate: [], bansAdd: 0, messageChannels: 0 };
  for (const r of backup.roles) {
    if (r.everyone) continue;
    const exists = current.roleIds.has(r.id);
    if (r.managed) {
      if (!exists) plan.rolesSkipped.push(r.name);
    } else if (!exists) plan.rolesCreate.push(r.name);
    else if (opts.mode === 'sync') plan.rolesUpdate.push(r.name);
  }
  for (const c of backup.channels) {
    const exists = current.channelIds.has(c.id);
    if (!exists) plan.channelsCreate.push(c.name);
    else if (opts.mode === 'sync') plan.channelsUpdate.push(c.name);
    if (opts.messages && c.messages?.length && (!exists || current.emptyChannelIds?.has(c.id))) plan.messageChannels++;
  }
  plan.emojisCreate = backup.emojis.filter((e) => !current.emojiNames.has(e.name)).map((e) => e.name);
  if (opts.bans && !isForeign(backup)) plan.bansAdd = backup.bans.filter((b) => !current.banIds.has(b.id)).length;
  return plan;
}

/** What of a backup is in the server: its ID in the backup → its ID now. */
export interface Counterparts {
  roles: Map<string, string>;
  channels: Map<string, string>;
}

/** A name without what a service may change about it when it makes a text channel: capitals, spaces and most punctuation. */
const plainName = (name: string): string => name.toLowerCase().replace(/\s+/g, '-').replace(/[!-,/:-@[-^`{-~]/g, '');

/** Hands out the things of a list by key, each one once. */
function handOut<T>(list: T[], keyOf: (item: T) => string): (key: string) => T | undefined {
  const left = new Map<string, T[]>();
  for (const item of list) left.set(keyOf(item), [...(left.get(keyOf(item)) ?? []), item]);
  return (key) => left.get(key)?.shift();
}

/**
 * Finds what of a backup is in the server. In its own server that is what has the same ID. Another server gave everything other IDs:
 * there a role counts by its name, and a channel by its name, its kind and its category.
 */
export function counterparts(guild: Guild, backup: ServerBackup): Counterparts {
  const live = [...guild.channels.cache.values()].filter((c): c is NonThreadGuildBasedChannel => !c.isThread());
  const roles = new Map(backup.roles.filter((r) => !r.everyone && guild.roles.cache.has(r.id)).map((r) => [r.id, r.id]));
  const channels = new Map(backup.channels.filter((c) => live.some((l) => l.id === c.id)).map((c) => [c.id, c.id]));
  if (backup.guild.id === guild.id) return { roles, channels };

  const lowestFirst = (a: { position: number }, b: { position: number }) => a.position - b.position;
  const role = handOut([...guild.roles.cache.values()].filter((r) => r.id !== guild.id && !r.managed && !roles.has(r.id)).sort(lowestFirst), (r) => r.name);
  for (const r of backup.roles.filter((x) => !x.everyone && !x.managed && !roles.has(x.id)).sort(lowestFirst)) {
    const found = role(r.name);
    if (found) roles.set(r.id, found.id);
  }

  const key = (parent: string | null, type: ChannelType, name: string) => `${parent ?? ''} ${type} ${plainName(name)}`;
  const channel = handOut(live.filter((c) => !channels.has(c.id)).sort((a, b) => a.rawPosition - b.rawPosition), (c) => key(c.parentId ?? null, c.type, c.name));
  for (const c of [...backup.channels].sort((a, b) => Number(b.type === ChannelType.GuildCategory) - Number(a.type === ChannelType.GuildCategory) || a.position - b.position)) {
    // In a category that isn't there, nothing is.
    if (channels.has(c.id) || (c.parentId && !channels.has(c.parentId))) continue;
    const parent = c.parentId ? channels.get(c.parentId)! : null;
    const fallback = COMMUNITY_FALLBACK[c.type];
    const found = channel(key(parent, c.type, c.name)) ?? (fallback === undefined ? undefined : channel(key(parent, fallback, c.name)));
    if (found) channels.set(c.id, found.id);
  }
  return { roles, channels };
}

/** The channels of a backup whose counterpart in another server was made, but never got its messages. */
const emptyCopies = (guild: Guild, backup: ServerBackup, there: Counterparts): Set<string> =>
  new Set(
    backup.guild.id === guild.id
      ? []
      : [...there.channels].filter(([, id]) => {
          const c = guild.channels.cache.get(id);
          return c && 'lastMessageId' in c && c.lastMessageId === null;
        }).map(([old]) => old),
  );

export async function currentState(guild: Guild, backup: ServerBackup): Promise<CurrentState> {
  await Promise.all([guild.roles.fetch(), guild.channels.fetch(), guild.emojis.fetch()]);
  const bans = await guild.bans.fetch().catch(() => null);
  const there = counterparts(guild, backup);
  return {
    guildId: guild.id,
    roleIds: new Set([...guild.roles.cache.keys(), ...there.roles.keys()]),
    channelIds: new Set([...[...guild.channels.cache.values()].filter((c) => !c.isThread()).map((c) => c.id), ...there.channels.keys()]),
    emptyChannelIds: emptyCopies(guild, backup, there),
    emojiNames: new Set([...guild.emojis.cache.values()].map((e) => e.name ?? '')),
    banIds: new Set(bans?.keys() ?? []),
  };
}

export interface RestoreResult {
  rolesCreated: number;
  rolesUpdated: number;
  channelsCreated: number;
  channelsUpdated: number;
  emojisCreated: number;
  bansAdded: number;
  messagesPosted: number;
  /** Old (backup) channel ID → live channel ID, for everything that maps. */
  channelMap: Map<string, string>;
  /** The same for roles. */
  roleMap: Map<string, string>;
  /** What this restore made, by its old ID. A channel that one before it made, and then was cut short, counts until it has a message. */
  made: { roles: Set<string>; channels: Set<string> };
  errors: string[];
}

/** Points the mentions of channels and roles in a text, and the server's own emojis, at what they are after a restore. */
export const mentionsNow =
  (guild: Guild, { channelMap, roleMap }: Pick<RestoreResult, 'channelMap' | 'roleMap'>) =>
  (text: string): string =>
    text
      .replace(/<(#|@&)(\d+)>/g, (all, kind: string, id: string) => {
        const now = (kind === '#' ? channelMap : roleMap).get(id);
        return now ? `<${kind}${now}>` : all;
      })
      .replace(/<(a?):(\w{2,32}):(\d+)>/g, (all, _animated: string, name: string, id: string) => {
        const now = guild.emojis.cache.has(id) ? undefined : [...guild.emojis.cache.values()].find((e) => e.name === name);
        return now ? `<${now.animated ? 'a' : ''}:${name}:${now.id}>` : all;
      });

/** Whether Ordis can restore everything: only an administrator gives others every permission, and sees every private category. */
export const canRestoreAll = (me: GuildMember): boolean => me.guild.ownerId === me.id || me.permissions.has(PermissionFlagsBits.Administrator);

/** Types that need the Community feature on Discord, with the closest type that doesn't. */
const COMMUNITY_FALLBACK: Partial<Record<ChannelType, ChannelType>> = {
  [ChannelType.GuildAnnouncement]: ChannelType.GuildText,
  [ChannelType.GuildForum]: ChannelType.GuildText,
  [ChannelType.GuildStageVoice]: ChannelType.GuildVoice,
};

const isVoice = (t: ChannelType) => t === ChannelType.GuildVoice || t === ChannelType.GuildStageVoice;
const hasTopic = (t: ChannelType) => t === ChannelType.GuildText || t === ChannelType.GuildAnnouncement || t === ChannelType.GuildForum;

export async function restoreBackup(
  guild: Guild,
  backup: ServerBackup,
  opts: RestoreOptions,
  store: Store,
  onProgress: (step: string) => Promise<void> | void = () => {},
): Promise<RestoreResult> {
  const reason = 'Cephalon Ordis: restore from backup';
  const result: RestoreResult = { rolesCreated: 0, rolesUpdated: 0, channelsCreated: 0, channelsUpdated: 0, emojisCreated: 0, bansAdded: 0, messagesPosted: 0, channelMap: new Map(), roleMap: new Map([[backup.guild.id, guild.id]]), made: { roles: new Set(), channels: new Set() }, errors: [] };
  const fail = (what: string, err: unknown) => result.errors.push(`${what}: ${(err as Error).message}`);
  await Promise.all([guild.roles.fetch(), guild.channels.fetch(), guild.emojis.fetch()]);
  const me = await guild.members.fetchMe();
  const foreign = isForeign(backup);
  const there = counterparts(guild, backup);
  const empty = emptyCopies(guild, backup, there);
  // Nobody can give what they don't have themselves: a role or a channel is made without those permissions, and the report names them.
  const mine = canRestoreAll(me) ? null : me.permissions.bitfield;
  const given = (what: string, wanted: bigint): bigint => {
    const missing = mine === null ? 0n : realPermissions(wanted) & ~mine;
    if (missing) result.errors.push(`${what}: made without ${permissionLabels(missing).join(', ') || 'some permissions'}, which Ordis doesn't have himself`);
    return wanted & ~missing;
  };

  // --- roles (lowest first, so creation order roughly matches the old hierarchy) ---
  await onProgress('Restoring roles…');
  const { roleMap } = result;
  const everyone = backup.roles.find((r) => r.everyone);
  if (everyone && opts.mode === 'sync') {
    await guild.roles.everyone.setPermissions(given('@everyone', BigInt(everyone.permissions)), reason).catch((e) => fail('@everyone permissions', e));
  }
  for (const r of backup.roles.filter((x) => !x.everyone).sort((a, b) => a.position - b.position)) {
    const live = guild.roles.cache.get(there.roles.get(r.id) ?? '');
    if (live) {
      roleMap.set(r.id, live.id);
      if (opts.mode === 'sync' && !r.managed && live.editable) {
        await live
          .edit({ name: r.name, color: r.color, hoist: r.hoist, mentionable: r.mentionable, permissions: given(`role ${r.name}`, BigInt(r.permissions)), reason })
          .then(() => result.rolesUpdated++, (e) => fail(`role ${r.name}`, e));
      }
      continue;
    }
    if (r.managed) continue;
    await guild.roles
      .create({ name: r.name, color: r.color, hoist: r.hoist, mentionable: r.mentionable, permissions: given(`role ${r.name}`, BigInt(r.permissions)), reason })
      .then((created) => {
        roleMap.set(r.id, created.id);
        result.made.roles.add(r.id);
        result.rolesCreated++;
      }, (e) => fail(`role ${r.name}`, e));
  }
  // Re-apply the old order below Ordis's own role (the only range a bot may arrange). On Fluxer new roles share one number, so there the
  // number of Ordis's role says nothing about how many are under it.
  const ordered = backup.roles
    .filter((r) => !r.everyone && !r.managed && roleMap.has(r.id))
    .sort((a, b) => a.position - b.position)
    .map((r) => guild.roles.cache.get(roleMap.get(r.id)!))
    .filter((role) => role && role.editable);
  if ((result.rolesCreated || opts.mode === 'sync') && ordered.length && (onFluxer() || ordered.length < me.roles.highest.position)) {
    await guild.roles.setPositions(ordered.map((role, i) => ({ role: role!.id, position: i + 1 }))).catch((e) => fail('role order', e));
  }

  // --- channels: categories first so children can be placed inside them ---
  await onProgress('Restoring channels…');
  const memberCache = new Map<string, boolean>();
  const memberExists = async (id: string) => {
    if (!memberCache.has(id)) memberCache.set(id, Boolean(await guild.members.fetch(id).catch(() => null)));
    return memberCache.get(id)!;
  };
  const mapOverwrites = async (channel: string, list: BackupOverwrite[]) => {
    const out = [];
    for (const o of list) {
      const id = o.type === 0 ? roleMap.get(o.id) : !foreign && (await memberExists(o.id)) ? o.id : undefined;
      if (id) out.push({ id, type: o.type === 0 ? OverwriteType.Role : OverwriteType.Member, allow: given(`#${channel}`, BigInt(o.allow)), deny: BigInt(o.deny) });
    }
    return out;
  };
  const mapMentions = mentionsNow(guild, result);
  // Fluxer has these types in every server.
  const community = onFluxer() || guild.features.includes('COMMUNITY');
  const created = new Set<string>();
  const sorted = [...backup.channels].sort(
    (a, b) => Number(b.type === ChannelType.GuildCategory) - Number(a.type === ChannelType.GuildCategory) || a.position - b.position,
  );

  const settingsFor = async (c: BackupChannel, type: ChannelType) => ({
    name: c.name,
    topic: hasTopic(type) && c.topic ? mapMentions(c.topic) : undefined,
    nsfw: type === ChannelType.GuildCategory || isVoice(type) ? undefined : c.nsfw,
    rateLimitPerUser: hasTopic(type) ? c.rateLimitPerUser : undefined,
    bitrate: isVoice(type) && c.bitrate ? Math.min(c.bitrate, guild.maximumBitrate) : undefined,
    userLimit: isVoice(type) ? (c.userLimit ?? undefined) : undefined,
    parent: c.parentId ? (result.channelMap.get(c.parentId) ?? null) : null,
    permissionOverwrites: await mapOverwrites(c.name, c.overwrites),
  });

  for (const c of sorted) {
    const live = guild.channels.cache.get(there.channels.get(c.id) ?? '') as NonThreadGuildBasedChannel | undefined;
    if (live && !live.isThread()) {
      result.channelMap.set(c.id, live.id);
      if (opts.mode === 'sync') {
        const { parent, ...rest } = await settingsFor(c, live.type);
        await live
          .edit({ ...rest, parent: live.type === ChannelType.GuildCategory ? undefined : parent, reason } as GuildChannelEditOptions)
          .then(() => result.channelsUpdated++, (e) => fail(`#${c.name}`, e));
      }
      continue;
    }
    const type = !community && COMMUNITY_FALLBACK[c.type] !== undefined ? COMMUNITY_FALLBACK[c.type]! : c.type;
    const { parent, ...rest } = await settingsFor(c, type);
    await guild.channels
      .create({ ...rest, type, parent: type === ChannelType.GuildCategory ? undefined : (parent ?? undefined), reason } as GuildChannelCreateOptions & { type: ChannelType.GuildText })
      .then((ch) => {
        result.channelMap.set(c.id, ch.id);
        created.add(c.id);
        result.channelsCreated++;
      }, (e) => fail(`#${c.name}`, e));
  }
  // One bulk call puts every channel back in its old spot.
  const parentNow = (c: BackupChannel) => (c.parentId ? (result.channelMap.get(c.parentId) ?? null) : null);
  const positions = backup.channels
    .filter((c) => result.channelMap.has(c.id) && (opts.mode === 'sync' || created.has(c.id)))
    .map((c) => ({ channel: result.channelMap.get(c.id)!, position: c.position, ...(c.type !== ChannelType.GuildCategory ? { parent: parentNow(c) } : {}) }));
  if (positions.length && onFluxer()) {
    // The numbers of a backup only mean something together. Fluxer is told what goes after what.
    const live = [...(await guild.channels.fetch()).values()].filter((c) => c !== null).map((c) => ({ id: c.id, type: c.type, parent_id: c.parentId, position: c.rawPosition }));
    const saved = backup.channels.filter((c) => result.channelMap.has(c.id)).map((c) => ({ id: result.channelMap.get(c.id)!, type: c.type, parent_id: parentNow(c), position: c.position }));
    const moves = restoreMoves(live, saved, backup.platform ?? 'discord', opts.mode === 'sync' ? null : new Set([...created].map((id) => result.channelMap.get(id)!)));
    if (moves.length) await guild.client.rest.patch(Routes.guildChannels(guild.id), { body: moves, reason }).catch((e) => fail('channel order', e));
  } else if (positions.length) await guild.channels.setPositions(positions).catch((e) => fail('channel order', e));
  // --- server settings ---
  await onProgress('Restoring server settings…');
  const mapCh = (id: string | null) => (id ? (result.channelMap.get(id) ?? null) : null);
  const guildEdit: Parameters<Guild['edit']>[0] = { reason };
  if (opts.mode === 'sync') {
    Object.assign(guildEdit, {
      name: backup.guild.name,
      verificationLevel: backup.guild.verificationLevel,
      defaultMessageNotifications: backup.guild.defaultMessageNotifications,
      explicitContentFilter: backup.guild.explicitContentFilter,
      afkTimeout: backup.guild.afkTimeout,
      afkChannel: mapCh(backup.guild.afkChannelId),
      systemChannel: mapCh(backup.guild.systemChannelId),
    });
  } else {
    if (!guild.afkChannelId && backup.guild.afkChannelId) guildEdit.afkChannel = mapCh(backup.guild.afkChannelId);
    if (!guild.systemChannelId && backup.guild.systemChannelId) guildEdit.systemChannel = mapCh(backup.guild.systemChannelId);
  }
  if (backup.guild.icon && (opts.mode === 'sync' || !guild.icon)) guildEdit.icon = Buffer.from(backup.guild.icon, 'base64');
  if (Object.keys(guildEdit).length > 1) await guild.edit(guildEdit).catch((e) => fail('server settings', e));

  // --- emojis and bans ---
  await onProgress('Restoring emojis and bans…');
  const liveEmojiNames = new Set([...guild.emojis.cache.values()].map((e) => e.name));
  for (const e of backup.emojis) {
    if (liveEmojiNames.has(e.name)) continue;
    await guild.emojis
      .create({ attachment: Buffer.from(e.data, 'base64'), name: e.name, reason })
      .then(() => result.emojisCreated++, (err) => fail(`emoji :${e.name}:`, err));
  }
  // A topic can name a channel that was only made after it, or show an emoji.
  for (const c of sorted) {
    if (!c.topic || !(opts.mode === 'sync' || created.has(c.id))) continue;
    const channel = guild.channels.cache.get(result.channelMap.get(c.id) ?? '');
    const topic = mapMentions(c.topic);
    if (channel && hasTopic(channel.type) && 'topic' in channel && channel.topic !== topic) await channel.edit({ topic, reason } as GuildChannelEditOptions).catch((e) => fail(`topic of #${c.name}`, e));
  }
  if (opts.bans && !foreign) {
    const liveBans = await guild.bans.fetch().catch(() => null);
    for (const b of backup.bans) {
      if (liveBans?.has(b.id)) continue;
      await guild.members
        .ban(b.id, { reason: `${reason}${b.reason ? `: ${b.reason}` : ''}`.slice(0, 512) })
        .then(() => result.bansAdded++, (e) => fail(`ban ${b.id}`, e));
    }
  }

  // --- Ordis's own channel settings, pointed at the live channels ---
  if (backup.botSettings) {
    const live = store.getSettings(guild.id);
    const patch: Partial<Omit<GuildSettings, 'guildId'>> = {};
    for (const key of ['alertsChannelId', 'arbitrationsChannelId', 'fissuresChannelId', 'sortieChannelId', 'cyclesChannelId', 'tradersChannelId', 'invasionsChannelId', 'announcementsChannelId', 'welcomeChannelId', 'chatChannelId', 'modLogChannelId', 'honeypotChannelId', 'lfgVoiceCategoryId', 'autoVcHubChannelId', 'ssRolesChannelId', 'levelChannelId', 'auditLogChannelId', 'statusChannelId', 'rivenChannelId', 'birthdayChannelId', 'weeklyChannelId', 'promoChannelId', 'newsChannelId', 'lfgChannelId'] as const) {
      const mapped = mapCh(backup.botSettings[key]);
      const current = live[key];
      if (mapped && (opts.mode === 'sync' || !current || !guild.channels.cache.has(current))) patch[key] = mapped;
    }
    if (Object.keys(patch).length) store.updateSettings(guild.id, patch);
  }

  // --- message history, only into channels this restore created (or one before it that was cut short) ---
  result.made.channels = new Set([...created, ...empty]);
  if (opts.messages && backup.includesMessages) {
    for (const c of backup.channels) {
      if (!result.made.channels.has(c.id) || !c.messages?.length) continue;
      await onProgress(`Re-posting messages in #${c.name}…`);
      const channel = guild.channels.cache.get(result.channelMap.get(c.id)!);
      if (!channel || !('createWebhook' in channel) || !('send' in channel)) continue;
      // Undefined until one is needed, null when it can't be made here.
      let hook: Webhook | null | undefined;
      const refused: string[] = [];
      for (const m of c.messages) {
        try {
          const content = [mapMentions(m.content), ...m.attachments].filter(Boolean).join('\n').slice(0, 2000);
          const embeds = (m.embeds ?? []).map((e) => JSON.parse(JSON.stringify(e), (_, v: unknown) => (typeof v === 'string' ? mapMentions(v) : v)) as APIEmbed);
          if (!content && !embeds.length) continue;
          const post = { ...(content ? { content } : {}), ...(embeds.length ? { embeds } : {}), allowedMentions: { parse: [] as [] } };
          // What Ordis wrote he writes again, so it stays his and he can edit it; what others wrote stands under their names.
          if (m.own) await channel.send(post);
          else {
            if (hook === undefined) {
              hook = null;
              hook = await channel.createWebhook({ name: 'Ordis restore', reason });
            }
            if (!hook) throw new Error('no webhook');
            await hook.send({ ...post, username: m.author.slice(0, 80) || 'Unknown', avatarURL: m.avatar ?? undefined });
          }
          result.messagesPosted++;
        } catch (e) {
          refused.push((e as Error).message);
        }
      }
      if (refused.length) result.errors.push(`messages in #${c.name}: ${refused.length} not posted (${refused[0]})`);
      await hook?.delete(reason).catch((e) => fail(`the webhook in #${c.name}`, e));
    }
  }

  return result;
}
