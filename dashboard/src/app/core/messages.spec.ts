import { parseJson, toFall, toMotion, toStatus, toVitals } from './messages';

const parse = (text: string) => parseJson(new TextEncoder().encode(text));

describe('messages', () => {
  it('accepts the payloads of the specification', () => {
    expect(
      toVitals(parse('{"bpm":74,"spo2":98,"finger_detected":true,"timestamp":1735046700}')!),
    ).toEqual({
      bpm: 74,
      spo2: 98,
      fingerDetected: true,
    });
    expect(toMotion(parse('{"steps":4520,"accel":{"x":0.12,"y":-0.05,"z":0.98}}')!)).toEqual({
      steps: 4520,
      accel: { x: 0.12, y: -0.05, z: 0.98 },
    });
  });

  it('accepts the payloads of the watch firmware', () => {
    const status = parse(
      '{"online":true,"fw":"1.0","rssi":-61,"bat":null,"imu":true,"mode":"run","state":"CONFIRMED","event_id":42,"max_g":3.21,"tilt_deg":85,"uptime_s":3600}',
    )!;
    expect(toStatus(status)).toEqual({
      online: true,
      system: {
        batteryPct: null,
        wifiRssi: -61,
        uptimeSec: 3600,
        parts: { imu: true, pulse: null, screen: null },
      },
      fall: { state: 'CONFIRMED', eventId: 42 },
      voice: null,
    });
    expect(toStatus({ online: false })).toEqual({
      online: false,
      system: null,
      fall: null,
      voice: null,
    });
    expect(toStatus({ online: true, voice: false })?.voice).toBe(false);
    expect(toFall({ event_id: 42, state: 'SUSPECT', impact_g: 3.4 })).toEqual({
      state: 'SUSPECT',
      eventId: 42,
    });
  });

  it('has no reading without skin contact, or while the sensor reports 0', () => {
    expect(toVitals({ bpm: 74, spo2: 98, finger_detected: false })).toMatchObject({
      bpm: null,
      spo2: null,
    });
    expect(toVitals({ bpm: 0, spo2: 98, finger_detected: true })).toMatchObject({
      bpm: null,
      spo2: 98,
    });
  });

  it('rejects malformed payloads', () => {
    expect(parse('{"bpm":')).toBeNull();
    expect(parse('42')).toBeNull();
    expect(toVitals({ bpm: 74 })).toBeNull();
    expect(toMotion({ steps: '12' })).toBeNull();
    expect(toFall({ state: 'BROKEN', event_id: 1 })).toBeNull();
  });
});
