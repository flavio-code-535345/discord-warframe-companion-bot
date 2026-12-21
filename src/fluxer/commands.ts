import { ApplicationCommandOptionType as Type, type Attachment, ChannelType, type Client, DiscordAPIError, type Guild, type GuildMember, type Message, MessageType, PermissionsBitField } from 'discord.js';
import { leaveOutOfLog } from '../logging/service.js';
import type { Command } from '../discord/command.js';
import { DM_COMMAND_NAMES } from '../discord/dm-commands.js';
import { permissionLabel } from '../discord/permissions.js';
import { commandHelp, helpBody, howTo, isStaff, typedName } from './help.js';
import { type Interactions, type Trigger, permissionsIn } from './interactions.js';
import { type CommandShape, type Found, type Lookup, type Value, isNear, parseCommand } from './parse.js';
import type { Json } from './render.js';
import type { Api } from './rest.js';

/**
 * Commands written as messages. Fluxer has no slash commands, but its app sends every "/something" it doesn't know as a normal message,
 * so `/price nova prime set` works as it does on Discord. `!` works like `/` (the app keeps /kick and /ban for itself), and so does a
 * mention in front. The text is read by parse.ts and handed on as the interaction Discord would have sent.
 *
 * A staff command disappears from the channel and is answered in private, as on Discord nobody else would have seen it. When something is
 * wrong with it, the answer says what was written, to send it again without the mistake.
 */
export interface CommandDeps {
  client: Client;
  guildId: string;
  clanName: string;
  botName: () => string;
  colour: number;
  commands: readonly Command[];
  api: () => Pick<Api, 'call'>;
  interactions: () => Pick<Interactions, 'command' | 'suggest' | 'tell'>;
}

const HELP: ReadonlySet<string> = new Set(['help', 'commands']);
const KINDS: Partial<Record<ChannelType, string>> = {
  [ChannelType.GuildText]: 'text channel',
  [ChannelType.GuildVoice]: 'voice channel',
  [ChannelType.GuildCategory]: 'category',
  [ChannelType.GuildAnnouncement]: 'announcement channel',
  [ChannelType.GuildStageVoice]: 'stage channel',
  [ChannelType.GuildForum]: 'forum',
};

const letters = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');
const shape = (c: Command): CommandShape => c.data as unknown as CommandShape;

