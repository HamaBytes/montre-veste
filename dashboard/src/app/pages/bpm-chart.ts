import {
  afterRenderEffect,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  viewChild,
} from '@angular/core';
import {
  Chart,
  Filler,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
} from 'chart.js';
import { CHART_WINDOW_MS } from '../core/config';
import { WatchStore } from '../core/watch-store';

// Only the pieces a line chart needs, to keep the bundle small.
Chart.register(LineController, LineElement, PointElement, LinearScale, Filler, Tooltip);

const HEART = '#FF4D6D';
const GRID = '#232D42';
const MUTED = '#94A3B8';
const SECONDS = CHART_WINDOW_MS / 1000;

@Component({
  selector: 'app-bpm-chart',
  template: `
    <div class="relative h-64">
      <canvas #canvas role="img" aria-label="Heart rate over the last 60 seconds"></canvas>
    </div>
  `,
})
export class BpmChart {
  private readonly store = inject(WatchStore);
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private chart?: Chart<'line', { x: number; y: number | null }[]>;

  constructor() {
    // Runs again on every new sample and every second, so the line slides even when data stops.
    afterRenderEffect(() => {
      const now = this.store.now();
      const points = this.store
        .samples()
        .map(({ time, bpm }) => ({ x: (time - now) / 1000, y: bpm }));
      this.chart ??= this.create();
      this.chart.data.datasets[0].data = points;
      this.chart.update('none');
    });
    inject(DestroyRef).onDestroy(() => this.chart?.destroy());
  }

  private create() {
    const font = { family: 'JetBrains Mono', size: 11 };
    return new Chart(this.canvas().nativeElement, {
      type: 'line',
      data: {
        datasets: [
          {
            data: [] as { x: number; y: number | null }[],
            borderColor: HEART,
            backgroundColor: `${HEART}1A`,
            fill: 'start',
            borderWidth: 2,
            tension: 0.3,
            pointRadius: 0,
            pointHoverRadius: 5,
            pointHoverBackgroundColor: HEART,
          },
        ],
      },
      options: {
        maintainAspectRatio: false,
        interaction: { mode: 'nearest', axis: 'x', intersect: false },
        scales: {
          x: {
            type: 'linear',
            min: -SECONDS,
            max: 0,
            grid: { display: false },
            border: { color: GRID },
            ticks: {
              stepSize: 15,
              color: MUTED,
              font,
              callback: (x) => (x === 0 ? 'now' : `${x}s`),
            },
          },
          y: {
            // Widens by itself when the heart rate leaves this range.
            suggestedMin: 50,
            suggestedMax: 110,
            grid: { color: GRID },
            border: { display: false },
            ticks: { maxTicksLimit: 6, precision: 0, color: MUTED, font },
          },
        },
        plugins: {
          tooltip: {
            displayColors: false,
            backgroundColor: '#0B0F19',
            borderColor: GRID,
            borderWidth: 1,
            callbacks: {
              title: ([item]) => `${Math.round(-(item.parsed.x ?? 0))} s ago`,
              label: (item) => `${item.parsed.y} BPM`,
            },
          },
        },
      },
    });
  }
}
