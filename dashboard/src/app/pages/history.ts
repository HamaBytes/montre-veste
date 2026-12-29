import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LIMITS } from '../core/config';
import { Bucket, duration, fallEnding, lastDays, lastHours } from '../core/history';
import { HistoryApi } from '../core/history-api';
import { ProfileStore } from '../core/profile';
import { WatchStore } from '../core/watch-store';
import { Trend, TrendChart, TrendPoint } from './trend-chart';

const HOUR = 3_600_000;
const time = (value: number) =>
  new Date(value).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const weekday = (value: number) =>
  new Date(value).toLocaleDateString('en-GB', { weekday: 'short' });

@Component({
  imports: [DatePipe, DecimalPipe, RouterLink, TrendChart],
  template: `
    <h1 class="mb-4 text-xl font-semibold">History</h1>

    @if (store.history()) {
      @if (api.failed()) {
        <p class="mb-4 text-sm text-warning" role="status">
          The server or its database is not reachable: these are the last values received.
        </p>
      }
      <div class="grid gap-4 md:grid-cols-2">
        <section class="card">
          <h2 class="mb-4 text-sm text-muted">
            Heart rate, last 24 hours (BPM). Band: lowest to highest minute.
          </h2>
          <app-trend-chart [trend]="bpm()" label="Heart rate over the last 24 hours" />
        </section>
        <section class="card">
          <h2 class="mb-4 text-sm text-muted">
            Blood oxygen, last 24 hours (%). Dashed: alert limit.
          </h2>
          <app-trend-chart [trend]="spo2()" label="Blood oxygen over the last 24 hours" />
        </section>
        <section class="card md:col-span-2">
          <h2 class="mb-4 text-sm text-muted">Steps, last 7 days. Dashed: goal.</h2>
          <app-trend-chart [trend]="steps()" label="Steps per day over the last 7 days" />
          <details class="mt-4 text-sm">
            <summary class="cursor-pointer text-muted">Show as a table</summary>
            <table class="mt-3 w-full max-w-md text-left">
              <thead class="text-muted">
                <tr>
                  <th scope="col" class="py-1.5 font-medium">Day</th>
                  <th scope="col" class="py-1.5 font-medium">Steps</th>
                  <th scope="col" class="py-1.5 font-medium">Walking</th>
                </tr>
              </thead>
              <tbody>
                @for (day of days(); track day.time) {
                  <tr class="border-t border-line font-mono tabular-nums">
                    <td class="py-1.5">{{ day.time | date: 'EEE dd MMM' }}</td>
                    <td>{{ day.steps === null ? 'No data' : (day.steps | number) }}</td>
                    <td>{{ day.steps === null ? '' : day.walkMinutes + ' min' }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </details>
        </section>
      </div>

      <section class="card mt-4 overflow-x-auto">
        <h2 class="mb-3 text-sm text-muted">Falls. Open one to see its measurements.</h2>
        <table class="w-full min-w-lg text-left text-sm">
          <thead class="text-muted">
            <tr>
              @for (heading of ['Date', 'What happened', 'Stayed still', 'Alarm']; track heading) {
                <th scope="col" class="py-2 pr-4 font-medium">{{ heading }}</th>
              }
            </tr>
          </thead>
          <tbody>
            @for (fall of api.falls(); track fall.id) {
              <tr class="border-t border-line">
                <td class="py-2.5 pr-4">
                  <a
                    [routerLink]="['/falls', fall.id]"
                    class="font-mono tabular-nums underline decoration-line underline-offset-4 hover:decoration-accent"
                    >{{ fall.t | date: 'dd MMM HH:mm:ss' }}</a
                  >
                </td>
                <td class="pr-4">{{ fallEnding(fall.end) }}</td>
                <td class="pr-4 font-mono tabular-nums">{{ duration(fall.immobile_s * 1000) }}</td>
                <td class="text-muted">
                  @if (fall.stopped_at) {
                    Stopped after {{ duration(fall.stopped_at - fall.t) }}
                  } @else {
                    {{ fall.end === 'got_up' ? 'None' : 'Not stopped' }}
                  }
                </td>
              </tr>
            } @empty {
              <tr>
                <td colspan="4" class="py-6 text-center text-muted">No falls recorded.</td>
              </tr>
            }
          </tbody>
        </table>
      </section>

      <p class="mt-4 text-sm text-muted">
        Saved in MongoDB on the PC, even when this page is closed. New readings appear once a
        minute.
      </p>
    } @else {
      <div class="card py-12 text-center text-sm text-muted">
        @if (api.failed()) {
          <p class="font-medium text-ink">The history is not reachable</p>
          <p class="mt-2">
            The server or its database is stopped. Live values and the fall alarm do not need it.
          </p>
        } @else {
          Loading
        }
      </div>
    }
  `,
})
export class HistoryPage {
  protected readonly store = inject(WatchStore);
  protected readonly api = inject(HistoryApi);
  protected readonly fallEnding = fallEnding;
  protected readonly duration = duration;
  private readonly profile = inject(ProfileStore).profile;

  /** Changes once a minute, so the charts are not redrawn every second. */
  private readonly minute = computed(() => Math.floor(this.store.now() / 60_000) * 60_000);
  private readonly slots = computed(() => lastHours(this.store.history()!, this.minute(), 24));
  protected readonly days = computed(() => lastDays(this.store.history()!, this.minute(), 7));

  protected readonly bpm = computed(() =>
    this.lastDay('#FF4D6D', 50, 110, ({ bpm }) =>
      bpm ? { y: bpm.avg, low: bpm.min, high: bpm.max } : null,
    ),
  );
  protected readonly spo2 = computed(() => ({
    ...this.lastDay('#10B981', 88, 100, ({ spo2 }) => (spo2 ? { y: spo2.avg } : null)),
    target: LIMITS.spo2Low,
  }));

  protected readonly steps = computed<Trend>(() => {
    const days = this.days();
    const goal = this.profile().stepsGoal;
    return {
      type: 'bar',
      color: '#00E5FF',
      points: days.map(({ steps }, x) => ({ x, y: steps })),
      xTicks: days.map(({ time }, value) => ({ value, label: weekday(time) })),
      range: [-0.6, days.length - 0.4],
      yMin: 0,
      yMax: goal * 1.1,
      target: goal,
      describe: ({ x, y }) => [
        new Date(days[x].time).toLocaleDateString('en-GB', {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
        }),
        `${y?.toLocaleString('en-GB')} steps`,
      ],
    };
  });

  private lastDay(
    color: string,
    yMin: number,
    yMax: number,
    read: (bucket: Bucket) => Omit<TrendPoint, 'x'> | null,
  ): Trend {
    const slots = this.slots();
    const range: [number, number] = [slots[0].time, slots[slots.length - 1].time];
    const midnight = new Date(range[0]).setHours(0, 0, 0, 0);
    const xTicks = Array.from({ length: 9 }, (_, i) => midnight + i * 6 * HOUR)
      .filter((value) => value >= range[0] && value <= range[1])
      .map((value) => ({ value, label: time(value) }));
    return {
      type: 'line',
      color,
      points: slots.map((slot) => ({
        x: slot.time,
        ...((slot.bucket && read(slot.bucket)) ?? { y: null }),
      })),
      xTicks,
      range,
      yMin,
      yMax,
      describe: ({ x, y, low, high }) => [
        `${time(x)} to ${time(x + this.store.history()!.step_s * 1000)}`,
        low == null ? `Average ${y}` : `Average ${y}, from ${low} to ${high}`,
      ],
    };
  }
}
