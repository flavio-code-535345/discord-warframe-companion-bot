import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { AppContext } from '../context.js';
import { onFluxer } from '../platform.js';
import { setBrand } from './style.js';

/** The clan logo; resolves to <repo>/assets from both src/discord (tsx) and dist/discord (built image). */
export const SS_EXAMPLE_PATH = fileURLToPath(new URL('../../assets/ss-roles-example.png', import.meta.url));
export const SS_RANK_EXAMPLE_PATH = fileURLToPath(new URL('../../assets/ss-roles-example-rank.png', import.meta.url));
export const LOGO_PATH = fileURLToPath(new URL('../../assets/clan-logo.png', import.meta.url));

/**
 * Keeps the bot's Discord username (BOT_NAME) and avatar (assets/clan-logo.png) in sync.
 * Discord rate-limits both to a couple of changes per hour, so each is only sent when it differs
 * from what was last applied successfully; failures are retried on the next start.
 * On Fluxer a bot can't change its account (its owner does, in the app), so there it wears both in the clan's server only.
 */
export async function syncIdentity(ctx: AppContext): Promise<void> {
  try {
    await (onFluxer() ? syncServerIdentity(ctx) : syncDiscordIdentity(ctx));
  } finally {
    // Whatever happened above, embeds carry the bot's current name and avatar (see style.ts).
    setBrand({ name: ctx.config.BOT_NAME, icon: brandIcon(ctx) });
  }
}

async function syncDiscordIdentity(ctx: AppContext): Promise<void> {
  const { client, config, store } = ctx;
  const user = client.user;
  if (!user) return;

  if (user.username !== config.BOT_NAME) {
    try {
      await user.setUsername(config.BOT_NAME);
      console.log(`[discord] bot username set to "${config.BOT_NAME}"`);
    } catch (err) {
      console.warn(`[discord] could not rename the bot to "${config.BOT_NAME}":`, err);
    }
  }

  const image = await readFile(LOGO_PATH).catch(() => null);
  if (!image) return;
  const hash = createHash('sha256').update(image).digest('hex');
  if (store.getMeta('avatar_sha256') === hash) return;
  try {
    await user.setAvatar(image);
    store.setMeta('avatar_sha256', hash);
    console.log('[discord] bot avatar updated from assets/clan-logo.png');
  } catch (err) {
    console.warn('[discord] could not update the bot avatar:', err);
  }
}

/** Name and picture as the bot's nickname and avatar in the clan's server. */
async function syncServerIdentity(ctx: AppContext): Promise<void> {
  const { client, config, store } = ctx;
  const guild = await client.guilds.fetch(config.DISCORD_GUILD_ID).catch(() => null);
  const me = await guild?.members.fetchMe().catch(() => null);
  if (!guild || !me) return;

  if (me.displayName !== config.BOT_NAME) {
    try {
      const after = await guild.members.editMe({ nick: config.BOT_NAME });
      // Without the permission to change its nickname the request is answered, but nothing changes.
      if (after.displayName === config.BOT_NAME) console.log(`[fluxer] the bot is called "${config.BOT_NAME}" in the server`);
      else console.warn(`[fluxer] the bot is still called "${after.displayName}" in the server: it needs the permission to change its nickname.`);
    } catch (err) {
      console.warn(`[fluxer] could not name the bot "${config.BOT_NAME}" in the server:`, err instanceof Error ? err.message : err);
    }
  }

  const image = await readFile(LOGO_PATH).catch(() => null);
  if (!image) return;
  const hash = createHash('sha256').update(image).digest('hex');
  if (store.getMeta('avatar_sha256') === hash && me.avatar) return;
  try {
    await guild.members.editMe({ avatar: image });
    store.setMeta('avatar_sha256', hash);
    console.log('[fluxer] the bot wears assets/clan-logo.png in the server');
  } catch (err) {
    console.warn('[fluxer] could not set the bot\'s picture in the server:', err instanceof Error ? err.message : err);
  }
}

/** The bot's avatar (the clan logo once synced), for embed icons and thumbnails. */
export function brandIcon(ctx: AppContext): string | undefined {
  const user = ctx.client.user;
  const me = onFluxer() ? ctx.client.guilds.cache.get(ctx.config.DISCORD_GUILD_ID)?.members.me : null;
  return (me ?? user)?.displayAvatarURL({ size: 256 });
}
