import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { Alert, ALERT_LABELS, AlertType } from '../core/alert-log';
import { LIMITS } from '../core/config';
import { WatchStore } from '../core/watch-store';

@Component({
  imports: [DatePipe],
  template: `
    <div class="mb-4 flex flex-wrap items-center gap-3">
      <h1 class="mr-auto text-xl font-semibold">Alerts</h1>
      <select
        #type
        (change)="filter.set(type.value)"
        aria-label="Filter by type"
        class="rounded-lg border border-line bg-card px-3 py-2.5 text-sm"
      >
        <option value="">All types</option>
        @for (option of types; track option) {
          <option [value]="option">{{ labels[option] }}</option>
        }
      </select>
      @if (confirming()) {
        <button class="btn border-heart!" (click)="clear()">Delete ended alerts</button>
        <button class="btn" (click)="confirming.set(false)">Keep them</button>
      } @else {
        <button class="btn" [disabled]="!hasEnded()" (click)="confirming.set(true)">
          Clear history
        </button>
      }
    </div>

    <div class="card overflow-x-auto p-0!">
      <table class="w-full min-w-lg text-left text-sm">
        <thead class="border-b border-line text-muted">
          <tr>
            @for (heading of ['Started', 'Alert', 'Details', 'Status']; track heading) {
              <th scope="col" class="px-5 py-3 font-medium">{{ heading }}</th>
            }
          </tr>
        </thead>
        <tbody>
          @for (alert of visible(); track alert.id) {
            <tr class="border-b border-line last:border-0">
              <td class="px-5 py-3 font-mono text-muted tabular-nums">
                {{ alert.startedAt | date: 'dd MMM HH:mm:ss' }}
              </td>
              <td class="px-5 py-3 font-medium">{{ labels[alert.type] }}</td>
              <td class="px-5 py-3 font-mono tabular-nums">{{ alert.detail }}</td>
              <td class="px-5 py-3">
                @if (alert.endedAt === null) {
                  <span class="flex items-center gap-2"
                    ><span class="size-2 rounded-full bg-heart"></span>Active</span
                  >
                } @else {
                  <span class="text-muted">Ended after {{ duration(alert) }}</span>
                }
              </td>
            </tr>
          } @empty {
            <tr>
              <td colspan="4" class="px-5 py-12 text-center text-muted">
                {{ filter() ? 'No alerts of this type.' : 'No alerts yet.' }}
              </td>
            </tr>
          }
        </tbody>
      </table>
    </div>

    <p class="mt-4 text-sm text-muted">
      Limits: heart rate {{ limits.bpmLow }} to {{ limits.bpmHigh }} BPM, SpO2 at least
      {{ limits.spo2Low }}%, battery at least {{ limits.batteryLow }}%. Demo values, not medical
      advice. Alerts are recorded only while this dashboard is open, and stay in this browser. The
      History page keeps every fall, even when this page is closed.
    </p>
  `,
})
export class Alerts {
  private readonly store = inject(WatchStore);
  protected readonly labels = ALERT_LABELS;
  protected readonly limits = LIMITS;
  protected readonly types = Object.keys(ALERT_LABELS) as AlertType[];

  protected readonly filter = signal('');
  protected readonly confirming = signal(false);
  protected readonly visible = computed(() =>
    this.store.alerts().filter((alert) => !this.filter() || alert.type === this.filter()),
  );
  protected readonly hasEnded = computed(() =>
    this.store.alerts().some((alert) => alert.endedAt !== null),
  );

  protected clear(): void {
    this.store.clearEndedAlerts();
    this.confirming.set(false);
  }

  protected duration({ startedAt, endedAt }: Alert): string {
    const seconds = Math.round(((endedAt ?? startedAt) - startedAt) / 1000);
    return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  }
}
