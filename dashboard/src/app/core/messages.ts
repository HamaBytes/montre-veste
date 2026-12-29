/** Payloads exchanged with the watch, and the checks applied before trusting them. */
export interface Vitals {
  /** null when the sensor has no usable reading */
  bpm: number | null;
  spo2: number | null;
  fingerDetected: boolean;
}

export interface Motion {
  steps: number;
  accel: { x: number; y: number; z: number } | null;
}

export interface System {
  /** null while the watch has no battery measurement */
  batteryPct: number | null;
  wifiRssi: number;
  uptimeSec: number;
  /** Does each part answer? null when the watch does not say (old firmware, simulator) */
  parts: { imu: boolean | null; pulse: boolean | null; screen: boolean | null };
}

export type FallState = 'NORMAL' | 'SUSPECT' | 'CONFIRMED' | 'CANCELLED';

/** Something that says how the fall with this id is going */
export interface FallReport {
  state: FallState;
  eventId: number;
}

export interface Status {
  online: boolean;
  /** null in the Last Will, which carries nothing else */
  system: System | null;
  fall: FallReport | null;
  /** Jacket only: is the voice module answering? */
  voice: boolean | null;
}

export type Command =
  | { cmd: 'ping' }
  | { cmd: 'wake' }
  | { cmd: 'alert'; message: string }
  | { cmd: 'set_time'; epoch: number; tz_offset_min: number }
  | { steps_goal: number };

type Json = Record<string, unknown>;

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const flag = (value: unknown) => (typeof value === 'boolean' ? value : null);

export function parseJson(payload: Uint8Array): Json | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(payload));
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Json)
      : null;
  } catch {
    return null;
  }
}

const FALL_STATES: readonly unknown[] = ['NORMAL', 'SUSPECT', 'CONFIRMED', 'CANCELLED'];

/** Used for the watch's events, its status and Node-RED's alert: all carry state + event_id. */
export function toFall(json: Json): FallReport | null {
  const { state, event_id } = json;
  if (!FALL_STATES.includes(state) || !isNumber(event_id)) return null;
  return { state: state as FallState, eventId: event_id };
}

export function toStatus(json: Json): Status | null {
  const { online, rssi, uptime_s, bat, imu, max30100, oled, voice } = json;
  if (typeof online !== 'boolean') return null;
  const system =
    isNumber(rssi) && isNumber(uptime_s)
      ? {
          batteryPct: isNumber(bat) ? bat : null,
          wifiRssi: rssi,
          uptimeSec: uptime_s,
          parts: { imu: flag(imu), pulse: flag(max30100), screen: flag(oled) },
        }
      : null;
  return { online, system, fall: toFall(json), voice: flag(voice) };
}

/** Id of the alert that someone declared handled */
export function toAck(json: Json): number | null {
  return isNumber(json['event_id']) ? json['event_id'] : null;
}

export function toVitals(json: Json): Vitals | null {
  const { bpm, spo2, finger_detected } = json;
  if (typeof finger_detected !== 'boolean') return null;
  // MAX30100 libraries report 0 while they have no measurement yet.
  const reading = (value: unknown) =>
    finger_detected && isNumber(value) && value > 0 ? value : null;
  return { bpm: reading(bpm), spo2: reading(spo2), fingerDetected: finger_detected };
}

export function toMotion(json: Json): Motion | null {
  const { steps, accel } = json;
  if (!isNumber(steps)) return null;
  const { x, y, z } = (accel ?? {}) as Json;
  return {
    steps,
    accel: isNumber(x) && isNumber(y) && isNumber(z) ? { x, y, z } : null,
  };
}
