/**
 * Which chat service this process serves: Discord, or Fluxer (an open-source service whose API is close to Discord's; src/fluxer/).
 * One process serves one of them for its whole life, so `usePlatform` is called once at the start (index.ts) and everything that
 * writes a link, a picture's address or the service's name in a text asks here instead of having Discord's written into it.
 */
export interface Platform {
  id: 'discord' | 'fluxer';
  /** The service's name in a text people read. */
  name: string;
  /** The web app: `<webApp>/channels/<server>/<channel>/<message>` opens a message. */
  webApp: string;
  /** Where avatars, server icons and custom emojis are served. */
  media: string;
  /** Where the pictures of people without an avatar are served. */
  assets: string;
  /** The HTTP API with its version (the panel's login asks it directly). */
  api: string;
  /** The page where a person approves the panel's login. */
  authorize: string;
}

export const DISCORD: Platform = {
  id: 'discord',
  name: 'Discord',
  webApp: 'https://discord.com',
  media: 'https://cdn.discordapp.com',
  assets: 'https://cdn.discordapp.com',
  api: 'https://discord.com/api/v10',
  authorize: 'https://discord.com/oauth2/authorize',
};

let current: Platform = DISCORD;

export function usePlatform(p: Platform): void {
  current = p;
}

export const platform = (): Platform => current;
export const onFluxer = (): boolean => current.id === 'fluxer';

/**
 * A data folder belongs to the service it was started with: the settings, trackers and messages in it name channels and people that
 * don't exist on the other one, and the start-up check would clear them as deleted. Returns why the folder can't be used, or null.
 */
export function claimData(store: { getMeta(key: string): string | null; setMeta(key: string, value: string): void }, id: Platform['id']): string | null {
  // A folder from before there was a choice (it has seen a start, and doesn't say of what) is Discord's.
  const owner = store.getMeta('platform') ?? (store.getMeta('lifecycle_state') ? 'discord' : id);
  if (owner !== id) return `this data folder belongs to the bot on ${owner === 'fluxer' ? 'Fluxer' : 'Discord'}: give the bot on ${id === 'fluxer' ? 'Fluxer' : 'Discord'} a folder (DATA_DIR or volume) of its own`;
  store.setMeta('platform', id);
  return null;
}

/** The link that opens a channel; without a server it is a conversation with Ordis. */
export const channelLink = (guildId: string | null, channelId: string): string => `${current.webApp}/channels/${guildId ?? '@me'}/${channelId}`;

/** The link that opens a message. */
export const messageLink = (guildId: string | null, channelId: string, messageId: string): string => `${channelLink(guildId, channelId)}/${messageId}`;

/** The link of a message object. discord.js's own `message.url` always points to discord.com. */
export const linkTo = (message: { guildId: string | null; channelId: string; id: string }): string => messageLink(message.guildId, message.channelId, message.id);

/** What people tap under a message: Discord has buttons, on Fluxer they are reactions. */
export const control = (): 'button' | 'reaction' => (onFluxer() ? 'reaction' : 'button');

/** The switch a member has to leave on so Ordis can write to them, as the service's app calls it. */
export const dmSetting = (): string => (onFluxer() ? '“Let bots in this community DM you” (the community’s Privacy settings)' : 'Privacy Settings → Direct Messages from server members');

/** Where the staff change the server in the service's app. */
export const serverSettings = (): string => (onFluxer() ? 'Community settings' : 'Server Settings');

/** The picture of a custom emoji. */
export function emojiPicture(id: string, animated: boolean, size: number): string {
  // Fluxer serves an animated emoji under the still picture's name and moves it with a parameter; Discord has a .gif.
  if (onFluxer()) return `${current.media}/emojis/${id}.webp?size=${size}${animated ? '&animated=true' : ''}`;
  return `${current.media}/emojis/${id}.${animated ? 'gif' : 'png'}?size=${size}`;
}

/** The same picture as a file that can be uploaded again: as it is, and moving when it does. */
export const emojiFile = (id: string, animated: boolean): string => `${current.media}/emojis/${id}.${animated ? 'gif' : 'png'}${onFluxer() && animated ? '?animated=true' : ''}`;

/**
 * Permissions only Discord has: server insights, slash commands, events (two), activities, creator insights, the soundboard (two), voice
 * messages, voice channel statuses and external apps. The other numbers mean the same on both; Fluxer drops these from what is written.
 */
const DISCORD_ONLY = [19, 31, 33, 39, 41, 42, 44, 45, 46, 48, 50].reduce((all, bit) => all | (1n << BigInt(bit)), 0n);

/** The permissions of a mask that exist on the service. */
export const realPermissions = (mask: bigint): bigint => (onFluxer() ? mask & ~DISCORD_ONLY : mask);

/** The picture a person without an avatar has. */
export function defaultAvatar(userId: string): string {
  if (onFluxer()) return `${current.assets}/avatars/${BigInt(userId) % 6n}.png`;
  return `${current.assets}/embed/avatars/${(BigInt(userId) >> 22n) % 6n}.png`;
}
