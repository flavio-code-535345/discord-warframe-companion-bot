import { randomUUID } from 'node:crypto';
import {
  type Client,
  ComponentType,
  DiscordAPIError,
  type GuildMember,
  InteractionResponseType,
  InteractionType,
  type InternalRequest,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  type RawFile,
  SnowflakeUtil,
} from 'discord.js';
import type { Notes } from './notes.js';
import type { Json } from './render.js';
import type { Api } from './rest.js';
import type { MessageRef, Owner, Place } from './state.js';

/**
 * Plays Discord's interaction service. Fluxer has no slash commands, buttons, menus or forms, so what a member types, taps or answers
 * (commands.ts, taps.ts, forms.ts) is handed to discord.js as the interaction Discord would have sent, and the answer discord.js sends to
 * the interaction routes is turned into Fluxer messages here. The commands and handlers of Ordis run unchanged.
 *
 * What only the member should see: a short text stands in the channel for a moment (notes.ts), anything bigger comes as a private message,
 * with 📬 on the command. Answers to staff commands always come privately.
 */

/** What a member did, and where. */
export interface Trigger {
  userId: string;
  /** The channel the interaction belongs to: for a press in a private answer, the one where the command was typed. */
  origin: Place;
  /** The channel the member is in. */
  at: Place;
  /** The message with the command. `answered` is called with the first answer. */
  command?: { messageId: string; staff: boolean; gone: boolean; answered?: () => void };
  /** The message the button or menu belongs to: `update` changes it. */
  source?: MessageRef;
}

interface Session extends Trigger {
  id: string;
  token: string;
  /** Ordis said it is working on it: the first answer that follows is public or private as announced. */
  deferred: 'public' | 'private' | null;
  original: (MessageRef & { note: boolean }) | null;
  /** The channels of the answers after the first one. */
  others: Map<string, string>;
  typing: NodeJS.Timeout | null;
  suggest: ((choices: Choice[]) => void) | null;
  /** Called when the member sees an answer to a press. */
  shown: (() => void) | null;
  /** The answers of one interaction are given one after the other: an edit waits for the message it edits. */
  last: Promise<unknown>;
  usedAt: number;
}

export interface Choice {
  name: string;
  value: string | number;
}

export interface FormRequest {
  custom_id: string;
  title: string;
  components: Json[];
}

export interface InteractionDeps {
  client: Client;
  api: () => Api;
  notes: Pick<Notes, 'keep' | 'remove'>;
  /** Asks the questions of a form (a modal). */
  ask: (trigger: Trigger, form: FormRequest) => Promise<void>;
}

const TOKEN = /^fxi_/;
const CALLBACK = /^\/interactions\/\d+\/([^/]+)\/callback$/;
const WEBHOOK = /^\/webhooks\/\d+\/(fxi_[^/]+?)(?:\/messages\/([^/?]+))?$/;
/** Restoring a backup answers as it goes and creates ten roles or channels a minute: that can take the better part of an hour. */
const SESSION_MS = 90 * 60_000;
const TYPING_EVERY_MS = 8000;
const TYPING_FOR_MS = 5 * 60_000;
const SUGGEST_MS = 5000;
/** How long the next press on the same message waits at most for the answer to the one before. */
const PRESS_MS = 4000;
const NOTE_LENGTH = 300;
const ERROR_LENGTH = 1200;
const MAILBOX = '📬';

export const DMS_CLOSED = '📪 I could not send you a direct message, and the answer is only for you. Turn on “Let bots in this community DM you” in this community’s Privacy settings, then try again.';

const text = (body: Json): string => (typeof body.content === 'string' ? body.content : '');
const empty = (v: unknown): boolean => !Array.isArray(v) || v.length === 0;
const ephemeral = (body: Json): boolean => typeof body.flags === 'number' && (body.flags & MessageFlags.Ephemeral) !== 0;
const plain = (body: unknown): Json => (body === undefined || body === null ? {} : (JSON.parse(JSON.stringify(body)) as Json));