/** The one entry a name means: called exactly that, or (loosely) the only one that begins with it. */
function byName<T extends { id: string }>(all: Iterable<T>, namesOf: (x: T) => (string | null | undefined)[], text: string, loose: boolean, what: string): Found {
  const name = text.replace(/^[@#]/, '').trim().toLowerCase();
  if (!name) return null;
  const list = [...all].map((x) => ({ x, names: namesOf(x).filter((n): n is string => Boolean(n)) }));
  const one = (hits: typeof list): Found => (hits.length === 1 ? { id: hits[0]!.x.id } : hits.length > 1 ? { problem: `${hits.length} ${what} are called “${name.slice(0, 60)}”. Mention the one you mean, or use its ID.` } : null);
  const plain = letters(name);
  return (
    one(list.filter((e) => e.names.some((n) => n.toLowerCase() === name))) ??
    (plain ? one(list.filter((e) => e.names.some((n) => letters(n) === plain))) : null) ??
    (loose && plain.length >= 3 ? one(list.filter((e) => e.names.some((n) => letters(n).startsWith(plain)))) : null)
  );
}

const rawAttachment = (a: Attachment): Json => ({ id: a.id, filename: a.name, size: a.size, url: a.url, proxy_url: a.proxyURL, ...(a.contentType ? { content_type: a.contentType } : {}), ...(a.width ? { width: a.width } : {}), ...(a.height ? { height: a.height } : {}) });

export class TypedCommands {
  private readonly byName: Map<string, Command>;

  constructor(private readonly deps: CommandDeps) {
    this.byName = new Map(deps.commands.map((c) => [c.data.name, c]));
  }

  /** The command a message begins with: a name of Ordis's after `/`, `!`, or a mention and one of the two. */
  read(message: Pick<Message, 'content' | 'author' | 'webhookId' | 'type' | 'guildId'>): { name: string; text: string; known: boolean; prefix: string } | null {
    if (message.author.bot || message.webhookId || (message.type !== MessageType.Default && message.type !== MessageType.Reply)) return null;
    if (message.guildId && message.guildId !== this.deps.guildId) return null;
    const m = /^\s*(?:<@!?(\d+)>\s*)?([/!])([a-z]+)(?=\s|$)([\s\S]*)$/i.exec(message.content);
    if (!m || (m[1] && m[1] !== this.deps.client.user?.id)) return null;
    const name = m[3]!.toLowerCase();
    return { name, text: m[4]!.trim(), known: this.byName.has(name) || HELP.has(name), prefix: m[2]! };
  }

  isCommand(message: Message): boolean {
    return this.read(message)?.known === true;
  }

  /** Runs the command in a message. Returns whether there was one. */
  async handle(message: Message): Promise<boolean> {
    const typed = this.read(message);
    if (!typed) return false;
    const { client, guildId } = this.deps;
    const at = { channelId: message.channelId, guildId: message.guildId };
    const trigger: Trigger = { userId: message.author.id, origin: at, at, command: { messageId: message.id, staff: false, gone: false } };
    const guild = client.guilds.cache.get(guildId);
    const member = guild ? await this.memberOf(guild, message.author.id) : null;
    const tell = async (content: string, to = trigger): Promise<true> => {
      await this.deps.interactions().tell(to, { content, allowed_mentions: { parse: [] } });
      return true;
    };

    if (!guild || !member) return typed.known ? tell(`This bot only serves the ${this.deps.clanName} server: join it to use me here.`) : false;
    if (!typed.known) {
      // A slip of the finger is worth a word; anything else after a slash is none of Ordis's business.
      const meant = typed.prefix === '/' ? this.deps.commands.find((c) => isNear(typed.name, c.data.name) && this.mayUse(c, member, message.channelId)) : undefined;
      return meant ? tell(`⚠️ There is no \`/${typed.name}\`. Did you mean \`${typedName(meant.data.name)}\`?`) : false;
    }
    if (HELP.has(typed.name)) {
      await this.help(trigger, typed.text, member);
      return true;
    }

    const command = this.byName.get(typed.name)!;
    const { data } = command;
    if (!message.guildId && !DM_COMMAND_NAMES.has(data.name)) return tell(`⚠️ \`${typedName(data.name)}\` works in the server only.`);
    if (!this.mayUse(command, member, message.channelId)) {
      const needs = [...new Set(new PermissionsBitField(BigInt(data.default_member_permissions!)).toArray().map(permissionLabel))];
      return tell(`⚠️ \`${typedName(data.name)}\` is for staff: it needs the ${needs.join(' and ')} permission.`);
    }

    const files = await this.filesOf(message, shape(command));
    const parsed = await parseCommand(shape(command), typed.text, files.map((f) => f.id), this.lookup(guild, trigger, data.name));
    const resolved = parsed.ok ? await this.resolve(guild, parsed.values, files) : { problem: `${parsed.problem}\n${howTo(shape(command), parsed.sub)}` };

    // What only the staff would have seen on Discord doesn't stay in the channel, and neither does a member's AlecaFrame link.
    const secret = data.name === 'alecaframe' && parsed.sub === 'link';
    const hidden = message.guildId !== null && (isStaff(data) || secret);
    // Fluxer deletes the files of a message with it: one whose file the command still has to read goes once it is answered.
    const later = hidden && message.attachments.size > 0 && !('problem' in resolved);
    const gone = hidden && (later || (await this.remove(message)));
    const run: Trigger = { ...trigger, command: { messageId: message.id, staff: hidden, gone, ...(later ? { answered: () => void this.remove(message) } : {}) } };
    if (hidden && secret) {
      const text = gone ? `I deleted your message in <#${message.channelId}>: whoever has that link can read your AlecaFrame data.` : `⚠️ Delete your message in <#${message.channelId}>: whoever has that link can read your AlecaFrame data.`;
      await tell(`${text} Next time, send it to me here.`, run);
    }
    if (!parsed.ok || 'problem' in resolved) {
      const written = gone ? `\nYou wrote:\n\`\`\`\n${message.content.replaceAll('```', "'''").slice(0, 1000)}\n\`\`\`` : '';
      return tell(`⚠️ ${(resolved as { problem: string }).problem}${written}`, run);
    }
    const options = parsed.values.map((v) => ({ name: v.name, type: v.type, value: v.value }));
    this.deps.interactions().command(run, { name: data.name, options: parsed.sub ? [{ name: parsed.sub, type: Type.Subcommand, options }] : options, resolved: resolved.data });
    return true;
  }

  private async memberOf(guild: Guild, userId: string): Promise<GuildMember | null> {
    try {
      return await guild.members.fetch(userId);
    } catch (err) {
      if (err instanceof DiscordAPIError && (err.code === 10007 || err.code === 10013)) return null;
      throw err;
    }
  }

  private mayUse(command: Command, member: GuildMember, channelId: string): boolean {
    const needs = command.data.default_member_permissions;
    return !needs || permissionsIn(member, channelId).has(BigInt(needs));
  }

  private async help(trigger: Trigger, text: string, member: GuildMember): Promise<void> {
    const usable = this.deps.commands.filter((c) => this.mayUse(c, member, trigger.at.channelId) && (trigger.at.guildId || DM_COMMAND_NAMES.has(c.data.name)));
    const name = /^[/!]?([a-z]+)/i.exec(text)?.[1]?.toLowerCase();
    const one = usable.find((c) => c.data.name === name);
    const body = one ? commandHelp(shape(one), this.deps.colour) : helpBody(usable.map(shape), { staff: usable.some((c) => isStaff(c.data)), direct: !trigger.at.guildId, colour: this.deps.colour, botName: this.deps.botName() });
    await this.deps.interactions().tell(trigger, body);
  }

  /** The files of the message, or of the one it answers: a picture that is already there needn't be sent again. */
  private async filesOf(message: Message, command: CommandShape): Promise<Attachment[]> {
    if (message.attachments.size) return [...message.attachments.values()];
    const wants = [...(command.options ?? []), ...(command.options ?? []).flatMap((o) => o.options ?? [])].some((o) => o.type === Type.Attachment);
    if (!wants || !message.reference?.messageId) return [];
    const answered = await message.fetchReference().catch(() => null);
    return [...(answered?.attachments.values() ?? [])];
  }

  private lookup(guild: Guild, trigger: Trigger, command: string): Lookup {
    const id = (text: string, mention: RegExp) => mention.exec(text)?.[1] ?? /^\d{17,20}$/.exec(text)?.[0];
    return {
      user: (text, loose) => {
        const given = id(text, /^<@!?(\d+)>$/);
        if (given) return { id: given };
        if (!loose && !text.startsWith('@')) return null;
        return byName(guild.members.cache.values(), (m) => [m.nickname, m.user.globalName, m.user.username], text, loose, 'members');
      },
      role: (text, loose) => {
        const given = id(text, /^<@&(\d+)>$/);
        if (given) return guild.roles.cache.has(given) ? { id: given } : null;
        if (!loose && !text.startsWith('@')) return null;
        return byName(guild.roles.cache.filter((r) => r.id !== guild.id).values(), (r) => [r.name], text, loose, 'roles');
      },
      channel: (text, loose, types) => {
        const fits = (type: ChannelType) => !types?.length || types.includes(type);
        const given = id(text, /^<#(\d+)>$/) ?? /\/channels\/\d+\/(\d+)(?:\/\d+)?$/.exec(text)?.[1];
        const wrong = (c: { name: string; type: ChannelType }): Found => ({ problem: `**${c.name}** is a ${KINDS[c.type] ?? 'channel of another kind'}. This needs a ${(types ?? []).map((t) => KINDS[t as ChannelType] ?? 'channel').filter((k, i, all) => all.indexOf(k) === i).join(' or ')}.` });
        if (given) {
          const c = guild.channels.cache.get(given);
          return !c ? null : fits(c.type) ? { id: c.id } : wrong(c);
        }
        if (!loose && !text.startsWith('#')) return null;
        const all = [...guild.channels.cache.values()].filter((c) => !c.isThread());
        const hit = byName(all.filter((c) => fits(c.type)), (c) => [c.name], text, loose, 'channels');
        if (hit) return hit;
        const other = byName(all, (c) => [c.name], text, false, 'channels');
        return other && 'id' in other ? wrong(guild.channels.cache.get(other.id)! as { name: string; type: ChannelType }) : null;
      },
      suggest: (option, typed, given, sub) => {
        const c = this.byName.get(command)!;
        if (!c.autocomplete) return Promise.resolve([]);
        const definitions = (sub ? shape(c).options?.find((o) => o.name === sub)?.options : shape(c).options) ?? [];
        const options = [...given.filter((v) => v.name !== option), { name: option, type: definitions.find((o) => o.name === option)?.type ?? Type.String, value: typed, focused: true }];
        return this.deps.interactions().suggest(trigger, { name: command, options: sub ? [{ name: sub, type: Type.Subcommand, options }] : options });
      },
    };
  }

  /** The people, channels, roles and files the options name, as Discord sends them along with a command. */
  private async resolve(guild: Guild, values: readonly Value[], files: readonly Attachment[]): Promise<{ data: Json } | { problem: string }> {
    const data: Record<string, Json> = {};
    const add = (kind: string, id: string, entry: Json) => {
      (data[kind] ??= {})[id] = entry;
    };
    for (const v of values) {
      const id = String(v.value);
      if (v.type === Type.User) {
        const user = await this.deps.client.users.fetch(id).catch((err: unknown) => {
          if (err instanceof DiscordAPIError && err.status === 404) return null;
          throw err;
        });
        if (!user) return { problem: 'I found nobody with that ID.' };
        add('users', id, { id, username: user.username });
        const member = await this.memberOf(guild, id);
        if (member) add('members', id, { roles: member.roles.cache.filter((r) => r.id !== guild.id).map((r) => r.id) });
      } else if (v.type === Type.Channel) {
        const channel = guild.channels.cache.get(id)!;
        add('channels', id, { id, type: channel.type, name: channel.name, guild_id: guild.id });
      } else if (v.type === Type.Role) {
        add('roles', id, { id, name: guild.roles.cache.get(id)!.name });
      } else if (v.type === Type.Attachment) {
        add('attachments', id, rawAttachment(files.find((f) => f.id === id)!));
      }
    }
    return { data };
  }

  /** Takes the message with the command out of the channel. Returns whether it is gone. */
  private async remove(message: Message): Promise<boolean> {
    leaveOutOfLog(message.id, message.channelId);
    try {
      await this.deps.api().call('DELETE', `/channels/${message.channelId}/messages/${message.id}`);
      return true;
    } catch (err) {
      console.warn(`[fluxer] could not remove a staff command from #${message.channelId}:`, err instanceof Error ? err.message : err);
      return false;
    }
  }
}
