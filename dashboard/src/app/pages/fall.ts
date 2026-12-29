import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, input, resource } from '@angular/core';
import { RouterLink } from '@angular/router';
import { duration, FallDetail, fallEnding } from '../core/history';
import { HistoryApi } from '../core/history-api';
import { Trend, TrendChart } from './trend-chart';

/** Values of the watch firmware: impact that starts the analysis, and the model's limit. */
const TRIGGER_G = 2.5;
const MODEL_LIMIT = 0.5;

interface Step {
  time: number;
  title: string;
  detail: string;
  dot: string;
}

/** Why the watch called this a fall, and what happened next. */
@Component({
  imports: [DatePipe, RouterLink, TrendChart],
  template: `
    <a routerLink="/history" class="text-sm text-muted hover:text-ink">← History</a>

    @if (fall.hasValue()) {
      @let data = fall.value();
      <h1 class="mt-3 text-xl font-semibold">{{ data.t | date: 'EEEE d MMMM, HH:mm:ss' }}</h1>
      <p class="mt-1 mb-5 text-muted">{{ fallEnding(data.end) }}</p>

      <div class="grid grid-cols-2 gap-4 md:grid-cols-4">
        @for (tile of tiles(); track tile.label) {
          <section class="card">
            <h2 class="text-sm text-muted">{{ tile.label }}</h2>
            <p class="metric mt-2 text-2xl">{{ tile.value }}</p>
            <p class="mt-1 text-xs text-muted">{{ tile.note }}</p>
          </section>
        }
      </div>

      @if (data.window) {
        <div class="mt-4 grid gap-4 md:grid-cols-2">
          <section class="card">
            <h2 class="mb-4 text-sm text-muted">
              Total acceleration (g). At rest it is 1 g. Dashed: {{ triggerG }} g, where the watch
              starts its analysis.
            </h2>
            <app-trend-chart [trend]="acceleration()!" label="Acceleration around the impact" />
          </section>
          <section class="card">
            <h2 class="mb-4 text-sm text-muted">
              Rotation speed of the wrist (degrees per second).
            </h2>
            <app-trend-chart [trend]="rotation()!" label="Wrist rotation around the impact" />
          </section>
        </div>
      } @else {
        <p class="card mt-4 text-sm text-muted">
          No measurements for this fall: the watch was offline when it happened.
        </p>
      }

      <section class="card mt-4">
        <h2 class="mb-4 text-sm text-muted">What happened</h2>
        <ol class="space-y-4">
          @for (step of steps(); track step.title) {
            <li class="flex gap-4 text-sm">
              <span class="mt-1.5 size-2.5 shrink-0 rounded-full" [class]="step.dot"></span>
              <div class="min-w-0">
                <p class="font-medium">{{ step.title }}</p>
                <p class="mt-0.5 text-muted">{{ step.detail }}</p>
              </div>
              <time class="ml-auto shrink-0 font-mono text-muted tabular-nums">{{
                step.time | date: 'HH:mm:ss'
              }}</time>
            </li>
          }
        </ol>
      </section>
    } @else {
      <p class="card mt-4 py-12 text-center text-sm text-muted">
        {{ fall.error() ? 'This fall could not be loaded. Is the server running?' : 'Loading' }}
      </p>
    }
  `,
})
export class FallPage {
  private readonly api = inject(HistoryApi);
  /** From the address: /falls/:id */
  readonly id = input.required<string>();
  protected readonly fallEnding = fallEnding;
  protected readonly triggerG = TRIGGER_G;

  protected readonly fall = resource({
    params: () => this.id(),
    loader: ({ params }) => this.api.fall(params),
  });

  constructor() {
    // Keeps a fall that is still going on up to date
    effect(() => {
      if (this.api.falls().some(({ id }) => id === this.id())) this.fall.reload();
    });
  }

  protected readonly tiles = computed(() => {
    const { impact_g, score, model, turn_deg, immobile_s } = this.fall.value()!;
    return [
      {
        label: 'Impact',
        value: impact_g === null ? '--' : `${impact_g.toFixed(1)} g`,
        note: 'Highest acceleration',
      },
      {
        label: 'Fall probability',
        value: score === null ? '--' : `${Math.round(score * 100)}%`,
        note:
          model === 'tinyml-cnn'
            ? `TinyML model, fall from ${MODEL_LIMIT * 100}%`
            : 'Score of the hand-written rules',
      },
      {
        label: 'Wrist turned',
        value: turn_deg === null ? '--' : `${turn_deg}°`,
        note: 'Between before and after',
      },
      { label: 'Stayed still', value: duration(immobile_s * 1000), note: 'Longest time' },
    ];
  });

  protected readonly acceleration = computed(() => {
    const { window } = this.fall.value()!;
    return window && this.chart(window, ['ax', 'ay', 'az'], '#F59E0B', 'g', 1, 3, TRIGGER_G);
  });
  protected readonly rotation = computed(() => {
    const { window } = this.fall.value()!;
    return window && this.chart(window, ['gx', 'gy', 'gz'], '#00E5FF', '°/s', 0, 200);
  });

  protected readonly steps = computed<Step[]>(() => {
    const fall = this.fall.value()!;
    const steps: Step[] = [
      {
        time: fall.t,
        title: 'Fall detected',
        detail: 'The jacket turns yellow and asks the person to get up.',
        dot: 'bg-warning',
      },
    ];
    if (fall.decided_at && fall.end === 'got_up') {
      steps.push({
        time: fall.decided_at,
        title: 'The person is OK',
        detail: 'The watch counted regular steps, so no alarm was raised.',
        dot: 'bg-oxygen',
      });
    } else if (fall.decided_at) {
      steps.push({
        time: fall.decided_at,
        title: 'Alarm raised',
        detail:
          fall.end === 'immobile'
            ? 'The person did not move. The jacket turns red and calls for help.'
            : 'The person moved but did not walk. The jacket turns red and calls for help.',
        dot: 'bg-heart',
      });
    }
    if (fall.stopped_at) {
      steps.push({
        time: fall.stopped_at,
        title: `Alarm stopped from the ${fall.stopped_by === 'app' ? 'dashboard' : (fall.stopped_by ?? 'network')}`,
        detail: `${duration(fall.stopped_at - fall.t)} after the fall.`,
        dot: 'bg-oxygen',
      });
    }
    return steps;
  });

  /** Length of the vector, so the way the sensor is mounted does not matter */
  private chart(
    window: NonNullable<FallDetail['window']>,
    axes: ['ax', 'ay', 'az'] | ['gx', 'gy', 'gz'],
    color: string,
    unit: string,
    decimals: number,
    yMax: number,
    target?: number,
  ): Trend {
    const [x, y, z] = axes.map((axis) => window[axis]);
    const middle = x.length / 2;
    return {
      type: 'line',
      color,
      points: x.map((_, i) => ({ x: (i - middle) / window.hz, y: Math.hypot(x[i], y[i], z[i]) })),
      xTicks: [
        { value: -1, label: '-1 s' },
        { value: -0.5, label: '-0.5 s' },
        { value: 0, label: 'shock' },
        { value: 0.5, label: '0.5 s' },
        { value: 1, label: '1 s' },
      ],
      range: [-1, 1],
      yMin: 0,
      yMax,
      target,
      describe: (point) => [`${point.x.toFixed(2)} s`, `${point.y?.toFixed(decimals)} ${unit}`],
    };
  }
}
