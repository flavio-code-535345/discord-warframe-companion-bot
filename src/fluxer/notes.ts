import type { Api } from './rest.js';
import type { FluxerState, MessageRef } from './state.js';

/**
 * Messages that delete themselves: Fluxer has no answers only one person sees, so a short one stands in the channel for a moment. They are
 * written down, so a restart in between doesn't leave them behind (the `fluxer-tidy` job calls `sweep`).
 */
export class Notes {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** The ones being deleted right now: the time of a note can run out just as the job sweeps. */
  private readonly going = new Map<string, Promise<void>>();

  constructor(
    private readonly api: () => Pick<Api, 'call'>,
    private readonly state: Pick<FluxerState, 'addNote' | 'dropNote' | 'dueNotes'>,
  ) {}

  /** Deletes the message in `ms`; called again, the time starts over. */
  keep(ref: MessageRef, ms: number): void {
    this.state.addNote(ref, Date.now() + ms);
    clearTimeout(this.timers.get(ref.messageId));
    this.timers.set(ref.messageId, setTimeout(() => void this.remove(ref), ms).unref());
  }

  remove(ref: MessageRef): Promise<void> {
    clearTimeout(this.timers.get(ref.messageId));
    this.timers.delete(ref.messageId);
    const going = this.going.get(ref.messageId) ?? this.delete(ref).finally(() => this.going.delete(ref.messageId));
    this.going.set(ref.messageId, going);
    return going;
  }

  private async delete(ref: MessageRef): Promise<void> {
    try {
      await this.api().call('DELETE', `/channels/${ref.channelId}/messages/${ref.messageId}`);
    } catch (err) {
      // A refusal means it is gone or out of reach; anything else (a failed connection) is tried again by the next sweep.
      const status = (err as { status?: number }).status ?? 0;
      if (status < 400 || status >= 500) return;
    }
    this.state.dropNote(ref.messageId);
  }

  async sweep(now = Date.now()): Promise<number> {
    const due = this.state.dueNotes(now);
    for (const ref of due) await this.remove(ref);
    return due.length;
  }
}
