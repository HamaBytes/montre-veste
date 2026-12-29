import { Injectable, signal } from '@angular/core';

/** The wearer. Only used for estimates, and only stored in this browser. */
export interface Profile {
  age: number;
  heightCm: number;
  weightKg: number;
  stepsGoal: number;
}

export const PROFILE_LIMITS: Record<keyof Profile, { min: number; max: number }> = {
  age: { min: 10, max: 110 },
  heightCm: { min: 100, max: 220 },
  weightKg: { min: 30, max: 250 },
  stepsGoal: { min: 500, max: 50_000 },
};

export const DEFAULT_PROFILE: Profile = { age: 70, heightCm: 168, weightKg: 70, stepsGoal: 5000 };

export function isValidProfile(value: unknown): value is Profile {
  return Object.entries(PROFILE_LIMITS).every(([key, { min, max }]) => {
    const field = (value as Record<string, unknown> | null)?.[key];
    return typeof field === 'number' && field >= min && field <= max;
  });
}

/** Walking step of about 0.41 x height. An estimate: the watch has no GPS. */
export const distanceKm = (steps: number, { heightCm }: Profile) =>
  (steps * 0.41 * heightCm) / 100_000;

/** Walking on flat ground costs about 0.5 kcal per kg and per km above resting. */
export const activeKcal = (steps: number, profile: Profile) =>
  0.5 * profile.weightKg * distanceKm(steps, profile);

/** Share of the estimated maximum heart rate (220 - age), a rule of thumb. */
export function heartZone(bpm: number, { age }: Profile): string {
  const share = bpm / (220 - age);
  if (share < 0.5) return 'Resting zone';
  if (share < 0.6) return 'Very light effort';
  if (share < 0.7) return 'Light effort';
  if (share < 0.8) return 'Moderate effort';
  if (share < 0.9) return 'Hard effort';
  return 'Maximum effort';
}

const STORAGE_KEY = 'watch-profile';

@Injectable({ providedIn: 'root' })
export class ProfileStore {
  readonly profile = signal(load());

  save(profile: Profile): void {
    this.profile.set(profile);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  }
}

function load(): Profile {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    return isValidProfile(stored) ? stored : DEFAULT_PROFILE;
  } catch {
    return DEFAULT_PROFILE;
  }
}
