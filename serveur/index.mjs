// Serveur du projet 13 : MQTT -> MongoDB + ThingsBoard, et une API REST pour le dashboard.
// Il ne commande RIEN. L'alarme de la veste passe par Node-RED et marche sans lui.
import mqtt from 'mqtt';
import { createApi } from './api.mjs';
import { API_PORT, MONGO_URL, MQTT, THINGSBOARD } from './config.mjs';
import { Store } from './store.mjs';
import { ThingsBoard } from './thingsboard.mjs';

const store = new Store(MONGO_URL);
const thingsboard = new ThingsBoard(THINGSBOARD);
const { url, login, p13 } = MQTT;

// Pour chaque topic : ce qu'on fait du message. "retained" = envoyé avant notre arrivée.
const handlers = {
  [`${p13}/node1/vitals`]: (data, now) => {
    store.vitals(data, now);
    if (data.finger_detected) thingsboard.measure({ bpm: data.bpm || null, spo2: data.spo2 || null });
  },
  [`${p13}/node1/motion`]: (data, now) => {
    store.motion(data, now);
    thingsboard.measure({ steps: data.steps });
  },
  [`${p13}/node1/status`]: (data, now, retained) => {
    if (!retained) store.status(data, now);
    thingsboard.change({ watch_online: data.online });
    if (!data.online) return;
    thingsboard.measure({ rssi: data.rssi, battery: data.bat, max_g: data.max_g, uptime_s: data.uptime_s });
    thingsboard.describe({ fw: data.fw, mpu6050: data.imu, max30100: data.max30100, oled: data.oled });
  },
  [`${p13}/node1/event`]: (data, now) => {
    store.event(data, now);
    if (data.state === 'SUSPECT') thingsboard.measure({ impact_g: data.impact_g, fall_score: data.ml?.score });
  },
  [`${p13}/node1/window`]: (data, now) => store.window(data, now),
  [`${p13}/app/ack`]: (data, now) => store.ack(data, now),
  // État décidé par Node-RED : c'est lui qui crée et ferme l'alarme dans ThingsBoard
  [`${p13}/alert`]: (data, now, retained) => {
    if (retained) store.missed(data, now);
    thingsboard.change({ fall_state: data.state });
  },
  [`${p13}/node2/status`]: (data) =>
    thingsboard.change({ jacket_online: data.online, jacket_voice: data.voice }),
};

const client = mqtt.connect(url, { ...login, reconnectPeriod: 5000 });
client.on('connect', () => {
  console.log(`[mqtt] Connecté à ${url}`);
  client.subscribe(Object.keys(handlers), { qos: 1 });
});
client.on('offline', () => console.log(`[mqtt] ${url} injoignable, nouvel essai`));
client.on('error', ({ message, code }) => console.error(`[mqtt] ${message || code}`));
client.on('message', (topic, payload, { retain }) => {
  let data;
  try {
    data = JSON.parse(payload.toString());
  } catch {
    return console.warn(`[mqtt] Message illisible sur ${topic}`);
  }
  if (typeof data === 'object' && data !== null) handlers[topic](data, Date.now(), retain);
});

const api = createApi(store, () => ({
  mqtt: client.connected ? 'ok' : 'down',
  mongodb: store.online ? 'ok' : 'down',
  thingsboard: thingsboard.state,
}));
api.listen(API_PORT, () => console.log(`[api] http://localhost:${API_PORT}/api/health`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    client.end(true);
    thingsboard.close();
    api.close();
    await store.close();
    process.exit(0);
  });
}
