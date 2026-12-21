import type { Store } from '../db.js';
import type { Controls } from './render.js';

/** A channel, and the server it is in (null for a private conversation). */
export interface Place {
  channelId: string;
  guildId: string | null;
}

export interface MessageRef {
  channelId: string;
  messageId: string;
}

/** Whose private answer a message is, and what a press in it belongs to. */
export interface Owner {
  /** Only this member may use the controls; null on a message for everyone. */
  userId: string | null;
  /** The channel the answer belongs to when that is not the one it stands in: a private answer to a command typed in a channel. */
  origin: Place | null;
  /** The message a press changes when that is another one: the options of a public menu, listed in a private message. */
  source: MessageRef | null;
}

export interface ControlRow extends Owner {
  messageId: string;
  channelId: string;
  controls: Controls;
  /** The reactions Ordis put under the message. */
  placed: string[];
  createdAt: number;
}

export interface FormField {
  id: string;
  label: string;
  required: boolean;
  max: number;
  hint: string | null;
  /** What stands in the field already: kept when the member skips the question. */
  value: string | null;
}

export interface Form {
  customId: string;
  title: string;
  fields: FormField[];
  answers: string[];
  origin: Place;
}

type Row = Record<string, unknown>;

function parse<T>(raw: unknown): T | null {
  try {
    return typeof raw === 'string' ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function toControls(r: Row | undefined): ControlRow | null {
  const controls = parse<Controls>(r?.layout);
  if (!r || !controls) return null;
  return {
    messageId: String(r.message_id),
    channelId: String(r.channel_id),
    userId: r.user_id ? String(r.user_id) : null,
    origin: parse<Place>(r.origin),
    source: parse<MessageRef>(r.source),
    controls,
    placed: parse<string[]>(r.placed) ?? [],
    createdAt: Number(r.created_at),
  };
}

/** What the Fluxer side remembers across restarts, in the tables `fluxer_*` of the bot's database (db.ts has their migration). */
export class FluxerState {
  constructor(private readonly store: Pick<Store, 'db'>) {}

  // --- controls ---

  controls(messageId: string): ControlRow | null {
    return toControls(this.store.db.prepare('SELECT * FROM fluxer_controls WHERE message_id = ?').get(messageId) as Row | undefined);
  }

  /** Writes the controls of a message. Whose it is and what it belongs to is set once; an edit keeps it. */
  saveControls(ref: MessageRef, controls: Controls, owner: Owner | null, now = Date.now()): void {
    const menus = controls.numbered && controls.items.some((c) => c.kind === 'menu') ? 1 : 0;
    this.store.db
      .prepare(
        `INSERT INTO fluxer_controls (message_id, channel_id, user_id, origin, source, layout, menus, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (message_id) DO UPDATE SET layout = excluded.layout, menus = excluded.menus`,
      )
      .run(
        ref.messageId,
        ref.channelId,
        owner?.userId ?? null,
        owner?.origin ? JSON.stringify(owner.origin) : null,
        owner?.source ? JSON.stringify(owner.source) : null,
        JSON.stringify(controls),
        menus,
        now,
      );
  }

  setPlaced(messageId: string, placed: string[]): void {
    this.store.db.prepare('UPDATE fluxer_controls SET placed = ? WHERE message_id = ?').run(JSON.stringify(placed), messageId);
  }

  forget(messageIds: readonly string[]): void {
    const controls = this.store.db.prepare('DELETE FROM fluxer_controls WHERE message_id = ?');
    const notes = this.store.db.prepare('DELETE FROM fluxer_notes WHERE message_id = ?');
    for (const id of messageIds) {
      controls.run(id);
      notes.run(id);
    }
  }

  /** The newest message of a private conversation with a menu to answer. */
  openMenu(channelId: string, since: number): ControlRow | null {
    return toControls(
      this.store.db.prepare('SELECT * FROM fluxer_controls WHERE channel_id = ? AND menus = 1 AND created_at >= ? ORDER BY created_at DESC, message_id DESC LIMIT 1').get(channelId, since) as Row | undefined,
    );
  }

  /** Private answers are for the moment: their controls go after a while. Those of public messages stay as long as the message does. */
  pruneControls(before: number): number {
    return Number(this.store.db.prepare('DELETE FROM fluxer_controls WHERE user_id IS NOT NULL AND created_at < ?').run(before).changes);
  }

  // --- forms ---

  form(userId: string, since: number): (Form & { channelId: string }) | null {
    const r = this.store.db.prepare('SELECT * FROM fluxer_forms WHERE user_id = ? AND created_at >= ?').get(userId, since) as Row | undefined;
    const form = parse<Form>(r?.data);
    return r && form ? { ...form, channelId: String(r.channel_id) } : null;
  }

  saveForm(userId: string, channelId: string, form: Form, now = Date.now()): void {
    this.store.db.prepare('INSERT OR REPLACE INTO fluxer_forms (user_id, channel_id, data, created_at) VALUES (?, ?, ?, ?)').run(userId, channelId, JSON.stringify(form), now);
  }

  dropForm(userId: string): void {
    this.store.db.prepare('DELETE FROM fluxer_forms WHERE user_id = ?').run(userId);
  }

  pruneForms(before: number): void {
    this.store.db.prepare('DELETE FROM fluxer_forms WHERE created_at < ?').run(before);
  }

  // --- messages that delete themselves ---

  addNote(ref: MessageRef, deleteAt: number): void {
    this.store.db.prepare('INSERT OR REPLACE INTO fluxer_notes (message_id, channel_id, delete_at) VALUES (?, ?, ?)').run(ref.messageId, ref.channelId, deleteAt);
  }

  dropNote(messageId: string): void {
    this.store.db.prepare('DELETE FROM fluxer_notes WHERE message_id = ?').run(messageId);
  }

  dueNotes(now: number): MessageRef[] {
    return (this.store.db.prepare('SELECT message_id, channel_id FROM fluxer_notes WHERE delete_at <= ? ORDER BY delete_at LIMIT 100').all(now) as Row[]).map((r) => ({ messageId: String(r.message_id), channelId: String(r.channel_id) }));
  }
}
