/** What the REST API sends, and the numbers the pages derive from it. */
export interface Range {
  min: number;
  avg: number;
  max: number;
}

export interface Bucket {
  /** Start of the 15 minutes, in ms */
  t: number;
  /** Lowest, average and highest one-minute average */
  bpm: Range | null;
  spo2: Range | null;
  /** The watch's daily counter at the end of these 15 minutes */
  steps: number | null;
  /** Minutes with at least 40 steps */
  walk_min: number;
}

export interface History {
  step_s: number;
  buckets: Bucket[];
}

/** How a fall ended. null: still being decided, or the watch went silent. */
export type FallEnd = 'got_up' | 'immobile' | 'no_getup' | 'stopped' | null;

export interface PastFall {
  id: string;
  event_id: number;
  t: number;
  impact_g: number | null;
  turn_deg: number | null;
  /** Probability given by the model, 0 to 1 */
  score: number | null;
  model: string | null;
  end: FallEnd;
  decided_at: number | null;
  /** Longest time without moving, in seconds */
  immobile_s: number;
  /** When someone stopped the alarm, and from where */
  stopped_at: number | null;
  stopped_by: string | null;
}

export interface FallDetail extends PastFall {
  /** 2 s of measurements, impact in the middle. Missing when the watch was offline. */
  window?: {
    hz: number;
    ax: number[];
    ay: number[];
    az: number[];
    gx: number[];
    gy: number[];
    gz: number[];
  };
}

export interface Day {
  /** Local midnight */
  time: number;
  steps: number | null;
  walkMinutes: number;
}

export const FALL_ENDINGS: Record<NonNullable<FallEnd>, string> = {
  got_up: 'Got up and walked',
  immobile: 'Stayed still',
  no_getup: 'Moved but did not get up',
  stopped: 'Stopped before the watch decided',
};

export const fallEnding = (end: FallEnd) => (end ? FALL_ENDINGS[end] : 'No answer from the watch');

export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export function startOfDay(time: number, daysBefore = 0): number {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  // setDate and not "minus 24 h": a day lasts 23 or 25 h when the clocks change.
  date.setDate(date.getDate() - daysBefore);
  return date.getTime();
}

/** The last days, today last. A day without data has steps = null, which is not the same as 0. */
export function lastDays({ buckets }: History, now: number, count: number): Day[] {
  return Array.from({ length: count }, (_, index) => {
    const before = count - 1 - index;
    const time = startOfDay(now, before);
    const end = before ? startOfDay(now, before - 1) : Infinity;
    const day = buckets.filter((bucket) => bucket.t >= time && bucket.t < end);
    return {
      time,
      steps: day.flatMap((bucket) => bucket.steps ?? []).at(-1) ?? null,
      walkMinutes: day.reduce((sum, bucket) => sum + bucket.walk_min, 0),
    };
  });
}

/** Every slot of the last hours, with null where nothing was measured, so charts show the gap. */
export function lastHours(
  { buckets, step_s }: History,
  now: number,
  hours: number,
): { time: number; bucket: Bucket | null }[] {
  const stepMs = step_s * 1000;
  const byTime = new Map(buckets.map((bucket) => [bucket.t, bucket]));
  const last = Math.floor(now / stepMs) * stepMs;
  const count = Math.round((hours * 3_600_000) / stepMs);
  return Array.from({ length: count }, (_, index) => {
    const time = last - (count - 1 - index) * stepMs;
    return { time, bucket: byTime.get(time) ?? null };
  });
}

export interface TodayRange {
  bpm: Range | null;
  spo2Min: number | null;
}

export function todayRange({ buckets }: History, now: number): TodayRange {
  const today = buckets.filter((bucket) => bucket.t >= startOfDay(now));
  const bpm = today.flatMap((bucket) => bucket.bpm ?? []);
  const spo2 = today.flatMap((bucket) => bucket.spo2?.min ?? []);
  return {
    bpm: bpm.length
      ? {
          min: Math.min(...bpm.map((b) => b.min)),
          avg: Math.round(bpm.reduce((sum, b) => sum + b.avg, 0) / bpm.length),
          max: Math.max(...bpm.map((b) => b.max)),
        }
      : null,
    spo2Min: spo2.length ? Math.min(...spo2) : null,
  };
}
