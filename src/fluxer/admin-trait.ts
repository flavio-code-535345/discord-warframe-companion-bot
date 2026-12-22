import { type Guild, PermissionFlagsBits } from 'discord.js';
import type { AppContext } from '../context.js';
import { MissingAdminPermission, adminRequest } from './admin.js';

/**
 * The trait Ordis keeps on the community's administrators (the members whose roles give Administrator, the owner and Ordis himself),
 * once a limit rule of the instance uses it. Fluxer applies a rule for a trait only to raise a limit above the default rule, never to
 * lower it, so "only the admins may upload, in DMs too" is a default rule that allows no files and a rule for this trait with the
 * normal values. Ordis gives the trait to whoever becomes an admin and takes it from whoever stops being one.
 */
export const ADMIN_TRAIT = 'community_admin';

/** Who had the trait from Ordis after the last sync: they lose it once they are no longer admins, also after leaving the community. */
const GIVEN_META = 'fluxer_admin_trait';
/** Fluxer's list of people takes at most 100 IDs at once. */
const PAGE = 100;

type Json = Record<string, any>;

export interface AdminTraitSync {
  /** Whether a limit rule uses the trait; without one the trait would mean nothing, and Ordis leaves it alone. */
  rule: boolean;
  admins: string[];
  added: string[];
  removed: string[];
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const isAdminTrait = (trait: string): boolean => trait.trim().toLowerCase() === ADMIN_TRAIT;

/** Whether a rule of the limits (as the admin API answers them) needs the trait. */
export function ruleUsesAdminTrait(limitConfig: unknown): boolean {
  const rules = limitConfig && typeof limitConfig === 'object' && Array.isArray((limitConfig as Json).rules) ? ((limitConfig as Json).rules as unknown[]) : [];
  return rules.some((rule) => strings((rule as Json | null)?.filters?.traits).some(isAdminTrait));
}

function given(ctx: AppContext): string[] {
  try {
    return strings(JSON.parse(ctx.store.getMeta(GIVEN_META) ?? '[]'));
  } catch {
    return [];
  }
}

/**
 * Puts the trait on exactly the community's admins. Only the people who need a change are written to; the whole member list is read
 * first, so a member Ordis couldn't see never loses the trait by mistake.
 */
export async function syncAdminTrait(ctx: AppContext, guild: Guild): Promise<AdminTraitSync> {
  const key = ctx.config.FLUXER_ADMIN_KEY;
  const limits = await adminRequest<Json | null>(key, { method: 'GET', route: '/admin/limit-config', needs: 'instance:limit_config:view' });
  if (!ruleUsesAdminTrait(limits?.limit_config)) return { rule: false, admins: [], added: [], removed: [] };

  const members = await guild.members.fetch();
  const admins = [...members.filter((m) => m.permissions.has(PermissionFlagsBits.Administrator)).keys()];
  const wanted = new Set(admins);
  const ids = [...new Set([...admins, ...given(ctx)])];
  const added: string[] = [];
  const removed: string[] = [];
  for (let i = 0; i < ids.length; i += PAGE) {
    const found = await adminRequest<Json | null>(key, { method: 'GET', route: '/admin/users', query: { user_id: ids.slice(i, i + PAGE), limit: PAGE }, needs: 'user:lookup' });
    for (const user of Array.isArray(found?.users) ? (found.users as Json[]) : []) {
      const id = typeof user?.id === 'string' ? user.id : '';
      const traits = strings(user?.traits);
      const has = traits.some(isAdminTrait);
      if (!id || has === wanted.has(id)) continue;
      // Fluxer replaces the whole list (keeping the traits it manages itself), so the person's other traits go back as they were.
      const next = has ? traits.filter((t) => !isAdminTrait(t)) : [...traits, ADMIN_TRAIT];
      await adminRequest(key, { method: 'PUT', route: `/admin/users/${id}/traits`, body: { traits: next }, needs: 'user:update:traits' });
      (has ? removed : added).push(id);
    }
  }
  ctx.store.setMeta(GIVEN_META, JSON.stringify(admins));
  return { rule: true, admins, added, removed };
}

/**
 * The `fluxer-admin-trait` job. Quiet while nothing is set up for it: no admin key, a key that may not read the limits, or no rule for
 * the trait. A key that can read the limits but not set traits fails the job, so the health check shows what is missing.
 */
export async function adminTraitJob(ctx: AppContext): Promise<void> {
  if (!ctx.config.FLUXER_ADMIN_KEY) return;
  const guild = ctx.client.guilds.cache.get(ctx.config.DISCORD_GUILD_ID);
  if (!guild) return;
  try {
    const { added, removed } = await syncAdminTrait(ctx, guild);
    if (added.length || removed.length) console.log(`[fluxer] ${ADMIN_TRAIT}: given to ${added.length}, taken from ${removed.length}`);
  } catch (err) {
    if (err instanceof MissingAdminPermission && err.permission === 'instance:limit_config:view') return;
    throw err;
  }
}
