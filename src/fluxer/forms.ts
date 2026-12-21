import { type Client, ComponentType, type Message } from 'discord.js';
import { UserError } from '../errors.js';
import { DMS_CLOSED, type FormRequest, type Interactions, type Trigger, refused } from './interactions.js';
import type { Json } from './render.js';
import type { Api } from './rest.js';
import type { FluxerState, Form, FormField } from './state.js';

/**
 * A form (Discord's modal) as a conversation: Fluxer has none, so Ordis asks one field after the other in a private message. What was
 * answered so far is written down, so a restart in between loses nothing.
 */

/** A form left alone this long is forgotten: from then on a message in the conversation is just a message again. */
const FORM_MS = 20 * 60_000;
const SHOWN_VALUE = 1500;

const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);

/** The text fields of a form, in their order. */
export function formFields(request: FormRequest): FormField[] {
  return list(request.components)
    .flatMap((row) => list(row.components))
    .filter((c) => c.type === ComponentType.TextInput)
    .map((c) => ({
      id: String(c.custom_id),
      label: String(c.label ?? c.custom_id),
      // Discord's fields are required unless they say otherwise.
      required: c.required !== false,
      max: typeof c.max_length === 'number' ? c.max_length : 4000,
      hint: c.placeholder ? String(c.placeholder) : null,
      value: c.value ? String(c.value) : null,
    }));
}

/** The question for the field the form is at (pure). */
export function question(form: Form): string {
  const step = form.answers.length;
  const f = form.fields[step]!;
  const ways = [
    f.value ? '`skip` keeps it as it is' : f.required ? null : '`skip` leaves it empty',
    f.value && !f.required ? '`empty` clears it' : null,
    '`cancel` stops',
  ].filter(Boolean);
  const value = f.value && f.value.length > SHOWN_VALUE ? `${f.value.slice(0, SHOWN_VALUE)}…` : f.value;
  return [
    `**${form.title}** · ${step + 1} of ${form.fields.length}`,
    `**${f.label}**${f.hint ? `\n-# For example: ${f.hint}` : ''}`,
    value ? `Now:\n${value.split('\n').map((l) => `> ${l}`).join('\n')}` : null,
    `-# Answer here with one message (at most ${f.max} characters). ${ways.join(' · ')}.`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** What an answer means for the form (pure): the next state, or why it can't be taken. */
export function answerForm(form: Form, text: string): { form: Form } | { problem: string } | { cancelled: true } {
  const f = form.fields[form.answers.length]!;
  const word = text.trim().toLowerCase().replace(/^`|`$/g, '');
  const next = (value: string) => ({ form: { ...form, answers: [...form.answers, value] } });
  if (word === 'cancel') return { cancelled: true };
  if (word === 'skip') return f.value || !f.required ? next(f.value ?? '') : { problem: 'This one is needed. Send the text, or `cancel`.' };
  if (word === 'empty' && !f.required) return next('');
  if (!text.trim()) return { problem: 'I need text here, and a file has none: send a message with it (for a picture, its link).' };
  if (text.length > f.max) return { problem: `That is ${text.length} characters and ${f.max} fit. Send it again, shorter.` };
  return next(text);
}

export class Forms {
  constructor(
    private readonly deps: { client: Client; api: () => Pick<Api, 'send'>; state: FluxerState; interactions: () => Pick<Interactions, 'submit'> },
  ) {}

  async ask(trigger: Trigger, request: FormRequest): Promise<void> {
    const form: Form = { customId: request.custom_id, title: request.title, fields: formFields(request), answers: [], origin: trigger.origin };
    try {
      const dm = await this.deps.client.users.createDM(trigger.userId);
      // Written down first: the answer can be here before Fluxer has confirmed the question.
      this.deps.state.saveForm(trigger.userId, dm.id, form);
      await this.say(dm.id, question(form));
    } catch (err) {
      this.deps.state.dropForm(trigger.userId);
      throw refused(err) ? new UserError(DMS_CLOSED) : err;
    }
  }

  /** A private message while a form is open is the answer to its question. Returns whether it was one. */
  async answer(message: Message): Promise<boolean> {
    const open = this.deps.state.form(message.author.id, Date.now() - FORM_MS);
    if (!open || open.channelId !== message.channelId) return false;
    const { channelId, ...form } = open;
    const result = answerForm(form, message.content);
    if ('problem' in result) await this.say(channelId, `⚠️ ${result.problem}`);
    else if ('cancelled' in result) {
      this.deps.state.dropForm(message.author.id);
      await this.say(channelId, 'Stopped. Nothing was changed.');
    } else if (result.form.answers.length < form.fields.length) {
      this.deps.state.saveForm(message.author.id, channelId, result.form);
      await this.say(channelId, question(result.form));
    } else {
      this.deps.state.dropForm(message.author.id);
      const answers = result.form.fields.map((f, i) => ({ id: f.id, value: result.form.answers[i]! }));
      this.deps.interactions().submit({ userId: message.author.id, origin: form.origin, at: { channelId, guildId: null } }, form.customId, answers);
    }
    return true;
  }

  private say = (channelId: string, content: string) => this.deps.api().send(channelId, { content, allowed_mentions: { parse: [] } });
}
