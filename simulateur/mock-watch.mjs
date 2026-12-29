// Plays the role of the ESP32 watch (node 1) so everything can be tested without hardware.
//   npm run montre                 normal run, press keys to trigger events
//   npm run montre -- --demo       cycles through the events by itself
// Same topics and states as firmware/montre. The broker address comes from montre_veste/.env.
import { readFileSync } from 'node:fs';
import mqtt from 'mqtt';
import { BROKER, LOGIN, P13 } from './broker.mjs';

const BASE = `${P13}/node1`;
// After a fall the watch decides alone, as in firmware/montre/include/motion.h:
const IMMOBILE_MS = 10_000; // does not move: alarm
const NO_GETUP_MS = 30_000; // moves but does not walk: alarm
const GETUP_MS = 3_000; // time to walk 5 steps: no alarm
// Two seconds of a real recorded fall, the same one the firmware replays
const { source: _source, ...FALL_WINDOW } = JSON.parse(
  readFileSync(new URL('./chute-reelle.json', import.meta.url), 'utf8'),
);
const DEMO = process.argv.includes('--demo');

// What the simulated wearer and watch are doing right now. Keys flip these.
const state = { fast: false, lowOxygen: false, finger: true, battery: 85, steps: 4520 };
let bpm = 74;
let spo2 = 98;
const startedAt = Date.now();
let fall = 'NORMAL';
let eventId = Math.floor(startedAt / 1000); // the real watch keeps its counter in flash
let suspectAt = 0;
let stillSince = 0;
const stillSeconds = () => Math.floor((Date.now() - stillSince) / 1000);
let timer;

const client = mqtt.connect(BROKER, {
  ...LOGIN,
  clientId: `watch-mock-${Math.random().toString(16).slice(2, 8)}`,
  keepalive: 10, // the broker declares the watch dead after 1.5 x this
  // Last Will: the broker publishes this for us if we vanish without saying goodbye.
  will: { topic: `${BASE}/status`, payload: '{"online":false}', qos: 1, retain: true },
});

const send = (topic, data, options) => client.publish(`${BASE}/${topic}`, JSON.stringify(data), options);
const noise = (size) => (Math.random() - 0.5) * 2 * size;
const round = (value, digits = 2) => Number(value.toFixed(digits));

function sendVitals() {
  // Drift towards the target instead of jumping, like a real pulse.
  bpm += ((state.fast ? 138 : 74) - bpm) * 0.25 + noise(1.5);
  spo2 += ((state.lowOxygen ? 87 : 98) - spo2) * 0.3 + noise(0.3);
  send('vitals', {
    bpm: state.finger ? Math.round(bpm) : 0,
    spo2: state.finger ? Math.min(100, Math.round(spo2)) : 0,
    finger_detected: state.finger,
    timestamp: Math.floor(Date.now() / 1000),
  });
}

function sendMotion() {
  if (fall === 'NORMAL') state.steps += Math.floor(Math.random() * 5);
  // Upright: gravity on z. Lying down after a fall: gravity on x.
  const g = fall !== 'NORMAL' ? { x: 0.97, y: 0.1, z: 0.12 } : { x: 0.12, y: -0.05, z: 0.98 };
  send('motion', {
    steps: state.steps,
    accel: { x: round(g.x + noise(0.03)), y: round(g.y + noise(0.03)), z: round(g.z + noise(0.03)) },
  });
}

function sendStatus() {
  send('status', {
    online: true,
    fw: 'mock',
    rssi: Math.round(-62 + noise(4)),
    bat: Math.round(state.battery),
    imu: true,
    max30100: true,
    oled: true,
    state: fall,
    event_id: eventId,
    ...(fall !== 'NORMAL' && { immobile_s: stillSeconds() }),
    max_g: round(1.1 + Math.random() * 0.4),
    uptime_s: Math.floor((Date.now() - startedAt) / 1000),
  }, { retain: true, qos: 1 });
  state.battery = Math.max(1, state.battery - 0.03);
}

function sendEvent(name, extra) {
  send('event', { event_id: eventId, state: name, impact_g: 5.67, turn_deg: 80, ml: { label: 'fall', score: 0.99, model: 'tinyml-cnn' }, immobile_s: stillSeconds(), ...extra }, { qos: 1 });
  console.log(`Event ${eventId}: ${name}`);
}

