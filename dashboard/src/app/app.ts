import { Component, computed, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Alarm } from './core/alarm';
import { DEVICE_ID, LIMITS, THINGSBOARD_URL } from './core/config';
import { DeviceState, WatchStore } from './core/watch-store';

const STATES: Record<DeviceState, { label: string; dot: string }> = {
  online: { label: 'Online', dot: 'bg-oxygen' },
  offline: { label: 'Offline', dot: 'bg-heart' },
  silent: { label: 'Watch not responding', dot: 'bg-warning' },
  unknown: { label: 'Waiting for watch', dot: 'bg-muted' },
  'no-broker': { label: 'Broker unreachable', dot: 'bg-warning' },
};

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <header class="sticky top-0 z-10 border-b border-line bg-night/95 backdrop-blur">
      <div class="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3">
        <p class="mr-auto font-mono text-sm font-semibold">{{ deviceId }}</p>

        <p class="flex items-center gap-2 text-sm" role="status">
          <span class="size-2.5 rounded-full" [class]="state().dot"></span>{{ state().label }}
        </p>

        <p class="flex items-center gap-2 text-sm">
          <span
            class="size-2.5 rounded-full"
            [class]="store.jacketOnline() ? 'bg-oxygen' : 'bg-heart'"
          ></span>
          Jacket {{ store.jacketOnline() ? 'online' : 'offline' }}
        </p>

        <!-- Dimmed when the watch is not online: these are then the last known values. -->
        <div
          class="flex items-center gap-5 text-sm"
          [class.opacity-40]="store.deviceState() !== 'online'"
        >
          <p class="flex items-center gap-2" [class.text-warning]="batteryLow()">
            <svg viewBox="0 0 26 14" class="h-3.5" fill="none" aria-hidden="true">
              <rect
                x="1"
                y="1"
                width="21"
                height="12"
                rx="3"
                stroke="currentColor"
                stroke-width="1.5"
              />
              <path d="M24.5 5v4" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
              <rect
                x="3.5"
                y="3.5"
                height="7"
                rx="1"
                fill="currentColor"
                [attr.width]="(16 * battery()) / 100"
              />
            </svg>
            <span class="sr-only">Battery</span>
            <span class="font-mono tabular-nums">{{
              store.system()?.batteryPct == null ? '--' : battery() + '%'
            }}</span>
          </p>
          <p class="flex items-center gap-2">
            <svg viewBox="0 0 18 14" class="h-3.5" fill="currentColor" aria-hidden="true">
              @for (bar of [1, 2, 3, 4]; track bar) {
                <rect
                  [attr.x]="(bar - 1) * 4.7"
                  [attr.y]="14 - bar * 3.5"
                  width="3.2"
                  [attr.height]="bar * 3.5"
                  rx="1"
                  [attr.opacity]="bar <= wifiBars() ? 1 : 0.25"
                />
              }
            </svg>
            <span class="sr-only">Wi-Fi signal</span>
            <span class="font-mono tabular-nums">{{ store.system()?.wifiRssi ?? '--' }} dBm</span>
          </p>
        </div>

        <button
          class="btn px-3! py-1.5!"
          [attr.aria-pressed]="alarm.enabled()"
          (click)="alarm.toggle()"
        >
          Fall sound: {{ alarm.enabled() ? 'on' : 'off' }}
        </button>
      </div>

      @if (alarm.enabled() && alarm.needsClick()) {
        <p class="mx-auto max-w-5xl px-4 pb-3 text-sm text-warning">
          Click anywhere on the page once, otherwise the browser blocks the fall sound.
        </p>
      }

      <nav
        class="mx-auto flex max-w-5xl gap-5 overflow-x-auto px-4 text-sm font-medium text-muted"
        aria-label="Views"
      >
        @for (link of links; track link.path) {
          <a
            [routerLink]="link.path"
            routerLinkActive="border-accent! text-ink"
            ariaCurrentWhenActive="page"
            [routerLinkActiveOptions]="{ exact: true }"
            class="flex items-center gap-2 border-b-2 border-transparent py-2.5 hover:text-ink"
          >
            {{ link.label }}
            @if (link.path === '/alerts' && store.activeAlerts().length; as count) {
              <span class="rounded-full bg-heart px-1.5 font-mono text-xs font-semibold text-night">
                {{ count }}<span class="sr-only"> active</span>
              </span>
            }
          </a>
        }
        @if (thingsboardUrl) {
          <a
            [href]="thingsboardUrl"
            target="_blank"
            rel="noopener"
            class="ml-auto py-2.5 whitespace-nowrap hover:text-ink"
            >ThingsBoard<span aria-hidden="true"> ↗</span
            ><span class="sr-only"> (opens in a new tab)</span></a
          >
        }
      </nav>
    </header>

    <main class="mx-auto max-w-5xl px-4 py-6"><router-outlet /></main>
  `,
})
export class App {
  protected readonly store = inject(WatchStore);
  protected readonly alarm = inject(Alarm);
  protected readonly thingsboardUrl = THINGSBOARD_URL;
  protected readonly deviceId = DEVICE_ID;
  protected readonly links = [
    { path: '/', label: 'Live' },
    { path: '/history', label: 'History' },
    { path: '/alerts', label: 'Alerts' },
    { path: '/control', label: 'Control' },
  ];

  protected readonly state = computed(() => STATES[this.store.deviceState()]);
  protected readonly battery = computed(() =>
    Math.min(100, Math.max(0, this.store.system()?.batteryPct ?? 0)),
  );
  protected readonly batteryLow = computed(
    () => this.store.system()?.batteryPct != null && this.battery() < LIMITS.batteryLow,
  );
  protected readonly wifiBars = computed(() => {
    const rssi = this.store.system()?.wifiRssi ?? -100;
    return [-85, -75, -67, -55].filter((threshold) => rssi >= threshold).length;
  });
}
