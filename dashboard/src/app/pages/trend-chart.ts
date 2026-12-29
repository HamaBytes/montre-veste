import {
  afterRenderEffect,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  input,
  viewChild,
} from '@angular/core';
import {
  BarController,
  BarElement,
  Chart,
  ChartConfiguration,
  Filler,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
} from 'chart.js';

Chart.register(
  LineController,
  LineElement,
  PointElement,
  BarController,
  BarElement,
  LinearScale,
  Filler,
  Tooltip,
);

export interface TrendPoint {
  x: number;
  y: number | null;
  /** When given, a pale band shows the range around the line */
  low?: number | null;
  high?: number | null;
}

export interface Trend {
  type: 'line' | 'bar';
  color: string;
  points: TrendPoint[];
  xTicks: { value: number; label: string }[];
  /** Left and right edges of the x axis */
  range: [number, number];
  yMin: number;
  yMax: number;
  /** Dashed horizontal line, for a goal or a limit */
  target?: number;
  /** Text of the tooltip: title, then value */
  describe: (point: TrendPoint) => [string, string];
}

const GRID = '#232D42';
const MUTED = '#94A3B8';
const FONT = { family: 'JetBrains Mono', size: 11 };

/** One measurement over time: a line with its range, or one bar per day. */
@Component({
  selector: 'app-trend-chart',
  template: `
    <div class="relative h-52">
      <canvas #canvas role="img" [attr.aria-label]="label()"></canvas>
    </div>
  `,
})
export class TrendChart {
  readonly trend = input.required<Trend>();
  readonly label = input.required<string>();
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private chart?: Chart;

  constructor() {
    afterRenderEffect(() => {
      const config = toConfig(this.trend());
      if (this.chart) {
        this.chart.data = config.data;
        this.chart.options = config.options!;
        this.chart.update('none');
      } else {
        this.chart = new Chart(this.canvas().nativeElement, config);
      }
    });
    inject(DestroyRef).onDestroy(() => this.chart?.destroy());
  }
}

function toConfig(trend: Trend): ChartConfiguration {
  const { type, color, points, range, target } = trend;
  const edge = (key: 'low' | 'high') => points.map((p) => ({ x: p.x, y: p[key] ?? null }));
  const band = points.some((p) => p.low !== undefined);
  // A reading alone between two gaps has no line to draw: show it as a dot.
  const isolated = points.map(
    (p, i) => p.y !== null && points[i - 1]?.y == null && points[i + 1]?.y == null,
  );

  const datasets: ChartConfiguration['data']['datasets'] = [
    type === 'bar'
      ? {
          type,
          data: points as { x: number; y: number }[],
          backgroundColor: color,
          borderRadius: 4,
          maxBarThickness: 36,
        }
      : {
          type,
          data: points as { x: number; y: number }[],
          borderColor: color,
          backgroundColor: color,
          borderWidth: 2,
          tension: 0.25,
          pointRadius: isolated.map((alone) => (alone ? 3 : 0)),
          pointHoverRadius: 5,
        },
  ];
  if (band) {
    const line = { type: 'line' as const, borderWidth: 0, pointRadius: 0, pointHoverRadius: 0 };
    datasets.push(
      { ...line, data: edge('low') as { x: number; y: number }[], tension: 0.25 },
      {
        ...line,
        data: edge('high') as { x: number; y: number }[],
        tension: 0.25,
        backgroundColor: `${color}2E`,
        fill: '-1',
      },
    );
  }
  if (target !== undefined) {
    datasets.push({
      type: 'line',
      data: range.map((x) => ({ x, y: target })),
      borderColor: MUTED,
      borderWidth: 1,
      borderDash: [5, 5],
      pointRadius: 0,
      pointHoverRadius: 0,
    });
  }

  return {
    type,
    data: { datasets },
    options: {
      maintainAspectRatio: false,
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      scales: {
        x: {
          type: 'linear',
          min: range[0],
          max: range[1],
          offset: false,
          grid: { display: false },
          border: { color: GRID },
          afterBuildTicks: (axis) => {
            axis.ticks = trend.xTicks.map(({ value }) => ({ value }));
          },
          ticks: {
            color: MUTED,
            font: FONT,
            maxRotation: 0,
            autoSkip: false,
            callback: (value) => trend.xTicks.find((tick) => tick.value === value)?.label,
          },
        },
        y: {
          suggestedMin: trend.yMin,
          suggestedMax: trend.yMax,
          grid: { color: GRID },
          border: { display: false },
          ticks: { maxTicksLimit: 5, precision: 0, color: MUTED, font: FONT },
        },
      },
      plugins: {
        tooltip: {
          displayColors: false,
          filter: ({ datasetIndex }) => datasetIndex === 0,
          callbacks: {
            title: ([item]) => (item ? trend.describe(item.raw as TrendPoint)[0] : ''),
            label: (item) => trend.describe(item.raw as TrendPoint)[1],
          },
        },
      },
    },
  };
}
