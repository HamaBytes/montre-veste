import { activeKcal, DEFAULT_PROFILE, distanceKm, heartZone, isValidProfile } from './profile';

describe('profile', () => {
  it('estimates distance and energy from the steps', () => {
    const profile = { ...DEFAULT_PROFILE, heightCm: 170, weightKg: 80 };
    expect(distanceKm(10_000, profile)).toBeCloseTo(6.97);
    expect(activeKcal(10_000, profile)).toBeCloseTo(278.8);
  });

  it('names the effort from the age', () => {
    const profile = { ...DEFAULT_PROFILE, age: 70 };
    expect(heartZone(70, profile)).toBe('Resting zone');
    expect(heartZone(110, profile)).toBe('Moderate effort');
    expect(heartZone(150, profile)).toBe('Maximum effort');
  });

  it('refuses impossible or missing values', () => {
    expect(isValidProfile(DEFAULT_PROFILE)).toBe(true);
    expect(isValidProfile({ ...DEFAULT_PROFILE, heightCm: 0 })).toBe(false);
    expect(isValidProfile({ age: 70 })).toBe(false);
    expect(isValidProfile(null)).toBe(false);
  });
});
