import { FallReport } from './messages';

export interface ActiveFall {
  id: number;
  confirmed: boolean;
}

/**
 * Combines the watch's events, its status and Node-RED's alert into one answer: is there a fall
 * right now? Only a cancellation or an acknowledgement ends one: a watch that restarts and says
 * NORMAL must not hide a confirmed fall.
 */
export class FallTracker {
  active: ActiveFall | null = null;
  /** Falls already dealt with, so that a late status does not bring them back */
  private readonly closed = new Set<number>();

  /** Live message from the watch */
  event({ state, eventId }: FallReport): void {
    // A new SUSPECT is always a new fall, even if a reset watch reuses an old id.
    if (state === 'SUSPECT') this.closed.delete(eventId);
    if (state === 'CANCELLED') this.close(eventId);
    else this.report({ state, eventId });
  }

  /** Current state repeated by the watch's status or by Node-RED */
  report({ state, eventId }: FallReport): void {
    if ((state !== 'SUSPECT' && state !== 'CONFIRMED') || this.closed.has(eventId)) return;
    this.active = { id: eventId, confirmed: state === 'CONFIRMED' || !!this.active?.confirmed };
  }

  close(eventId: number): void {
    this.closed.add(eventId);
    if (this.active?.id === eventId) this.active = null;
  }
}
