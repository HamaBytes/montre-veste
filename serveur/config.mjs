// Réglages du serveur. Dans Docker ils viennent de docker-compose.yml, sinon de ../.env.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(file)) process.loadEnvFile(file); // ne remplace pas les variables déjà définies

const env = process.env;
export const API_PORT = Number(env.API_PORT || 3100);
export const MONGO_URL = env.MONGO_URL || `mongodb://127.0.0.1:${env.MONGO_PORT || 27018}`;
export const MQTT = {
  url: `mqtt://${env.MQTT_HOST || 'localhost'}:${env.MQTT_PORT || 1884}`,
  login: env.MQTT_USER ? { username: env.MQTT_USER, password: env.MQTT_PASS } : {},
  p13: `${env.TOPIC_PREFIX || ''}p13`,
};
export const THINGSBOARD = {
  token: env.TB_TOKEN || '', // vide = ThingsBoard pas utilisé
  url: `mqtt://${env.TB_HOST || 'localhost'}:${env.TB_MQTT_PORT || 11883}`,
  web: env.TB_WEB_URL || 'http://localhost:18080',
};
