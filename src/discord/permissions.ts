import { PermissionFlagsBits } from 'discord.js';
import { onFluxer, realPermissions } from '../platform.js';

/** Permissions a role Ordis hands out (self-assign menu, screenshot roles) must never carry. */
export const DANGEROUS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.MentionEveryone,
];

/** Permissions only Fluxer has; discord.js has no names for them, and carries them along unread. */
const FLUXER_ONLY: Readonly<Record<string, bigint>> = {
  UpdateRtcRegion: 1n << 53n,
  ViewChannelMembers: 1n << 54n,
  ModerateStage: 1n << 55n,
  SeeVotesOnAnonymousPolls: 1n << 56n,
};

/** The permissions the service has, by name: discord.js's, on Fluxer without those only Discord has and with its own. */
export const permissionFlags = (): Readonly<Record<string, bigint>> =>
  onFluxer() ? { ...Object.fromEntries(Object.entries(PermissionFlagsBits).filter(([, bit]) => realPermissions(bit) !== 0n)), ...FLUXER_ONLY } : PermissionFlagsBits;

/** The names of what a mask allows, as it stands there ("Administrator" does not add the others). */
export const permissionNames = (mask: bigint): string[] =>
  Object.entries(permissionFlags())
    .filter(([, bit]) => (mask & bit) === bit)
    .map(([name]) => name);

/** What Fluxer's app calls a permission when that isn't its name in words. It has none for events: who manages the community manages them. */
const FLUXER_LABELS: Readonly<Record<string, string>> = {
  ManageGuild: 'Manage community',
  ManageEvents: 'Manage community',
  ModerateMembers: 'Time out members',
  ViewAuditLog: 'View activity log',
  CreateInstantInvite: 'Create invite links',
  ChangeNickname: 'Change own nickname',
  CreateGuildExpressions: 'Create emoji & stickers',
  ManageGuildExpressions: 'Manage emoji & stickers',
  ManageEmojisAndStickers: 'Manage emoji & stickers',
  UseExternalEmojis: 'Use external emoji',
  MentionEveryone: 'Use @everyone/@here and @roles',
  SendTTSMessages: 'Send TTS messages',
  SendPolls: 'Create polls',
  Connect: 'Connect to voice',
  Stream: 'Stream video',
  UseVAD: 'Use voice activity',
  UpdateRtcRegion: 'Set voice region',
};

/** A permission as people find it in the app: "Manage Messages", on Fluxer "Manage messages". */
export function permissionLabel(name: string): string {
  const words = name.replace(/([a-z])([A-Z])/g, '$1 $2');
  if (onFluxer()) return FLUXER_LABELS[name] ?? words.charAt(0) + words.slice(1).toLowerCase();
  return name === 'ModerateMembers' ? 'Timeout Members' : words;
}

/** The permissions of a mask as people find them in the app, each one once (discord.js has two names for some). */
export const permissionLabels = (mask: bigint): string[] => [...new Set(permissionNames(mask).map(permissionLabel))];

export function permissionMask(names: readonly string[]): bigint {
  const flags = permissionFlags();
  return names.reduce((all, name) => all | (flags[name] ?? 0n), 0n);
}
