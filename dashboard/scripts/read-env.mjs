// Runs before start, build and test: copies the broker settings of montre_veste/.env
// into the app, because a browser cannot read that file itself.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const source = new URL('../../.env', import.meta.url);
const target = new URL('../src/app/core/broker.generated.ts', import.meta.url);

const env = existsSync(source) ? parseEnv(readFileSync(source, 'utf8')) : {};
if (!existsSync(source)) console.warn('No .env file found: using localhost:9001 without a login.');

const broker = {
  host: env.MQTT_HOST || 'localhost',
  wsPort: Number(env.MQTT_WS_PORT || 9001),
  username: env.MQTT_USER || '',
  password: env.MQTT_PASS || '',
  topicPrefix: env.TOPIC_PREFIX || '',
};
const server = {
  apiPort: Number(env.API_PORT || 3100),
  thingsboardUrl: env.TB_DASHBOARD_URL || '',
};
writeFileSync(
  target,
  `// Generated from .env by scripts/read-env.mjs. Do not edit, do not share.
export const BROKER = ${JSON.stringify(broker, null, 2)};
export const SERVER = ${JSON.stringify(server, null, 2)};
`,
);
