import { duration, History, lastDays, lastHours, startOfDay, todayRange } from './history';

const NOON = new Date(2026, 11, 24, 12, 5).getTime();

const range = (min: number, avg: number, max: number) => ({ min, avg, max });

function sample(): History {
  const today = startOfDay(NOON);
  const start = Math.floor(NOON / 900_000) * 900_000;
  return {
    step_s: 900,
    buckets: [
      {
        t: today - 3_600_000,
        bpm: range(60, 70, 80),
        spo2: range(95, 97, 98),
        steps: 6000,
        walk_min: 12,
      },
      { t: today, bpm: range(58, 60, 62), spo2: range(96, 97, 98), steps: 0, walk_min: 0 },
      { t: start, bpm: range(70, 80, 120), spo2: range(91, 95, 97), steps: 1500, walk_min: 9 },
    ],
  };
}

describe('history', () => {
  it('splits days at local midnight and keeps "no data" apart from 0 steps', () => {
    const days = lastDays(sample(), NOON, 3);
    expect(days.map((day) => day.steps)).toEqual([null, 6000, 1500]);
    expect(days[2].walkMinutes).toBe(9);
  });

  it('leaves a hole where nothing was measured', () => {
    const slots = lastHours(sample(), NOON, 24);
    expect(slots.length).toBe(96);
    expect(slots.at(-1)!.bucket?.bpm?.avg).toBe(80);
    expect(slots.at(-2)!.bucket).toBeNull();
  });

  it('summarises today only', () => {
    expect(todayRange(sample(), NOON)).toEqual({
      bpm: { min: 58, avg: 70, max: 120 },
      spo2Min: 91,
    });
  });

  it('writes durations', () => {
    expect(duration(9_400)).toBe('9 s');
    expect(duration(125_000)).toBe('2 min 5 s');
  });
});
