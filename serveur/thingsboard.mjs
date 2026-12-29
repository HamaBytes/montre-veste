// Copie les mesures vers ThingsBoard (vue technique). Sans TB_TOKEN, ne fait rien.
// Si ThingsBoard est arrêté, ses mesures sont perdues mais rien d'autre ne s'arrête.
import mqtt from 'mqtt';

const TELEMETRY = 'v1/devices/me/telemetry';
const ATTRIBUTES = 'v1/devices/me/attributes';

export class ThingsBoard {
  #client = null;
  /** Derniers états, renvoyés à chaque reconnexion : ils changent trop rarement pour attendre */
  #states = {};

  constructor({ url, token }) {
    if (!token) return;
    this.#client = mqtt.connect(url, { username: token, reconnectPeriod: 10_000, queueQoSZero: false });
    this.#client.on('connect', () => {
      console.log('[thingsboard] Connecté');
      this.#publish(TELEMETRY, this.#states);
    });
    let lastError = '';
    this.#client.on('error', ({ message, code }) => {
      const text = message || code;
      if (text !== lastError) console.error(`[thingsboard] ${text}`);
      lastError = text;
    });
  }

  get state() {
    if (!this.#client) return 'off';
    return this.#client.connected ? 'ok' : 'down';
  }

  measure(values) {
    this.#publish(TELEMETRY, values);
  }

  /** fall_state, watch_online, jacket_online */
  change(values) {
    Object.assign(this.#states, values);
    this.#publish(TELEMETRY, values);
  }

  describe(values) {
    this.#publish(ATTRIBUTES, values);
  }

  #publish(topic, values) {
    const known = Object.entries(values).filter(([, value]) => value !== null && value !== undefined);
    if (this.#client?.connected && known.length) {
      this.#client.publish(topic, JSON.stringify(Object.fromEntries(known)), { qos: 1 });
    }
  }

  close() {
    this.#client?.end(true);
  }
}
