// Broker settings of montre_veste/.env, shared by both simulators.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(file)) process.loadEnvFile(file);
else console.warn('No .env file found: using localhost:1884 without a login.');

const { MQTT_HOST, MQTT_PORT, MQTT_USER, MQTT_PASS, TOPIC_PREFIX } = process.env;
export const BROKER = `mqtt://${MQTT_HOST || 'localhost'}:${MQTT_PORT || 1884}`;
export const LOGIN = MQTT_USER ? { username: MQTT_USER, password: MQTT_PASS } : {};
export const P13 = `${TOPIC_PREFIX || ''}p13`;
