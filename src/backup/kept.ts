import type { Guild } from 'discord.js';
import type { AppContext } from '../context.js';
import type { Activity, SelfRole, Sticky } from '../db.js';
import { boardMessages } from '../discord/feeds/index.js';
import { promoPanelRef } from '../discord/promo-codes.js';
import { postRolesPanel, refreshRolesPanel, rolesPanelRef } from '../selfroles/service.js';
import { splitFingerprints } from '../ssroles/emblem.js';
import { reserveExample } from '../ssroles/service.js';
import { stickyKeeper } from '../sticky/service.js';
import { type RestoreOptions, type RestoreResult, mentionsNow } from './restore.js';
import type { ServerBackup } from './snapshot.js';

/**
 * Some messages Ordis keeps up himself: the boards, the list of promo codes, the role menu and the sticky messages (the guide of the
 * screenshot channel is one). A copy of such a message would be dead and stand beside the real one, so a backup leaves them out. The
 * boards and the promo codes come back by themselves once their setting points at the new channel. The others are made of rows in the
 * database that name roles and channels. A backup has those rows, and the other lists of that kind: `putBack` writes them down for the
 * new roles and channels, and posts what has to stand there.
 */
export interface Kept {
  /** The self-assign menu: its roles, and the channel it stands in (null when it isn't posted). */
  roleMenu: { channelId: string | null; roles: SelfRole[] };
  stickies: Omit<Sticky, 'guildId' | 'messageId' | 'updatedAt'>[];
  /** What squads can run, with the pictures on their posts. */
  activities: Activity[];
  /** The channels where nobody earns XP. */
  noXp: string[];
  /** What the screenshot roles compare a card with: the clan's name line and the fingerprint of its emblem (base64). */
  emblem?: { clanText: string; fingerprint: string } | null;
}

export function keptThings(ctx: AppContext): Kept {
  const guildId = ctx.config.DISCORD_GUILD_ID;
  const card = ctx.store.getSsReference(guildId);
  return {
    roleMenu: { channelId: rolesPanelRef(ctx)?.channelId ?? null, roles: ctx.store.listSelfRoles(guildId) },
    stickies: ctx.store.listStickies(guildId).map(({ guildId: _guild, messageId: _message, updatedAt: _at, ...sticky }) => sticky),
    activities: ctx.store.listActivities(),
    noXp: ctx.store.xpIgnoredChannels(guildId),
    emblem: card && { clanText: card.clanText, fingerprint: Buffer.from(card.fingerprint).toString('base64') },
  };
}

/** The messages a backup leaves out, by ID. */
export function keptMessages(ctx: AppContext): Set<string> {
  const ids = [
    ...boardMessages(ctx),
    promoPanelRef(ctx)?.messageId,
    rolesPanelRef(ctx)?.messageId,
    ...ctx.store.listStickies(ctx.config.DISCORD_GUILD_ID).map((s) => s.messageId),
  ];
  return new Set(ids.filter((id): id is string => Boolean(id)));
}

/**
 * The last step of a restore: what Ordis keeps up himself comes back with the roles and channels that were made again, and is posted
 * there. What he has none of comes from the backup, too, in another server than the backup's and in a full sync. In its own server a
 * restore of what is missing leaves the rest alone: a role staff took out of the menu, or a sticky they removed, stays away. Says what
 * was put back, for the report.
 */
export async function putBack(ctx: AppContext, guild: Guild, backup: ServerBackup, opts: Pick<RestoreOptions, 'mode'>, result: RestoreResult): Promise<string[]> {
  const { store } = ctx;
  const { kept } = backup;
  const { made, channelMap, roleMap } = result;
  const fill = opts.mode === 'sync' || backup.guild.id !== guild.id;
  const words = mentionsNow(guild, result);
  const back: string[] = [];
  const step = async (what: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (e) {
      result.errors.push(`${what}: ${(e as Error).message}`);
    }
  };

  await step('the role menu', async () => {
    const empty = !store.listSelfRoles(guild.id).length;
    // Deleting a role takes it out of the menu, so one that was made again has to be put in again.
    const roles = (kept?.roleMenu.roles ?? []).filter((r) => roleMap.has(r.roleId) && (made.roles.has(r.roleId) || (fill && empty)));
    for (const r of roles) store.upsertSelfRole(guild.id, { ...r, roleId: roleMap.get(r.roleId)!, emoji: r.emoji && words(r.emoji) });

    const panel = rolesPanelRef(ctx);
    const stood = kept?.roleMenu.channelId ?? '';
    const gone = panel ? !guild.channels.cache.has(panel.channelId) : fill || made.channels.has(stood);
    const channel = gone ? (channelMap.get(panel?.channelId ?? '') ?? channelMap.get(stood)) : undefined;
    if (channel) await postRolesPanel(ctx, channel);
    else if (roles.length) await refreshRolesPanel(ctx);
    else return;
    back.push('the role menu');
  });

  await step('the sticky messages', async () => {
    const had = store.listStickies(guild.id);
    const saved = kept?.stickies ?? [];
    let posted = 0;
    for (const id of new Set([...had, ...saved].map((s) => s.channelId))) {
      const channel = channelMap.get(id);
      if (!channel || !(made.channels.has(id) || (fill && !had.length))) continue;
      await step(`the sticky message in <#${channel}>`, async () => {
        // The one in the database is newer than the one in the backup.
        const sticky = had.find((s) => s.channelId === id || s.channelId === channel) ?? saved.find((s) => s.channelId === id)!;
        store.removeSticky(id);
        store.setSticky({ ...sticky, guildId: guild.id, channelId: channel, title: sticky.title && words(sticky.title), content: words(sticky.content) });
        await stickyKeeper(ctx).refresh(channel, true);
        posted++;
      });
    }
    if (posted) back.push(posted === 1 ? 'a sticky message' : `${posted} sticky messages`);
  });

  await step('the pictures of the squads', async () => {
    const known = store.listActivities();
    for (const a of known) {
      const channel = a.channelId ? channelMap.get(a.channelId) : undefined;
      if (channel && channel !== a.channelId) store.saveActivity({ ...a, channelId: channel });
    }
    if (known.length || !fill || !kept?.activities.length) return;
    for (const a of kept.activities) store.saveActivity({ ...a, channelId: (a.channelId && channelMap.get(a.channelId)) || null });
    back.push('the pictures of the squads');
  });

  await step('the channels without XP', async () => {
    const had = store.xpIgnoredChannels(guild.id);
    const again = [...new Set([...had, ...(kept?.noXp ?? [])])].filter((id) => channelMap.has(id) && !had.includes(channelMap.get(id)!) && (made.channels.has(id) || (fill && !had.length)));
    for (const id of again) {
      if (had.includes(id)) store.toggleXpIgnored(guild.id, id);
      store.toggleXpIgnored(guild.id, channelMap.get(id)!);
    }
    if (again.length) back.push('the channels without XP');
  });

  await step('the clan emblem', async () => {
    // Nobody can take it away on purpose, so it comes back wherever none is known.
    if (!kept?.emblem || store.getSsReference(guild.id)) return;
    const fingerprint = new Uint8Array(Buffer.from(kept.emblem.fingerprint, 'base64'));
    // Compared with a damaged one, every member's card would be refused.
    if (!splitFingerprints(fingerprint).length) throw new Error('it is damaged in the backup');
    store.setSsReference(guild.id, fingerprint, kept.emblem.clanText);
    reserveExample(ctx);
    back.push('the clan emblem for the screenshot roles');
  });
  return back;
}