const isDeferral = (req: InternalRequest): boolean => [InteractionResponseType.DeferredChannelMessageWithSource, InteractionResponseType.DeferredMessageUpdate].includes((req.body as { type?: number } | undefined)?.type ?? 0);

/** Whether an answer for one member is short enough to stand in the channel for a moment: a line of text, or a refusal. */
export function isNote(body: Json, files: readonly unknown[] = []): boolean {
  if (files.length || !empty(body.embeds) || !empty(body.components) || !text(body)) return false;
  return text(body).length <= (text(body).startsWith('⚠️') ? ERROR_LENGTH : NOTE_LENGTH);
}

/** Long enough to read it. */
export const noteMs = (content: string): number => Math.min(60_000, 12_000 + content.length * 50);

/** The reply doesn't ping the member who asked, as an answer to a slash command doesn't. */
const quiet = (body: Json): Json => ({ ...body, allowed_mentions: { ...((body.allowed_mentions as Json | undefined) ?? { parse: ['users'] }), replied_user: false } });

/**
 * A member's permissions in a channel. Fluxer has no permission for events: there, who manages the server manages them.
 */
export function permissionsIn(member: GuildMember, channelId: string): PermissionsBitField {
  const channel = member.guild.channels.resolve(channelId) ?? null;
  const permissions = new PermissionsBitField((channel ? channel.permissionsFor(member) : member.permissions).bitfield);
  if (permissions.has(PermissionFlagsBits.ManageGuild)) permissions.add(PermissionFlagsBits.ManageEvents, PermissionFlagsBits.CreateEvents);
  return permissions;
}

/** Whether Fluxer didn't let a message through: the member takes none from Ordis, or Ordis may not write there. */
export const refused = (err: unknown): boolean => err instanceof DiscordAPIError && (err.status === 403 || err.code === 50007);

