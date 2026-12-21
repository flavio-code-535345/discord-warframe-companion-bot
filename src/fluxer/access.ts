import { type Client, type Guild, OverwriteType, PermissionFlagsBits } from 'discord.js';
import type { Json } from './render.js';

/**
 * Ordis's own place in a channel. Fluxer lets a bot give somebody only what the bot may do in that very channel, and taking a denial back
 * counts as giving; Discord looks at what it may do in the server. A channel closed for @everyone would so be closed for Ordis as well,
 * for good: he could not let a member into the voice channel of a squad, nor unlock what he locked. So whatever he takes from @everyone
 * in a channel, he keeps with an overwrite of his own. As an administrator he needs none.
 *
 * Fluxer also keeps the overwrites of a role that was deleted, but refuses them on a channel that doesn't have them yet. So they are left
 * out when the permissions of a category are copied to its channels.
 */

interface Overwrite {
  id: string;
  type: number;
  allow: string;
  deny: string;
}

const bits = (v: unknown): bigint => BigInt((v as string | number | undefined) ?? 0);
const all = (list: readonly Overwrite[], key: 'allow' | 'deny'): bigint => list.reduce((sum, o) => sum | bits(o[key]), 0n);
const apply = (can: bigint, list: readonly Overwrite[]): bigint => (can & ~all(list, 'deny')) | all(list, 'allow');

/** The overwrites of people and of roles that are there. */
const real = (guild: Guild, list: Json[]): Overwrite[] => (list as unknown as Overwrite[]).filter((o) => Number(o.type) !== OverwriteType.Role || guild.roles.cache.has(o.id));

export class OwnPlace {
  constructor(private readonly client: Client) {}

  /** The overwrites of a new channel: what he may do in its category stays his. */
  inNewChannel(guildId: string, parentId: string | null, list: Json[]): Json[] {
    const guild = this.client.guilds.cache.get(guildId);
    const me = guild?.members.me;
    if (!me) return list;
    const parent = parentId ? guild.channels.cache.get(parentId) : null;
    return this.keep(guild, parent ? parent.permissionsFor(me).bitfield : me.permissions.bitfield, real(guild, list)) as unknown as Json[];
  }

  /** The overwrites that replace all of a channel's. */
  inChannel(channelId: string, list: Json[]): Json[] {
    const at = this.at(channelId);
    return at ? (this.keep(at.guild, at.mine, real(at.guild, list)) as unknown as Json[]) : list;
  }

  /** The overwrite he needs himself before this one is written; null when he needs none. */
  before(channelId: string, target: string, overwrite: Json): (Json & { id: string }) | null {
    const at = this.at(channelId);
    if (!at || target !== at.guild.id) return null;
    const others = at.overwrites.filter((o) => o.id !== target);
    const kept = this.keep(at.guild, at.mine, [...others, { id: target, type: OverwriteType.Role, allow: String(bits(overwrite.allow)), deny: String(bits(overwrite.deny)) }]);
    const own = kept.find((o) => o.id === this.client.user?.id);
    return own && !others.includes(own) ? { ...own } : null;
  }

  private at(channelId: string): { guild: Guild; mine: bigint; overwrites: Overwrite[] } | null {
    const channel = this.client.channels.cache.get(channelId);
    if (!channel || channel.isDMBased() || !('permissionOverwrites' in channel)) return null;
    const me = channel.guild.members.me;
    if (!me) return null;
    const overwrites = [...channel.permissionOverwrites.cache.values()].map((o) => ({ id: o.id, type: Number(o.type), allow: String(o.allow.bitfield), deny: String(o.deny.bitfield) }));
    return { guild: channel.guild, mine: channel.permissionsFor(me).bitfield, overwrites };
  }

  /** The list, with what it would take from him because it takes it from @everyone given back to him alone. */
  private keep(guild: Guild, mine: bigint, list: readonly Overwrite[]): readonly Overwrite[] {
    const me = guild.members.me;
    if (!me || me.permissions.has(PermissionFlagsBits.Administrator)) return list;
    const everyone = list.filter((o) => o.id === guild.id);
    const own = list.find((o) => o.id === me.id);
    const roles = list.filter((o) => o.id !== guild.id && me.roles.cache.has(o.id));
    const after = [everyone, roles, own ? [own] : []].reduce(apply, me.permissions.bitfield);
    const lost = mine & all(everyone, 'deny') & ~after & ~bits(own?.deny);
    if (!lost) return list;
    return [...list.filter((o) => o !== own), { id: me.id, type: OverwriteType.Member, allow: String(bits(own?.allow) | lost), deny: own?.deny ?? '0' }];
  }
}
