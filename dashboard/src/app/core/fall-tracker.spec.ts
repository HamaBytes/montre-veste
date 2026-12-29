import { FallTracker } from './fall-tracker';

describe('FallTracker', () => {
  it('follows a fall from suspect to confirmed to acknowledged', () => {
    const falls = new FallTracker();
    falls.event({ state: 'SUSPECT', eventId: 7 });
    expect(falls.active).toEqual({ id: 7, confirmed: false });
    falls.event({ state: 'CONFIRMED', eventId: 7 });
    expect(falls.active).toEqual({ id: 7, confirmed: true });
    falls.close(7);
    expect(falls.active).toBeNull();
  });

  it('keeps a confirmed fall when the watch restarts and reports NORMAL', () => {
    const falls = new FallTracker();
    falls.event({ state: 'CONFIRMED', eventId: 7 });
    falls.report({ state: 'NORMAL', eventId: 7 });
    expect(falls.active?.confirmed).toBe(true);
  });

  it('does not reopen a handled fall because of a late status', () => {
    const falls = new FallTracker();
    falls.event({ state: 'CONFIRMED', eventId: 7 });
    falls.close(7);
    falls.report({ state: 'CONFIRMED', eventId: 7 });
    expect(falls.active).toBeNull();
  });

  it('accepts a new fall that reuses an old id', () => {
    const falls = new FallTracker();
    falls.close(1);
    falls.event({ state: 'SUSPECT', eventId: 1 });
    expect(falls.active?.id).toBe(1);
  });
});