function startFall() {
  if (fall !== 'NORMAL') return;
  eventId++;
  fall = 'SUSPECT';
  suspectAt = stillSince = Date.now();
  sendEvent('SUSPECT');
  send('window', { event_id: eventId, ...FALL_WINDOW });
  timer = setTimeout(() => confirm('immobile'), IMMOBILE_MS);
}

function confirm(reason) {
  fall = 'CONFIRMED';
  sendEvent('CONFIRMED', { reason });
}

function moveArm() {
  if (fall !== 'SUSPECT') return;
  clearTimeout(timer);
  stillSince = Date.now();
  timer = setTimeout(() => confirm('no_getup'), suspectAt + NO_GETUP_MS - Date.now());
}

function getUp() {
  if (fall !== 'SUSPECT') return; // after the alarm, only the dashboard can stop it
  clearTimeout(timer);
  timer = setTimeout(() => {
    state.steps += 5;
    stillSince = Date.now();
    sendEvent('CANCELLED', { reason: 'got_up' });
    backToNormal();
    sendMotion();
  }, GETUP_MS);
}

function backToNormal() {
  clearTimeout(timer);
  fall = 'NORMAL';
}

const keys = {
  h: ['fast heart rate on/off', () => (state.fast = !state.fast)],
  o: ['low oxygen on/off', () => (state.lowOxygen = !state.lowOxygen)],
  c: ['skin contact on/off', () => (state.finger = !state.finger)],
  f: ['fall, then stays still (alarm after 10 s)', startFall],
  w: ['after a fall: gets up and walks (no alarm)', getUp],
  m: ['after a fall: moves without getting up (alarm after 30 s)', moveArm],
  b: ['low battery on/off', () => { state.battery = state.battery < 20 ? 85 : 12; sendStatus(); return state.battery < 20; }],
  x: ['crash (tests the Last Will)', () => { client.stream.destroy(); process.exit(1); }],
  q: ['quit cleanly', quit],
};

function press(key) {
  if (!keys[key]) return;
  const result = keys[key][1]();
  console.log(`[${key}] ${keys[key][0]}: ${result === undefined ? 'done' : result ? 'on' : 'off'}`);
}

function quit() {
  // A clean disconnect cancels the Last Will, so announce it ourselves.
  send('status', { online: false }, { qos: 1, retain: true });
  client.end(false, () => process.exit(0));
}

client.on('connect', () => {
  console.log(`Watch connected to ${BROKER}, publishing on ${BASE}/...`);
  client.subscribe([`${BASE}/cmd`, `${P13}/app/ack`], { qos: 1 });
  sendStatus();
  sendVitals();
  sendMotion();
});
client.on('message', (topic, payload) => {
  if (topic.endsWith('/cmd')) return console.log(`Command received: ${payload}`);
  let ack;
  try { ack = JSON.parse(payload.toString()); } catch { return; }
  if (ack.event_id !== eventId || fall === 'NORMAL') return;
  backToNormal();
  console.log(`Event ${eventId}: stopped by ${ack.by}`);
});
client.on('error', (error) => console.error(`MQTT error: ${error.message || error.code}`));
client.on('offline', () => console.log(`Cannot reach ${BROKER}, retrying...`));

// Only publish while connected, otherwise old readings pile up and arrive late.
const every = (ms, task) => setInterval(() => client.connected && task(), ms);
every(1000, sendVitals);
every(2000, sendMotion);
every(10000, sendStatus);
every(2000, () => fall !== 'NORMAL' && sendStatus()); // follows how long the wearer stays still

if (DEMO) {
  const script = ['h', 'h', 'f', 'w', 'o', 'o', 'c', 'c', 'b', 'b'];
  let step = 0;
  every(12000, () => press(script[step++ % script.length]));
}

console.log(Object.entries(keys).map(([key, [label]]) => `  ${key}  ${label}`).join('\n'));
if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
  process.stdin.on('data', (data) => (data[0] === 3 ? quit() : press(data.toString())));
} else {
  process.stdin.on('data', (data) => data.toString().trim().split(/\s+/).forEach(press));
}
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
