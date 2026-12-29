import { AlertLog } from './alert-log';

const reading = (bpm: number | null, spo2: number | null = 98) => ({
  bpm,
  spo2,
  fingerDetected: bpm !== null,
});

describe('AlertLog', () => {
  it('ignores a single abnormal reading', () => {
    const log = new AlertLog();
    [150, 80, 150, 80].forEach((bpm, second) => log.vitals(reading(bpm), second));
    expect(log.alerts).toEqual([]);
  });

  it('opens one alert after three abnormal readings and closes it after three normal ones', () => {
    const log = new AlertLog();
    [130, 131, 132, 133, 134].forEach((bpm, second) => log.vitals(reading(bpm), second));
    expect(log.alerts).toHaveLength(1);
    expect(log.alerts[0]).toMatchObject({
      type: 'bpm-high',
      detail: '132 BPM',
      startedAt: 2,
      endedAt: null,
    });

    [80, 80, 80].forEach((bpm, index) => log.vitals(reading(bpm), 10 + index));
    expect(log.alerts[0].endedAt).toBe(12);
  });

  it('does not treat a missing reading as low', () => {
    const log = new AlertLog();
    for (let second = 0; second < 10; second++) log.vitals(reading(null, null), second);
    expect(log.alerts).toEqual([]);
  });

  it('logs one entry per fall, not one per message', () => {
    const log = new AlertLog();
    [true, true, false, true].forEach((fall, second) => log.set('fall', fall, '1.0 g', second));
    expect(log.alerts.map((alert) => alert.startedAt)).toEqual([3, 0]);
  });

  it('keeps active alerts when clearing the history', () => {
    const log = new AlertLog();
    log.set('fall', true, '', 1);
    log.set('fall', false, '', 2);
    log.set('battery-low', true, '12%', 3);
    log.clearEnded();
    expect(log.alerts.map((alert) => alert.type)).toEqual(['battery-low']);
  });
});
