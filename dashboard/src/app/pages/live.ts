import { DecimalPipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ALERT_LABELS } from '../core/alert-log';
import { LIMITS } from '../core/config';
import { todayRange } from '../core/history';
import { activeKcal, distanceKm, heartZone, ProfileStore } from '../core/profile';
import { WatchStore } from '../core/watch-store';
import { BpmChart } from './bpm-chart';

@Component({
  imports: [DecimalPipe, RouterLink, BpmChart],
  template: `
    <h1 class="sr-only">Live dashboard</h1>

    @if (store.activeFall()) {
      <div class="mb-4 flex flex-wrap items-center gap-3">
        <button class="btn btn-primary" (click)="stopAlarm()">Stop the fall alarm</button>
        <p class="text-sm text-muted" role="status">
          {{ stopError() || 'Turns the jacket back to green. Check on the wearer first.' }}
        </p>
      </div>
    }

    @if (store.activeAlerts().length) {
      <a
        routerLink="/alerts"
        role="alert"
        class="mb-4 flex flex-wrap gap-x-5 gap-y-1 rounded-xl border border-heart bg-heart/10 px-5 py-3 text-sm font-medium"
      >
        @for (alert of store.activeAlerts(); track alert.id) {
          <span>{{ labels[alert.type] }}</span>
        }
      </a>
    }

    <div class="grid gap-4 md:grid-cols-3">
      <section class="card">
        <h2 class="flex items-center gap-2 text-sm text-muted">
          <svg
            viewBox="0 0 24 24"
            class="size-5 fill-heart"
            [class.heartbeat]="vitals()?.bpm"
            [style.--beat]="beat()"
            aria-hidden="true"
          >
            <path
              d="M12 21S3 14.6 3 8.6A4.9 4.9 0 0 1 12 6a4.9 4.9 0 0 1 9 2.6C21 14.6 12 21 12 21Z"
            />
          </svg>
          Heart rate
        </h2>
        <p class="mt-3">
          <span class="metric text-5xl">{{ vitals()?.bpm ?? '--' }}</span>
          <span class="ml-2 text-sm text-muted">BPM</span>
        </p>
        <p class="mt-2 text-sm text-muted">{{ sensorNote() }}</p>
        @if (today()?.bpm; as range) {
          <p class="mt-3 border-t border-line pt-3 text-sm text-muted">
            Today: low <b class="metric text-ink">{{ range.min }}</b>, average
            <b class="metric text-ink">{{ range.avg }}</b>, high
            <b class="metric text-ink">{{ range.max }}</b>
          </p>
        }
      </section>

      <section class="card">
        <h2 class="flex items-center gap-2 text-sm text-muted">
          <svg viewBox="0 0 24 24" class="size-5 fill-oxygen" aria-hidden="true">
            <path d="M12 2.5S5 10.4 5 15a7 7 0 0 0 14 0c0-4.6-7-12.5-7-12.5Z" />
          </svg>
          Blood oxygen
        </h2>
        <p class="mt-3">
          <span class="metric text-5xl">{{ vitals()?.spo2 ?? '--' }}</span>
          <span class="ml-2 text-sm text-muted">% SpO2</span>
        </p>
        <div class="mt-4 h-1.5 overflow-hidden rounded-full bg-line" aria-hidden="true">
          <div
            class="h-full rounded-full"
            [class]="lowOxygen() ? 'bg-warning' : 'bg-oxygen'"
            [style.width.%]="vitals()?.spo2 ?? 0"
          ></div>
        </div>
        @if (today()?.spo2Min; as lowest) {
          <p class="mt-3 border-t border-line pt-3 text-sm text-muted">
            Today: lowest <b class="metric text-ink">{{ lowest }}%</b>
          </p>
        }
      </section>

      <section class="card">
        <h2 class="text-sm text-muted">Steps today</h2>
        <div class="mt-2 flex items-center gap-5">
          <div class="relative size-28 shrink-0">
            <svg viewBox="0 0 100 100" class="-rotate-90" fill="none" aria-hidden="true">
              <circle cx="50" cy="50" r="43" stroke-width="9" class="stroke-line" />
              <circle
                cx="50"
                cy="50"
                r="43"
                stroke-width="9"
                stroke-linecap="round"
                pathLength="100"
                class="stroke-accent"
                [attr.stroke-dasharray]="goalShare() + ' 100'"
                [class.hidden]="!goalShare()"
              />
            </svg>
            <p class="metric absolute inset-0 grid place-items-center text-xl">
              {{ (store.stepsToday() | number) ?? '--' }}
            </p>
          </div>
          <dl class="space-y-1.5 text-sm">
            <div>
              <dt class="text-xs text-muted">Goal</dt>
              <dd class="metric">{{ profile().stepsGoal | number }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted">Distance</dt>
              <dd class="metric">≈ {{ distance() | number: '1.1-1' }} km</dd>
            </div>
            <div>
              <dt class="text-xs text-muted">Energy</dt>
              <dd class="metric">≈ {{ kcal() | number: '1.0-0' }} kcal</dd>
            </div>
          </dl>
        </div>
      </section>
    </div>

    <section class="card mt-4">
      <h2 class="mb-4 text-sm text-muted">Heart rate, last 60 seconds (BPM)</h2>
      <app-bpm-chart />
    </section>

    <section class="card mt-4">
      <h2 class="mb-3 text-sm text-muted">Parts</h2>
      <ul class="grid grid-cols-2 gap-x-6 gap-y-2.5 text-sm sm:grid-cols-4">
        @for (part of parts(); track part.name) {
          <li class="flex items-start gap-2">
            <span
              class="mt-1.5 size-2 shrink-0 rounded-full"
              [class]="part.ok === null ? 'bg-muted' : part.ok ? 'bg-oxygen' : 'bg-heart'"
            ></span>
            <span
              >{{ part.name }}
              <span class="block text-xs text-muted">{{
                part.ok === null ? 'Not reported' : part.ok ? 'Working' : 'Not answering'
              }}</span></span
            >
          </li>
        }
      </ul>
    </section>
  `,
})
export class Live {
  protected readonly store = inject(WatchStore);
  protected readonly labels = ALERT_LABELS;
  protected readonly vitals = this.store.vitals;
  protected readonly profile = inject(ProfileStore).profile;

