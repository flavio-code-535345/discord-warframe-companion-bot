import { AuditLogEvent } from 'discord.js';
import type { Json } from './render.js';

/**
 * Entries of Fluxer's audit log as Discord writes them. The actions have the same numbers, but some entries name another target or list
 * their changes differently, and Fluxer writes one for every deleted message, also when people delete their own.
 */

const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const lists = (v: unknown): { added?: unknown; removed?: unknown } => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {});

/** Which roles a member got and lost: Fluxer lists all of the member's roles before and after, or what was added and removed. */
function roleChanges(change: Json, nameOf: (id: string) => string | undefined): Json[] {
  const [before, after] = [ids(change.old_value), ids(change.new_value)];
  const added = [...after.filter((id) => !before.includes(id)), ...ids(lists(change.new_value).added)];
  const removed = [...before.filter((id) => !after.includes(id)), ...ids(lists(change.new_value).removed)];
  const roles = (of: string[]) => of.map((id) => ({ id, ...(nameOf(id) ? { name: nameOf(id) } : {}) }));
  return [...(added.length ? [{ key: '$add', new_value: roles(added) }] : []), ...(removed.length ? [{ key: '$remove', new_value: roles(removed) }] : [])];
}

/**
 * One entry in Discord's form. `authorOf` says who wrote a message that was deleted. Null: Discord has no such entry (someone deleted a
 * message of their own).
 */
export function auditEntry(entry: Json, authorOf: (messageId: string) => string | undefined, roleName: (id: string) => string | undefined): Json | null {
  const d: Json = { ...entry, options: { ...((entry.options as Json | undefined) ?? {}) } };
  const options = d.options as Json;
  // "0" stands for Fluxer itself.
  if (d.user_id === '0') d.user_id = null;
  switch (d.action_type) {
    case AuditLogEvent.ChannelOverwriteCreate:
    case AuditLogEvent.ChannelOverwriteUpdate:
    case AuditLogEvent.ChannelOverwriteDelete:
      // The target is the channel there, and the role or member stands in the options.
      d.target_id = options.channel_id ?? null;
      options.type = String(options.type);
      return d;
    case AuditLogEvent.MemberRoleUpdate:
      d.changes = list(d.changes).flatMap((c) => (c.key === 'roles' ? roleChanges(c, roleName) : [c]));
      return d;
    case AuditLogEvent.InviteCreate:
    case AuditLogEvent.InviteUpdate:
    case AuditLogEvent.InviteDelete:
      // discord.js finds the invite by a change called "code"; Fluxer names it as the target.
      if (!list(d.changes).some((c) => c.key === 'code')) d.changes = [{ key: 'code', [d.action_type === AuditLogEvent.InviteDelete ? 'old_value' : 'new_value']: d.target_id }, ...list(d.changes)];
      return d;
    case AuditLogEvent.MessageDelete: {
      const author = authorOf(String(d.target_id));
      if (author && author === d.user_id) return null;
      d.target_id = author ?? null;
      options.count ??= 1;
      return d;
    }
    case AuditLogEvent.MessageBulkDelete:
      d.target_id = options.channel_id ?? null;
      return d;
    default:
      return d;
  }
}
