/** Limits and topics. The broker address comes from montre_veste/.env. */
import { BROKER, SERVER } from './broker.generated';

export const DEVICE_ID = 'node1';

/** "localhost" means the machine that serves the dashboard, so it also works from a phone. */
const host =
  BROKER.host === 'localhost' ? globalThis.location?.hostname || 'localhost' : BROKER.host;
export const BROKER_URL = `ws://${host}:${BROKER.wsPort}`;
export const BROKER_LOGIN = BROKER.username
  ? { username: BROKER.username, password: BROKER.password }
  : {};

/** The REST API runs next to the dashboard. */
export const API_URL = `http://${globalThis.location?.hostname || 'localhost'}:${SERVER.apiPort}/api`;
/** Technical view in ThingsBoard, empty until "npm run thingsboard" has been run */
export const THINGSBOARD_URL = SERVER.thingsboardUrl;

const P13 = `${BROKER.topicPrefix}p13`;
export const TOPICS = {
  /** Watch, every 10 s, retained, with a Last Will */
  status: `${P13}/node1/status`,
  /** Watch: SUSPECT, CONFIRMED, CANCELLED */
  event: `${P13}/node1/event`,
  vitals: `${P13}/node1/vitals`,
  motion: `${P13}/node1/motion`,
  commands: `${P13}/node1/cmd`,
  /** This dashboard: "the alert is handled" */
  ack: `${P13}/app/ack`,
  /** Node-RED: current alert, retained */
  alert: `${P13}/alert`,
  jacketStatus: `${P13}/node2/status`,
};

/** Demo values, not medical advice. */
export const LIMITS = {
  bpmHigh: 120,
  bpmLow: 50,
  spo2Low: 92,
  batteryLow: 20,
  /** Consecutive readings needed to open or close a vitals alert, so one bad reading is ignored. */
  confirmReadings: 3,
};

/** The watch reports every 10 s. After three missed reports it is no longer called online. */
export const STATUS_STALE_AFTER_MS = 30_000;
/** Vitals older than this are shown as "--" instead of a frozen number. */
export const STALE_AFTER_MS = 10_000;
export const CHART_WINDOW_MS = 60_000;
