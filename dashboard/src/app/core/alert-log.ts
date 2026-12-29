import { LIMITS } from './config';
import { Vitals } from './messages';

export type AlertType =
  'fall' | 'fall-suspect' | 'bpm-high' | 'bpm-low' | 'spo2-low' | 'battery-low' | 'offline';

export interface Alert {
  id: string;
  type: AlertType;
  /** Reading that triggered the alert, already formatted */
  detail: string;
  startedAt: number;
  /** null while the problem is still there */
  endedAt: number | null;
}

export const ALERT_LABELS: Record<AlertType, string> = {
  fall: 'Fall confirmed',
  'fall-suspect': 'Possible fall, checking',
  'bpm-high': 'High heart rate',
  'bpm-low': 'Low heart rate',
  'spo2-low': 'Low oxygen',
  'battery-low': 'Low battery',
  offline: 'Watch offline',
};

const MAX_ALERTS = 200;

/** Turns a stream of readings into alerts with a start and an end. No Angular, so it is easy to test. */
export class AlertLog {
  /** Consecutive readings that disagree with the current state, per alert type */
  private readonly streaks = new Map<AlertType, number>();

  constructor(public alerts: readonly Alert[] = []) {}

  vitals({ bpm, spo2 }: Vitals, now: number): void {
    if (bpm === null) {
      this.streaks.delete('bpm-high');
      this.streaks.delete('bpm-low');
    } else {
      this.confirm('bpm-high', bpm > LIMITS.bpmHigh, `${bpm} BPM`, now);
      this.confirm('bpm-low', bpm < LIMITS.bpmLow, `${bpm} BPM`, now);
    }
    if (spo2 === null) this.streaks.delete('spo2-low');
    else this.confirm('spo2-low', spo2 < LIMITS.spo2Low, `${spo2}% SpO2`, now);
  }

  /** Opens or closes an alert immediately. Repeating the same state does nothing. */
  set(type: AlertType, active: boolean, detail: string, now: number): void {
    const current = this.alerts.find((alert) => alert.type === type && alert.endedAt === null);
    if (active && !current) {
      const alert: Alert = { id: `${now}-${type}`, type, detail, startedAt: now, endedAt: null };
      this.alerts = [alert, ...this.alerts].slice(0, MAX_ALERTS);
    } else if (!active && current) {
      this.alerts = this.alerts.map((alert) =>
        alert === current ? { ...alert, endedAt: now } : alert,
      );
    }
  }

  /** Active alerts stay: the problem is still there. */
  clearEnded(): void {
    this.alerts = this.alerts.filter((alert) => alert.endedAt === null);
  }

  private confirm(type: AlertType, bad: boolean, detail: string, now: number): void {
    const active = this.alerts.some((alert) => alert.type === type && alert.endedAt === null);
    const streak = bad === active ? 0 : (this.streaks.get(type) ?? 0) + 1;
    if (streak >= LIMITS.confirmReadings) {
      this.set(type, bad, detail, now);
      this.streaks.delete(type);
    } else {
      this.streaks.set(type, streak);
    }
  }
}
