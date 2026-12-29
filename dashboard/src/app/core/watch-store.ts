import { computed, inject, Injectable, signal } from '@angular/core';
import { MqttConnectionState, MqttService } from 'ngx-mqtt';
import { firstValueFrom } from 'rxjs';
import { Alert, AlertLog } from './alert-log';
import { CHART_WINDOW_MS, LIMITS, STALE_AFTER_MS, STATUS_STALE_AFTER_MS, TOPICS } from './config';
import { ActiveFall, FallTracker } from './fall-tracker';
import { lastDays, startOfDay } from './history';
import { HistoryApi } from './history-api';
import {
  Command,
  Motion,
  parseJson,
  System,
  toAck,
  toFall,
  toMotion,
  toStatus,
  toVitals,
  Vitals,
} from './messages';

/**
 * online / offline  what the watch (or its Last Will) says
 * silent            said it was online, but its regular status messages have stopped
 * unknown           nothing received yet
 * no-broker         the dashboard itself is disconnected, so the watch could be in any state
 */
export type DeviceState = 'online' | 'offline' | 'silent' | 'unknown' | 'no-broker';

export interface Sample {
  time: number;
  bpm: number | null;
}

const STORAGE_KEY = 'watch-alerts';

/** Single source of truth: receives MQTT messages and exposes them to the pages as signals. */
@Injectable({ providedIn: 'root' })
export class WatchStore {
  private readonly mqtt = inject(MqttService);
  private readonly log = new AlertLog(loadAlerts());
  private readonly falls = new FallTracker();

  private readonly announcedOnline = signal<boolean | null>(null);
  private readonly lastStatusAt = signal(0);
  private readonly lastVitals = signal<Vitals | null>(null);
  private readonly lastVitalsAt = signal(0);

  /** Ticks every second so that stale data is noticed even when nothing arrives. */
  readonly now = signal(Date.now());
  readonly motion = signal<Motion | null>(null);
  private readonly motionAt = signal(0);
  readonly system = signal<System | null>(null);
  /** null until the jacket has announced itself */
  readonly jacketOnline = signal<boolean | null>(null);
  /** null until the jacket says whether its voice module answers */
  readonly jacketVoice = signal<boolean | null>(null);
  /** From the database, so it also covers the time when no dashboard was open. */
  private readonly historyApi = inject(HistoryApi);
  readonly history = this.historyApi.history;
  readonly activeFall = signal<ActiveFall | null>(null);
  readonly samples = signal<readonly Sample[]>([]);
  readonly alerts = signal<readonly Alert[]>(this.log.alerts);
  readonly activeAlerts = computed(() => this.alerts().filter((alert) => alert.endedAt === null));

  readonly deviceState = computed<DeviceState>(() => {
    if (this.mqtt.connectionState() !== MqttConnectionState.CONNECTED) return 'no-broker';
    const announced = this.announcedOnline();
    if (announced === null) return 'unknown';
    if (!announced) return 'offline';
    return this.now() - this.lastStatusAt() < STATUS_STALE_AFTER_MS ? 'online' : 'silent';
  });

  /** null as soon as the reading can no longer be called live */
  readonly vitals = computed(() =>
    this.deviceState() === 'online' && this.now() - this.lastVitalsAt() < STALE_AFTER_MS
      ? this.lastVitals()
      : null,
  );

  /** Live counter, or the last one recorded today. null: nothing was counted today. */
  readonly stepsToday = computed(() => {
    const motion = this.motion();
    if (motion && this.motionAt() >= startOfDay(this.now())) return motion.steps;
    const history = this.history();
    return history && lastDays(history, this.now(), 1)[0].steps;
  });