  protected readonly today = computed(() => {
    const history = this.store.history();
    return history && todayRange(history, this.store.now());
  });
  private readonly steps = computed(() => this.store.stepsToday() ?? 0);
  protected readonly goalShare = computed(() =>
    Math.min(100, (100 * this.steps()) / this.profile().stepsGoal),
  );
  protected readonly distance = computed(() => distanceKm(this.steps(), this.profile()));
  protected readonly kcal = computed(() => activeKcal(this.steps(), this.profile()));

  protected readonly parts = computed(() => {
    // Without a live watch or jacket, the last report says nothing about now.
    const watch = this.store.deviceState() === 'online' ? this.store.system()?.parts : null;
    const jacket = this.store.jacketOnline() ? this.store.jacketVoice() : null;
    return [
      { name: 'Motion sensor', ok: watch?.imu ?? null },
      { name: 'Pulse sensor', ok: watch?.pulse ?? null },
      { name: 'Watch screen', ok: watch?.screen ?? null },
      { name: 'Jacket voice', ok: jacket },
    ];
  });

  protected readonly stopError = signal('');
  protected async stopAlarm(): Promise<void> {
    try {
      await this.store.acknowledgeFall();
      this.stopError.set('');
    } catch {
      this.stopError.set('Not sent: the broker is unreachable.');
    }
  }

  protected readonly beat = computed(() => `${60 / (this.vitals()?.bpm ?? 60)}s`);
  protected readonly lowOxygen = computed(() => (this.vitals()?.spo2 ?? 100) < LIMITS.spo2Low);
  protected readonly sensorNote = computed(() => {
    const vitals = this.vitals();
    if (!vitals) return 'No live data';
    if (!vitals.fingerDetected) return 'No skin contact';
    return vitals.bpm === null ? 'Measuring' : heartZone(vitals.bpm, this.profile());
  });
}
