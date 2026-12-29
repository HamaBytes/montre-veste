import { computed, effect, inject, Injectable, signal } from '@angular/core';
import { WatchStore } from './watch-store';

const STORAGE_KEY = 'watch-sound';

/** Makes a fall noticeable when nobody is looking at the page: sound, notification, tab title. */
@Injectable({ providedIn: 'root' })
export class Alarm {
  private readonly store = inject(WatchStore);
  private audio?: AudioContext;

  readonly enabled = signal(localStorage.getItem(STORAGE_KEY) === 'on');
  /** The browser refuses sound until the page has been clicked once since it was opened. */
  readonly needsClick = signal(this.enabled());

  private readonly confirmedId = computed(() => {
    const fall = this.store.activeFall();
    return fall?.confirmed ? fall.id : null;
  });

  constructor() {
    document.addEventListener('pointerdown', () => this.enabled() && this.unlock());

    effect((onCleanup) => {
      const id = this.confirmedId();
      if (id === null) return;
      const title = document.title;
      document.title = 'FALL: help needed';
      const notification = this.notify(id);
      onCleanup(() => {
        document.title = title;
        notification?.close();
      });
    });

    effect((onCleanup) => {
      if (this.confirmedId() === null || !this.enabled()) return;
      this.beep();
      const timer = setInterval(() => this.beep(), 1500);
      onCleanup(() => clearInterval(timer));
    });
  }

  async toggle(): Promise<void> {
    const on = !this.enabled();
    this.enabled.set(on);
    localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off');
    if (!on) return;
    await this.unlock();
    this.beep();
    // Browsers only offer notifications on localhost or https, not on http://192.168...
    if ('Notification' in window && Notification.permission === 'default') {
      await Notification.requestPermission();
    }
  }

  private async unlock(): Promise<void> {
    this.audio ??= new AudioContext();
    if (this.audio.state === 'suspended') await this.audio.resume();
    this.needsClick.set(false);
  }

  private beep(): void {
    if (this.audio?.state !== 'running') return;
    const start = this.audio.currentTime;
    for (const [offset, frequency] of [
      [0, 880],
      [0.25, 660],
    ]) {
      const tone = this.audio.createOscillator();
      const volume = this.audio.createGain();
      tone.frequency.value = frequency;
      volume.gain.setValueAtTime(0.25, start + offset);
      volume.gain.exponentialRampToValueAtTime(0.001, start + offset + 0.22);
      tone.connect(volume).connect(this.audio.destination);
      tone.start(start + offset);
      tone.stop(start + offset + 0.23);
    }
  }

  private notify(id: number): Notification | null {
    if (!this.enabled() || !('Notification' in window)) return null;
    if (Notification.permission !== 'granted') return null;
    try {
      return new Notification('Fall confirmed', {
        body: 'The wearer needs help.',
        tag: `fall-${id}`,
        requireInteraction: true,
      });
    } catch {
      return null; // Chrome on Android only allows notifications from a service worker
    }
  }
}
