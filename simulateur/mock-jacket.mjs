// Plays the role of the ESP32 jacket (node 2): prints what its LED and voice would do.
//   npm run veste
import mqtt from 'mqtt';
import { BROKER, LOGIN, P13 } from './broker.mjs';

const STATUS = `${P13}/node2/status`;
const client = mqtt.connect(BROKER, {
  ...LOGIN,
  clientId: `jacket-mock-${Math.random().toString(16).slice(2, 8)}`,
  keepalive: 10,
  will: { topic: STATUS, payload: '{"online":false}', qos: 1, retain: true },
});

const LED = { green: '🟢', yellow: '🟡', red: '🔴', off: '⚫' };
const VOICE = { check: '3 beeps + "Chute détectée. Si tout va bien, levez-vous et marchez."', help: '3 beeps + "Au secours ! J\'ai fait une chute..." + SOS' };
let last = '';

client.on('connect', () => {
  console.log(`Jacket connected to ${BROKER}, waiting for orders`);
  client.publish(STATUS, '{"online":true,"voice":true}', { qos: 1, retain: true });
  client.subscribe(`${P13}/node2/cmd`, { qos: 1 });
});
client.on('message', (_topic, payload) => {
  if (payload.toString() === last) return; // Node-RED repeats its last order
  last = payload.toString();
  try {
    const { led, voice } = JSON.parse(last);
    console.log(`${new Date().toLocaleTimeString()}  ${LED[led] ?? '?'} ${led}, sound: ${VOICE[voice] ?? 'silent'}`);
  } catch {
    console.log(`Not JSON: ${last}`);
  }
});
client.on('error', (error) => console.error(`MQTT error: ${error.message || error.code}`));
client.on('offline', () => console.log(`Cannot reach ${BROKER}, retrying...`));

function quit() {
  client.publish(STATUS, '{"online":false}', { qos: 1, retain: true });
  client.end(false, () => process.exit(0));
}
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
