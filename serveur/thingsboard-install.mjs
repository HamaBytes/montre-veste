// Prépare ThingsBoard une fois : appareil, règle d'alarme et dashboard technique.
//   npm run thingsboard
// Il AJOUTE seulement des éléments nommés "Montre P13", ne modifie rien d'autre, et peut être
// relancé. Le mot de passe est demandé ici et n'est gardé nulle part.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { THINGSBOARD } from './config.mjs';

const NAME = 'Montre P13';
const WEB = THINGSBOARD.web.replace(/\/$/, '');
let jwt = '';

async function call(path, body) {
  const response = await fetch(`${WEB}/api${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(jwt && { 'x-authorization': `Bearer ${jwt}` }) },
    body: body && JSON.stringify(body),
  });
  const answer = await response.json().catch(() => ({}));
  if (response.ok) return answer;
  if (answer.setupState) {
    throw new Error(`ThingsBoard n'est pas encore activé (${answer.setupState}). Ouvrir ${WEB} et finir son installation.`);
  }
  throw new Error(`${path} : ${answer.message ?? response.status}`);
}

async function askLogin() {
  const { TB_USER, TB_PASSWORD } = process.env;
  if (TB_USER && TB_PASSWORD) return { username: TB_USER, password: TB_PASSWORD };
  let hidden = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!hidden) process.stdout.write(chunk);
      done();
    },
  });
  const terminal = createInterface({ input: process.stdin, output, terminal: true });
  const username = await terminal.question('E-mail ThingsBoard (compte "tenant", pas "sysadmin") : ');
  const answer = terminal.question('Mot de passe (invisible) : ');
  hidden = true;
  const password = await answer;
  terminal.close();
  console.log();
  return { username, password };
}

const findByName = async (path, key) =>
  (await call(`${path}?pageSize=100&page=0&textSearch=${encodeURIComponent(NAME)}`)).data.find(
    (item) => item[key] === NAME,
  );

// ------------------------------- Règle d'alarme -------------------------------

const when = (operation) => ({
  type: 'SIMPLE',
  expression: {
    type: 'SIMPLE',
    operation: 'AND',
    filters: [
      {
        argument: 'state',
        valueType: 'STRING',
        operation: 'AND',
        predicates: [{ type: 'STRING', operation, value: { staticValue: 'CONFIRMED' }, ignoreCase: false }],
      },
    ],
  },
});

const alarmRule = (entityId) => ({
  entityId,
  type: 'ALARM',
  name: 'Chute confirmée',
  debugSettings: { failuresEnabled: true, allEnabled: false },
  configuration: {
    type: 'ALARM',
    arguments: { state: { refEntityKey: { key: 'fall_state', type: 'TS_LATEST' }, defaultValue: 'NORMAL' } },
    createRules: { CRITICAL: { condition: when('EQUAL') } },
    clearRule: { condition: when('NOT_EQUAL') },
  },
});

// ---------------------------------- Dashboard ---------------------------------

const ALIAS = '5f1f4a52-0d13-4c1a-9f0e-000000000013';
const HOUR = 3_600_000;

const key = (name, label, color, units = '', decimals = 0) => ({
  name,
  type: 'timeseries',
  label,
  color,
  units,
  decimals,
  settings: {},
  _hash: Math.random(),
});

const lastHour = {
  selectedTab: 0,
  realtime: { realtimeType: 0, timewindowMs: HOUR, interval: 10_000 },
  aggregation: { type: 'AVG', limit: 25_000 },
};

/** Part du modèle de widget fourni par CE ThingsBoard : la même recette marche avec plusieurs versions. */
async function widget(fqn, place, change) {
  const { descriptor } = await call(`/widgetType?fqn=system.${fqn}`);
  const config = JSON.parse(descriptor.defaultConfig);
  change(config);
  const id = crypto.randomUUID();
  return { id, place, body: { typeFullFqn: `system.${fqn}`, type: descriptor.type, ...place, id, config } };
}

const source = (dataKeys) => [{ type: 'entity', name: null, entityAliasId: ALIAS, filterId: null, dataKeys }];

const card = (place, icon, dataKey) =>
  widget('cards.value_card', place, (config) => {
    config.datasources = source([dataKey]);
    config.title = dataKey.label;
    config.units = dataKey.units;
    config.decimals = dataKey.decimals;
    Object.assign(config.settings, { icon, layout: 'square', labelPosition: 'top' });
    config.settings.iconColor = { type: 'constant', color: dataKey.color };
    config.settings.valueColor = { type: 'constant', color: 'rgba(0, 0, 0, 0.87)' };
    config.settings.valueFont.size = 32;
  });

const chart = (place, title, dataKey, min, max) =>
  widget('time_series_chart', place, (config) => {
    config.datasources = source([dataKey]);
    config.title = title;
    config.units = dataKey.units;
    config.decimals = dataKey.decimals;
    config.useDashboardTimewindow = false;
    config.displayTimewindow = true;
    config.timewindow = lastHour;
    config.settings.yAxis = { ...config.settings.yAxis, min, max };
  });