  constructor() {
    setInterval(() => this.now.set(Date.now()), 1000);

    this.listen(TOPICS.status, toStatus, ({ online, system, fall }, now, retained) => {
      this.announcedOnline.set(online);
      this.lastStatusAt.set(now);
      // A retained "offline" is old news from before this page was opened, not a new alert.
      if (online || !retained) this.log.set('offline', !online, 'Connection lost', now);
      if (fall) {
        this.falls.report(fall);
        this.logFall(now);
      }
      if (!system) return;
      this.system.set(system);
      const battery = system.batteryPct;
      if (battery !== null) {
        this.log.set('battery-low', battery < LIMITS.batteryLow, `${battery}%`, now);
      }
    });

    this.listen(TOPICS.event, toFall, (fall, now) => {
      this.falls.event(fall);
      this.logFall(now);
      this.refreshHistory();
    });

    this.listen(TOPICS.ack, toAck, (eventId, now) => {
      this.falls.close(eventId);
      this.logFall(now);
      this.refreshHistory();
    });

    // Lets a page opened after the fall catch up.
    this.listen(TOPICS.alert, toFall, (alert, now) => {
      if (alert.state === 'NORMAL') this.falls.close(alert.eventId);
      else this.falls.report(alert);
      this.logFall(now);
    });

    this.listen(TOPICS.jacketStatus, toStatus, ({ online, voice }) => {
      this.jacketOnline.set(online);
      this.jacketVoice.set(voice);
    });

    this.listen(TOPICS.vitals, toVitals, (vitals, now) => {
      this.lastVitals.set(vitals);
      this.lastVitalsAt.set(now);
      this.samples.update((samples) => [
        ...samples.filter((sample) => now - sample.time <= CHART_WINDOW_MS + 2000),
        { time: now, bpm: vitals.bpm },
      ]);
      this.log.vitals(vitals, now);
    });

    this.listen(TOPICS.motion, toMotion, (motion, now) => {
      this.motion.set(motion);
      this.motionAt.set(now);
    });
  }

  /** Stops the alarm: Node-RED turns the jacket green and the watch goes back to normal. */
  async acknowledgeFall(): Promise<void> {
    const fall = this.activeFall();
    if (!fall) return;
    if (this.deviceState() === 'no-broker') throw new Error('Broker unreachable');
    await this.publish(TOPICS.ack, { event_id: fall.id, by: 'app' });
  }

  /** Resolves once the broker has the command. That does not prove the watch acted on it. */
  async send(command: Command): Promise<void> {
    // MQTT.js would queue the command and fire it whenever the link returns: refuse instead.
    if (this.deviceState() !== 'online') throw new Error('The watch is not online');
    await this.publish(TOPICS.commands, command);
  }

  private async publish(topic: string, data: object): Promise<void> {
    await firstValueFrom(this.mqtt.publish(topic, JSON.stringify(data), { qos: 1 }), {
      defaultValue: undefined,
    });
  }

  /** Soon, not now: the server receives the same message and needs a moment to save it. */
  private refreshHistory(): void {
    setTimeout(() => this.historyApi.refresh(), 1000);
  }

  private logFall(now: number): void {
    const fall = this.falls.active;
    this.activeFall.set(fall);
    const detail = fall ? `Event ${fall.id}` : '';
    this.log.set('fall-suspect', !!fall && !fall.confirmed, detail, now);
    this.log.set('fall', !!fall?.confirmed, detail, now);
  }

  clearEndedAlerts(): void {
    this.log.clearEnded();
    this.saveAlerts();
  }

  private listen<T>(
    topic: string,
    parse: (json: Record<string, unknown>) => T | null,
    handle: (value: T, now: number, retained: boolean) => void,
  ): void {
    this.mqtt.observe(topic, { qos: 1 }).subscribe((message) => {
      const json = parseJson(message.payload);
      const value = json && parse(json);
      if (value === null) {
        console.warn(
          `Ignored malformed message on ${topic}:`,
          new TextDecoder().decode(message.payload),
        );
        return;
      }
      const now = Date.now();
      this.now.set(now);
      handle(value, now, message.retain);
      this.saveAlerts();
    });
  }

  private saveAlerts(): void {
    if (this.log.alerts === this.alerts()) return;
    this.alerts.set(this.log.alerts);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.log.alerts));
  }
}

function loadAlerts(): Alert[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}
