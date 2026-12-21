import { PermissionFlagsBits as P } from 'discord.js';
import { platform } from '../platform.js';

/**
 * What Ordis may need on a Fluxer server, for the link that invites the bot: Fluxer makes a role with these permissions. Administrator is
 * what he has on Discord: private categories, restoring a backup and the server tools of the MCP need it. Whoever leaves it out still gets
 * the rest from the list below, and without one of those only the feature it is for is missing (kicking and banning, squad voice). Reading
 * and writing in the channels, reactions (the buttons) and "manage messages" (taking a tapped reaction back) are what everything rests on.
 */
export const INVITE_PERMISSIONS: readonly bigint[] = [
  P.Administrator,
  P.ViewChannel, P.SendMessages, P.SendMessagesInThreads, P.EmbedLinks, P.AttachFiles, P.ReadMessageHistory, P.AddReactions, P.UseExternalEmojis,
  P.ManageMessages, P.PinMessages, P.MentionEveryone, P.ChangeNickname, P.CreateGuildExpressions,
  // Squad voice and rooms: Ordis can only give members what he has himself.
  P.ManageChannels, P.ManageRoles, P.Connect, P.Speak, P.Stream, P.UseVAD, P.MoveMembers,
  // Moderation, the audit log and the server tools.
  P.KickMembers, P.BanMembers, P.ModerateMembers, P.ManageNicknames, P.ViewAuditLog, P.ManageGuild, P.ManageWebhooks, P.ManageGuildExpressions,
];

/** The page where someone who manages the server lets the bot in. The bot's user and its application have the same ID. */
export function inviteLink(applicationId: string, guildId?: string): string {
  const permissions = INVITE_PERMISSIONS.reduce((all, p) => all | p, 0n).toString();
  return `${platform().authorize}?${new URLSearchParams({ client_id: applicationId, scope: 'bot', permissions, ...(guildId ? { guild_id: guildId } : {}) })}`;
}