async function dashboard(entityId) {
  const size = (col, row, sizeX, sizeY) => ({ col, row, sizeX, sizeY });
  const widgets = await Promise.all([
    card(size(0, 0, 4, 4), 'warning', key('fall_state', 'État de chute', '#D32F2F')),
    card(size(4, 0, 4, 4), 'favorite', key('bpm', 'Pouls', '#FF4D6D', 'BPM')),
    card(size(8, 0, 4, 4), 'water_drop', key('spo2', 'Oxygène', '#10B981', '%')),
    card(size(12, 0, 4, 4), 'directions_walk', key('steps', 'Pas du jour', '#0288D1')),
    card(size(16, 0, 4, 4), 'watch', key('watch_online', 'Montre en ligne', '#5469FF')),
    card(size(20, 0, 4, 4), 'checkroom', key('jacket_online', 'Veste en ligne', '#5469FF')),
    chart(size(0, 4, 12, 6), 'Pouls (BPM)', key('bpm', 'Pouls', '#FF4D6D', 'BPM')),
    chart(size(12, 4, 12, 6), 'Choc maximal par 10 s (g)', key('max_g', 'Choc', '#F59E0B', 'g', 1), 0),
    chart(size(0, 10, 12, 6), 'Signal Wi-Fi (dBm)', key('rssi', 'Wi-Fi', '#5469FF', 'dBm')),
    widget('alarm_widgets.alarms_table', size(12, 10, 12, 6), (config) => {
      config.title = 'Alarmes de chute';
      config.settings.alarmsTitle = 'Alarmes de chute';
      config.alarmSource = { ...config.alarmSource, ...source(config.alarmSource.dataKeys)[0] };
      config.alarmFilterConfig = { statusList: [], severityList: [], typeList: [] };
      config.timewindow = { selectedTab: 0, realtime: { realtimeType: 0, timewindowMs: 7 * 24 * HOUR } };
    }),
  ]);
  return {
    title: NAME,
    configuration: {
      description: 'Vue technique de la montre et de la veste',
      widgets: Object.fromEntries(widgets.map(({ id, body }) => [id, body])),
      states: {
        default: {
          name: NAME,
          root: true,
          layouts: {
            main: {
              widgets: Object.fromEntries(widgets.map(({ id, place }, order) => [id, { ...place, mobileOrder: order }])),
              gridSettings: { backgroundColor: '#eeeeee', columns: 24, margin: 10, outerMargin: true, mobileRowHeight: 70 },
            },
          },
        },
      },
      entityAliases: {
        [ALIAS]: { id: ALIAS, alias: NAME, filter: { type: 'singleEntity', resolveMultiple: false, singleEntity: entityId } },
      },
      filters: {},
      timewindow: lastHour,
      settings: { stateControllerId: 'entity', showTitle: false, showDashboardTimewindow: true, toolbarAlwaysOpen: true },
    },
  };
}

// ------------------------------------ .env ------------------------------------

/** Change seulement ces lignes, garde tout le reste */
function saveSettings(values) {
  const file = fileURLToPath(new URL('../.env', import.meta.url));
  let text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  for (const [name, value] of Object.entries(values)) {
    const line = `${name}='${value}'`;
    const found = new RegExp(`^${name}=.*$`, 'm');
    text = found.test(text) ? text.replace(found, () => line) : `${text.replace(/\n*$/, '\n')}${line}\n`;
  }
  writeFileSync(file, text);
}

// ------------------------------------ Suite -----------------------------------

try {
  jwt = (await call('/auth/login', await askLogin())).token;

  let device = await findByName('/tenant/devices', 'name');
  if (device) console.log(`Appareil "${NAME}" : déjà là`);
  else {
    device = await call('/device', { name: NAME, type: 'default', label: 'Montre et veste du projet 13' });
    console.log(`Appareil "${NAME}" : créé`);
    await call('/calculatedField', alarmRule(device.id)).then(
      () => console.log("Règle d'alarme : créée"),
      // Le reste marche sans elle : on continue
      ({ message }) => console.warn(`Règle d'alarme REFUSÉE (${message}). Supprimer l'appareil puis relancer.`),
    );
  }
  const { credentialsId } = await call(`/device/${device.id.id}/credentials`);

  let board = await findByName('/tenant/dashboards', 'title');
  if (board) console.log(`Dashboard "${NAME}" : déjà là, laissé tel quel`);
  else {
    board = await call('/dashboard', await dashboard(device.id));
    console.log(`Dashboard "${NAME}" : créé`);
  }

  const url = `${WEB}/dashboards/${board.id.id}`;
  saveSettings({ TB_TOKEN: credentialsId, TB_DASHBOARD_URL: url });
  console.log(`\nJeton et adresse écrits dans .env. Ouvrir : ${url}`);
  console.log('Dernière étape, depuis montre_veste : docker compose up -d   puis relancer le dashboard Angular.');
} catch (error) {
  const reason = error.cause?.code ? `${WEB} ne répond pas (${error.cause.code}). ThingsBoard est-il démarré ?` : error.message;
  console.error(`Échec : ${reason}`);
  process.exitCode = 1;
}
