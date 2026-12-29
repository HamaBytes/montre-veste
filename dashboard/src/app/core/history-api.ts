import { Injectable, signal } from '@angular/core';
import { API_URL } from './config';
import { FallDetail, History, PastFall } from './history';

const REFRESH_MS = 60_000;

async function get<T>(path: string): Promise<T> {
  const response = await fetch(API_URL + path, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

/** Reads MongoDB through the REST API. The live values and the alarm do not depend on it. */
@Injectable({ providedIn: 'root' })
export class HistoryApi {
  /** null until the first answer. After a failure the last answer stays, with failed = true. */
  readonly history = signal<History | null>(null);
  readonly falls = signal<readonly PastFall[]>([]);
  readonly failed = signal(false);

  constructor() {
    this.refresh();
    setInterval(() => this.refresh(), REFRESH_MS);
  }

  async refresh(): Promise<void> {
    try {
      const [history, falls] = await Promise.all([
        get<History>('/history?days=8'),
        get<PastFall[]>('/falls?limit=50'),
      ]);
      this.history.set(history);
      this.falls.set(falls);
      this.failed.set(false);
    } catch {
      this.failed.set(true);
    }
  }

  fall(id: string): Promise<FallDetail> {
    return get<FallDetail>(`/falls/${encodeURIComponent(id)}`);
  }
}