export class Interactions {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly deps: InteractionDeps) {}

  // --- from the member to Ordis ---

  /** A command with its options, as Discord would have sent it. */
  command(trigger: Trigger, data: Json): void {
    const s = this.open(trigger);
    this.dispatch(s, InteractionType.ApplicationCommand, { id: SnowflakeUtil.generate().toString(), type: 1, ...(trigger.origin.guildId ? { guild_id: trigger.origin.guildId } : {}), ...data });
  }

  /** A button that was tapped, or a menu with the values picked. Resolves when it was answered, or after a moment without an answer. */
  press(trigger: Trigger & { source: MessageRef }, customId: string, values?: string[]): Promise<void> {
    const s = this.open(trigger);
    const { channelId, messageId } = trigger.source;
    const shown = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, PRESS_MS).unref();
      s.shown = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    this.dispatch(
      s,
      InteractionType.MessageComponent,
      { custom_id: customId, component_type: values ? ComponentType.StringSelect : ComponentType.Button, ...(values ? { values } : {}) },
      { message: { id: messageId, channel_id: channelId } },
    );
    return shown;
  }

  /** A form that was filled in. */
  submit(trigger: Trigger, customId: string, answers: { id: string; value: string }[]): void {
    const rows = answers.map((a) => ({ type: ComponentType.ActionRow, components: [{ type: ComponentType.TextInput, custom_id: a.id, value: a.value }] }));
    this.dispatch(this.open(trigger), InteractionType.ModalSubmit, { custom_id: customId, components: rows });
  }

  /** Tells a member something no command of Ordis is behind: the help, or what is wrong with a command. */
  async tell(trigger: Trigger, body: Json): Promise<void> {
    const s = this.open(trigger);
    this.sessions.delete(s.token);
    await this.deliver(s, body, [], true);
  }

  /** What a command suggests for the option being typed; nothing when it takes too long or has no suggestions. */
  suggest(trigger: Trigger, data: Json): Promise<Choice[]> {
    const s = this.open(trigger);
    return new Promise<Choice[]>((resolve) => {
      const done = (choices: Choice[]) => {
        clearTimeout(timer);
        this.sessions.delete(s.token);
        resolve(choices);
      };
      const timer = setTimeout(() => done([]), SUGGEST_MS).unref();
      s.suggest = done;
      this.dispatch(s, InteractionType.ApplicationCommandAutocomplete, { id: SnowflakeUtil.generate().toString(), type: 1, ...(trigger.origin.guildId ? { guild_id: trigger.origin.guildId } : {}), ...data });
    });
  }

  private open(trigger: Trigger): Session {
    const now = Date.now();
    for (const [token, s] of this.sessions) if (now - s.usedAt > SESSION_MS) this.sessions.delete(token);
    const token = `fxi_${randomUUID()}`;
    const s: Session = { ...trigger, id: SnowflakeUtil.generate().toString(), token, deferred: null, original: null, others: new Map(), typing: null, suggest: null, shown: null, last: Promise.resolve(), usedAt: now };
    this.sessions.set(token, s);
    return s;
  }

  private dispatch(s: Session, type: InteractionType, data: Json, extra: Json = {}): void {
    const { client } = this.deps;
    const guild = s.origin.guildId ? client.guilds.cache.get(s.origin.guildId) : undefined;
    const member = guild?.members.cache.get(s.userId);
    const me = guild?.members.me;
    const channel = client.channels.cache.get(s.origin.channelId);
    const raw = {
      id: s.id,
      application_id: client.user!.id,
      type,
      token: s.token,
      version: 1,
      data,
      channel_id: s.origin.channelId,
      channel: { id: s.origin.channelId, type: channel?.type ?? (guild ? 0 : 1), ...(guild ? { guild_id: guild.id } : {}) },
      ...(guild && member
        ? { guild_id: guild.id, member: { user: { id: s.userId }, roles: member.roles.cache.filter((r) => r.id !== guild.id).map((r) => r.id), permissions: permissionsIn(member, s.origin.channelId).bitfield.toString() } }
        : { user: { id: s.userId } }),
      app_permissions: (me ? permissionsIn(me, s.origin.channelId) : new PermissionsBitField(PermissionsBitField.Default)).bitfield.toString(),
      locale: 'en-US',
      guild_locale: 'en-US',
      entitlements: [],
      authorizing_integration_owners: guild ? { 0: guild.id } : {},
      context: guild ? 0 : 1,
      attachment_size_limit: 50 * 1024 * 1024,
      ...extra,
    };
    (client as unknown as { actions: { InteractionCreate: { handle(raw: unknown): void } } }).actions.InteractionCreate.handle(raw);
  }

  // --- from Ordis to the member ---

  /** Answers a request to Discord's interaction routes; null when it is another one. */
  route(req: InternalRequest): Promise<unknown> | null {
    const callback = CALLBACK.exec(req.fullRoute);
    const webhook = callback ? null : WEBHOOK.exec(req.fullRoute);
    const token = callback?.[1] ?? webhook?.[1];
    if (!token || !TOKEN.test(token)) return null;
    const s = this.sessions.get(token);
    if (!s) return Promise.reject(new DiscordAPIError({ code: 50027, message: 'Invalid Webhook Token' }, 50027, 401, req.method, req.fullRoute, {}));
    s.usedAt = Date.now();
    const answer = s.last.then(() => this.handle(s, req, callback !== null, webhook?.[2]));
    // "Ordis is thinking…" is no answer yet: the one that follows is.
    s.last = answer.catch(() => {}).then(() => (callback && isDeferral(req) ? undefined : s.shown?.()));
    return answer;
  }

  private async handle(s: Session, req: InternalRequest, callback: boolean, id: string | undefined): Promise<unknown> {
    const files = req.files ?? [];
    if (callback) return this.callback(s, req, files);
    if (req.method === 'POST') return this.followUp(s, plain(req.body), files);
    if (!id || id === '@original' || id === s.original?.messageId) {
      if (req.method === 'PATCH') return this.editOriginal(s, plain(req.body), files);
      if (req.method === 'DELETE') return this.deleteOriginal(s);
      if (!s.original) throw this.unknown(req);
      return this.fetch(s.original);
    }
    const channelId = s.others.get(id);
    if (!channelId) throw this.unknown(req);
    if (req.method === 'PATCH') return this.deps.api().edit(channelId, id, plain(req.body), files);
    if (req.method === 'DELETE') return this.deps.api().call('DELETE', `/channels/${channelId}/messages/${id}`);
    return this.fetch({ channelId, messageId: id });
  }

  private unknown = (req: InternalRequest) => new DiscordAPIError({ code: 10008, message: 'Unknown Message' }, 10008, 404, req.method, req.fullRoute, {});
  private fetch = (ref: MessageRef) => this.deps.api().call('GET', `/channels/${ref.channelId}/messages/${ref.messageId}`);

  private async callback(s: Session, req: InternalRequest, files: RawFile[]): Promise<unknown> {
    const { type, data = {} } = plain(req.body) as { type: InteractionResponseType; data?: Json };
    let message: Json | undefined;
    switch (type) {
      case InteractionResponseType.ChannelMessageWithSource:
        message = await this.first(s, data, files, ephemeral(data));
        break;
      case InteractionResponseType.DeferredChannelMessageWithSource:
        s.deferred = ephemeral(data) ? 'private' : 'public';
        this.startTyping(s);
        break;
      case InteractionResponseType.DeferredMessageUpdate:
        s.original = s.source ? { ...s.source, note: false } : null;
        break;
      case InteractionResponseType.UpdateMessage:
        if (!s.source) throw this.unknown(req);
        message = await this.deps.api().edit(s.source.channelId, s.source.messageId, data, files);
        s.original = { ...s.source, note: false };
        break;
      case InteractionResponseType.ApplicationCommandAutocompleteResult:
        s.suggest?.((data.choices as Choice[] | undefined) ?? []);
        break;
      case InteractionResponseType.Modal:
        await this.deps.ask(s, data as unknown as FormRequest);
        break;
      default:
        throw new Error(`Interaction answer ${type} has no counterpart on Fluxer`);
    }
    if (req.query?.get('with_response') !== 'true') return undefined;
    return { interaction: { id: s.id, type: 2, ...(message ? { response_message_id: message.id } : {}), response_message_ephemeral: ephemeral(data), response_message_loading: s.deferred !== null }, resource: { type, ...(message ? { message } : {}) } };
  }

  /** The first answer, which `editReply` and `deleteReply` speak of from then on. */
  private async first(s: Session, body: Json, files: RawFile[], isPrivate: boolean): Promise<Json> {
    const answered = s.command?.answered;
    if (answered) delete s.command!.answered;
    const { message, note } = await this.deliver(s, body, files, isPrivate).finally(answered);
    s.original = { channelId: String(message.channel_id), messageId: String(message.id), note };
    s.deferred = null;
    return message;
  }

  private async followUp(s: Session, body: Json, files: RawFile[]): Promise<Json> {
    // After "Ordis is thinking…", the first answer is the one that was announced.
    if (s.deferred && !s.original) return this.first(s, body, files, ephemeral(body) || s.deferred === 'private');
    const { message } = await this.deliver(s, body, files, ephemeral(body));
    s.others.set(String(message.id), String(message.channel_id));
    return message;
  }

  private async editOriginal(s: Session, body: Json, files: RawFile[]): Promise<Json> {
    const o = s.original;
    if (!o) return this.first(s, body, files, s.deferred === 'private');
    if (!o.note) return this.deps.api().edit(o.channelId, o.messageId, body, files);
    // A moment's note that grew into a card moves to where it can be read in peace.
    if (!isNote(body, files)) {
      await this.deps.notes.remove(o);
      return this.first(s, body, files, true);
    }
    const message = await this.deps.api().edit(o.channelId, o.messageId, body, files);
    this.deps.notes.keep(o, noteMs(text(body)));
    return message;
  }

  private async deleteOriginal(s: Session): Promise<void> {
    this.stopTyping(s);
    const o = s.original;
    s.original = null;
    if (o?.note) await this.deps.notes.remove(o);
    else if (o) await this.deps.api().call('DELETE', `/channels/${o.channelId}/messages/${o.messageId}`);
  }

  private async deliver(s: Session, body: Json, files: RawFile[], isPrivate: boolean): Promise<{ message: Json; note: boolean }> {
    this.stopTyping(s);
    const direct = s.at.guildId === null;
    const owner: Owner = { userId: s.userId, origin: s.origin.guildId ? s.origin : null, source: null };
    if (!isPrivate) {
      // An answer for everyone goes to the channel the interaction belongs to, also when the button stood in a private message.
      const channelId = direct && s.origin.guildId ? s.origin.channelId : s.at.channelId;
      try {
        return { message: await this.deps.api().send(channelId, this.replying(s, quiet(body), channelId), files), note: false };
      } catch (err) {
        // A slash command is answered even where the bot may not write: here the member gets it in private.
        if (!refused(err) || direct) throw err;
        const dm = await this.deps.client.users.createDM(s.userId);
        return { message: await this.deps.api().send(dm.id, quiet(body), files, owner), note: false };
      }
    }
    if (direct) return { message: await this.deps.api().send(s.at.channelId, quiet(body), files, owner), note: false };
    if (s.command && !s.command.staff && isNote(body, files)) return { message: await this.note(s, body), note: true };
    try {
      const dm = await this.deps.client.users.createDM(s.userId);
      const message = await this.deps.api().send(dm.id, quiet(body), files, owner);
      if (s.command && !s.command.gone) void this.mark(s.at.channelId, s.command.messageId);
      return { message, note: false };
    } catch (err) {
      if (!refused(err)) throw err;
      const short = isNote(body, files) && !s.command?.staff;
      return { message: await this.note(s, short ? body : { content: DMS_CLOSED }), note: true };
    }
  }

  /** The answer refers to the command, or to the message whose button was tapped. */
  private replying(s: Session, body: Json, channelId: string): Json {
    const messageId = s.command && !s.command.gone ? s.command.messageId : s.source?.channelId === channelId ? s.source.messageId : null;
    return messageId && s.at.guildId ? { ...body, message_reference: { message_id: messageId, fail_if_not_exists: false } } : body;
  }

  private async note(s: Session, body: Json): Promise<Json> {
    // Without a command to answer to, it says whom it is for.
    const content = s.command && !s.command.gone ? text(body) : `<@${s.userId}> ${text(body)}`;
    const message = await this.deps.api().send(s.at.channelId, this.replying(s, { content, flags: MessageFlags.SuppressNotifications, allowed_mentions: { parse: [], replied_user: false } }, s.at.channelId));
    this.deps.notes.keep({ channelId: String(message.channel_id), messageId: String(message.id) }, noteMs(content));
    return message;
  }

  /** 📬 on the command: the answer came as a private message. */
  private async mark(channelId: string, messageId: string): Promise<void> {
    try {
      await this.deps.api().call('PUT', `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(MAILBOX)}/@me`);
    } catch {
      // Without the permission to react there is no mark; the answer is there all the same.
    }
  }

  private startTyping(s: Session): void {
    this.stopTyping(s);
    const until = Date.now() + TYPING_FOR_MS;
    const type = () => {
      if (Date.now() > until) return this.stopTyping(s);
      this.deps.api().call('POST', `/channels/${s.at.channelId}/typing`).catch(() => {});
    };
    s.typing = setInterval(type, TYPING_EVERY_MS).unref();
    type();
  }

  private stopTyping(s: Session): void {
    if (s.typing) clearInterval(s.typing);
    s.typing = null;
  }
}
