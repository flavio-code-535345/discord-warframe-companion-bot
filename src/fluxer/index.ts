import { type Client, type ClientOptions, Events, GatewayOpcodes, type Message, User } from 'discord.js';
import type { AppContext } from '../context.js';
import type { Command } from '../discord/command.js';
import { standInOf } from '../discord/emoji.js';
import { COLORS } from '../discord/style.js';
import { defaultAvatar } from '../platform.js';
import { OwnPlace } from './access.js';
import { TypedCommands } from './commands.js';
import type { FluxerEndpoints } from './discovery.js';
import { Forms } from './forms.js';
import { connectGateway } from './gateway.js';
import { Interactions } from './interactions.js';
import { Notes } from './notes.js';
import { render } from './render.js';
import { type Api, connectRest } from './rest.js';
import { FluxerState } from './state.js';
import { PRIVATE_MS, Taps } from './taps.js';

/**
 * Ordis on Fluxer. The bot is written against discord.js; this folder puts Fluxer under it: requests (rest.ts) and events (gateway.ts)
 * are converted, messages are redrawn without components (render.ts), and what Fluxer has no counterpart for is played with what it has:
 * commands are typed (commands.ts, parse.ts, help.ts), buttons and menus are reactions and numbers (taps.ts), forms are a conversation
 * (forms.ts), and answers for one person are private messages or delete themselves (interactions.ts, notes.ts).
 */

/** What the client needs to talk to a Fluxer instance instead of Discord. */
export function fluxerClientOptions(e: FluxerEndpoints): Pick<ClientOptions, 'rest' | 'ws'> {
  return {
    rest: {
      api: e.api_public,
      version: '1',
      cdn: e.media,
      mediaProxy: e.media,
      // The permission to see who is in a channel is only shown to a client that says it knows it.
      headers: { 'X-Fluxer-Features': 'view_channel_members_permission' },
    },
    ws: { version: 1 },
  };
}

/** Nothing in the app shows a bot's commands, so Ordis's status says where to find them. */
const PRESENCE = { status: 'online', afk: false, custom_status: { text: 'Type /help' } };

function showPresence(client: Client): void {
  // discord.js builds the presence itself, also the one it logs in with, and knows no custom status of this shape.
  (client as unknown as { presence: { _parse(data: unknown): unknown } }).presence._parse = () => PRESENCE;
  // Logging in only sets the text while the account has none; an update always does.
  client.once(Events.ClientReady, () => client.ws.shards.forEach((shard) => shard.send({ op: GatewayOpcodes.PresenceUpdate, d: PRESENCE })));
}

/** What the message handlers of the bot (discord/bot.ts) ask of this side. */
export interface FluxerBot {
  /** Whether a message is a command: it earns no XP, as on Discord nobody would have seen it. */
  isCommand(message: Message): boolean;
  /** Takes a message that is a command, or the answer to a form or a menu. Returns whether it was one. */
  onMessage(message: Message): Promise<boolean>;
  /** Removes what was only for a moment (the `fluxer-tidy` job). */
  tidy(now?: number): Promise<void>;
  api: Api;
  /** Resolves when no reactions are left to set. */
  idle(): Promise<void>;
}

export function connectFluxer(ctx: AppContext, commands: readonly Command[]): FluxerBot {
  const { client, config, store } = ctx;
  const guildId = config.DISCORD_GUILD_ID;
  const state = new FluxerState(store);
  // The parts call each other: everything they need of one another is asked for when it is used.
  const parts = {} as { api: Api; interactions: Interactions; forms: Forms; taps: Taps };
  const api = () => parts.api;
  const interactions = () => parts.interactions;
  const notes = new Notes(api, state);
  const log = (what: string) => (err: unknown) => console.error(`[fluxer] ${what} failed:`, err);

  parts.interactions = new Interactions({ client, api, notes, ask: (trigger, form) => parts.forms.ask(trigger, form) });
  parts.forms = new Forms({ client, api, state, interactions });
  parts.taps = new Taps({ client, api, state, notes, interactions });
  parts.api = connectRest(client.rest, {
    outgoing: (channelId, messageId, body) => {
      const known = messageId ? state.controls(messageId) : null;
      // A private conversation from before the last restart may not be known yet; its message says how it was written.
      const direct = channelId ? (client.channels.cache.get(channelId)?.isDMBased() ?? known?.controls.numbered ?? false) : false;
      return render(body, { direct, standIn: standInOf }, known?.controls ?? null);
    },
    sent: (message, controls, owner) => parts.taps.sent(message, controls, owner),
    interaction: (req) => parts.interactions.route(req),
    ownRoles: (id) => ownRoles(client, id),
    place: new OwnPlace(client),
  });
  connectGateway(client, guildId, {
    reaction: (e) => void parts.taps.reaction(e).catch(log('a reaction')),
    deleted: (ids) => parts.taps.deleted(ids),
    cleared: (id, emoji) => parts.taps.cleared(id, emoji),
  });
  showPresence(client);
  // discord.js works the picture of a person without an avatar out the way Discord does.
  Object.defineProperty(User.prototype, 'defaultAvatarURL', {
    configurable: true,
    get(this: User) {
      return defaultAvatar(this.id);
    },
  });

  const typed = new TypedCommands({ client, guildId, clanName: config.CLAN_NAME, botName: () => config.BOT_NAME, colour: COLORS.brand, commands, api, interactions });

  return {
    api: parts.api,
    isCommand: (message) => typed.isCommand(message),
    onMessage: async (message) => {
      if (message.author.bot || message.webhookId || message.system) return false;
      if (message.guildId) return typed.handle(message);
      return (await parts.forms.answer(message)) || (await typed.handle(message)) || (await parts.taps.answer(message));
    },
    tidy: async (now = Date.now()) => {
      await notes.sweep(now);
      state.pruneControls(now - PRIVATE_MS);
      state.pruneForms(now - PRIVATE_MS);
    },
    idle: () => parts.taps.idle(),
  };
}

/** The bot's own roles, which decide what it may move; null when the server is its own. */
async function ownRoles(client: Client, guildId: string): Promise<ReadonlySet<string> | null> {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return new Set();
  if (guild.ownerId === client.user?.id) return null;
  const me = guild.members.me ?? (await guild.members.fetchMe());
  return new Set(me.roles.cache.keys());
}
