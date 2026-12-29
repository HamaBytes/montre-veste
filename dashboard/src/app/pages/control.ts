import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { BROKER_URL, TOPICS } from '../core/config';
import { Command } from '../core/messages';
import { isValidProfile, Profile, PROFILE_LIMITS, ProfileStore } from '../core/profile';
import { WatchStore } from '../core/watch-store';

interface SentCommand {
  time: number;
  json: string;
  error: string | null;
}

@Component({
  imports: [DatePipe],
  template: `
    <h1 class="mb-4 text-xl font-semibold">Control</h1>

    <div class="grid gap-4 md:grid-cols-2">
      <section class="card">
        <h2 class="mb-4 text-sm text-muted">Send to the watch</h2>
        @if (!online()) {
          <p class="mb-4 text-sm text-warning">
            The watch is not online, so commands are disabled.
          </p>
        }
        <div class="flex flex-wrap gap-3">
          <button class="btn btn-primary" [disabled]="!online()" (click)="send({ cmd: 'ping' })">
            Ping watch
          </button>
          <button class="btn" [disabled]="!online()" (click)="send({ cmd: 'wake' })">
            Wake screen
          </button>
          <button class="btn" [disabled]="!online()" (click)="setTime()">Set time</button>
        </div>

        <form class="mt-6" (submit)="$event.preventDefault(); sendAlert(message)">
          <label for="message" class="text-sm text-muted">Alert message shown on the watch</label>
          <div class="mt-2 flex gap-3">
            <input
              #message
              id="message"
              required
              maxlength="40"
              placeholder="Take your medicine"
              class="min-w-0 flex-1 rounded-lg border border-line bg-night px-3 py-2.5 text-sm placeholder:text-muted/60"
            />
            <button class="btn" [disabled]="!online()">Send alert</button>
          </div>
        </form>
      </section>

      <section class="card">
        <h2 class="mb-4 text-sm text-muted">Device</h2>
        <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 text-sm">
          <dt class="text-muted">Uptime</dt>
          <dd class="font-mono tabular-nums">{{ uptime() }}</dd>
          <dt class="text-muted">Broker</dt>
          <dd class="font-mono break-all">{{ brokerUrl }}</dd>
          <dt class="text-muted">Commands topic</dt>
          <dd class="font-mono break-all">{{ topic }}</dd>
        </dl>
      </section>
    </div>

    <section class="card mt-4">
      <h2 class="mb-4 text-sm text-muted">Wearer</h2>
      <form #form (submit)="$event.preventDefault(); saveProfile(form)">
        <div class="grid grid-cols-2 gap-4 md:grid-cols-4">
          @for (field of fields; track field.key) {
            <label class="text-sm text-muted"
              >{{ field.label }}
              <input
                type="number"
                required
                [name]="field.key"
                [min]="limits[field.key].min"
                [max]="limits[field.key].max"
                [value]="profile()[field.key]"
                class="mt-1.5 w-full rounded-lg border border-line bg-night px-3 py-2.5 font-mono text-ink"
              />
            </label>
          }
        </div>
        <div class="mt-4 flex flex-wrap items-center gap-3">
          <button class="btn">Save</button>
          <p class="text-sm text-muted" role="status">
            {{
              saved() ||
                'Used to estimate distance, energy and effort. Stays in this browser; only the goal goes to the watch.'
            }}
          </p>
        </div>
      </form>
    </section>

    <section class="card mt-4">
      <h2 class="mb-3 text-sm text-muted">Commands sent in this session</h2>
      <ul class="space-y-2 text-sm" aria-live="polite">
        @for (entry of history(); track entry.time) {
          <li class="flex flex-wrap gap-x-5 gap-y-1">
            <span class="font-mono text-muted tabular-nums">{{
              entry.time | date: 'HH:mm:ss'
            }}</span>
            <code class="font-mono break-all">{{ entry.json }}</code>
            <span class="ml-auto" [class]="entry.error ? 'text-warning' : 'text-muted'">
              {{ entry.error ?? 'Received by the broker' }}
            </span>
          </li>
        } @empty {
          <li class="text-muted">None yet.</li>
        }
      </ul>
    </section>
  `,
})
export class Control {
  private readonly store = inject(WatchStore);
  protected readonly brokerUrl = BROKER_URL;
  protected readonly topic = TOPICS.commands;
  protected readonly history = signal<SentCommand[]>([]);
  protected readonly online = computed(() => this.store.deviceState() === 'online');

  private readonly profiles = inject(ProfileStore);
  protected readonly profile = this.profiles.profile;
  protected readonly limits = PROFILE_LIMITS;
  protected readonly fields: { key: keyof Profile; label: string }[] = [
    { key: 'age', label: 'Age' },
    { key: 'heightCm', label: 'Height (cm)' },
    { key: 'weightKg', label: 'Weight (kg)' },
    { key: 'stepsGoal', label: 'Daily step goal' },
  ];
  protected readonly saved = signal('');

  protected async saveProfile(form: HTMLFormElement): Promise<void> {
    const profile = Object.fromEntries(
      [...new FormData(form)].map(([key, value]) => [key, Math.round(Number(value))]),
    );
    if (!isValidProfile(profile)) return;
    this.profiles.save(profile);
    const sent = this.online() && (await this.send({ steps_goal: profile.stepsGoal }));
    this.saved.set(
      sent
        ? 'Saved, and the goal was sent to the watch.'
        : 'Saved here. The watch is offline: save again later to send it the goal.',
    );
  }

  protected readonly uptime = computed(() => {
    const seconds = this.store.system()?.uptimeSec;
    if (seconds === undefined) return '--';
    return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min ${Math.floor(seconds % 60)} s`;
  });

  protected setTime(): void {
    const now = new Date();
    this.send({
      cmd: 'set_time',
      epoch: Math.floor(now.getTime() / 1000),
      tz_offset_min: -now.getTimezoneOffset(),
    });
  }

  protected async sendAlert(input: HTMLInputElement): Promise<void> {
    const message = input.value.trim();
    if (message && (await this.send({ cmd: 'alert', message }))) input.value = '';
  }

  protected async send(command: Command): Promise<boolean> {
    let error: string | null = null;
    try {
      await this.store.send(command);
    } catch (reason) {
      error = reason instanceof Error ? reason.message : 'Not sent';
    }
    const entry = { time: Date.now(), json: JSON.stringify(command), error };
    this.history.update((history) => [entry, ...history].slice(0, 10));
    return error === null;
  }
}
