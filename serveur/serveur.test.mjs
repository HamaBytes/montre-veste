// npm test : les calculs et l'API, sans MongoDB ni MQTT
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createApi } from './api.mjs';
import { toBuckets } from './summary.mjs';

const minute = (time, values) => ({ t: new Date(`2026-12-24T${time}:00Z`), ...values });

test('résume 15 minutes sans se laisser tromper par une mesure folle', () => {
  const [bucket, ...others] = toBuckets([
    minute('10:00', { bpm_sum: 30 * 70, bpm_n: 30, spo2_sum: 30 * 97, spo2_n: 30, steps: 100, walked: 60 }),
    minute('10:01', { bpm_sum: 29 * 80 + 200, bpm_n: 30, steps: 110, walked: 10 }),
    minute('10:02', { bpm_sum: 210, bpm_n: 1 }), // trop peu de mesures : ignorée
  ]);
  assert.equal(others.length, 0);
  assert.deepEqual(bucket, {
    t: Date.parse('2026-12-24T10:00:00Z'),
    bpm: { min: 70, avg: 77, max: 84 },
    spo2: { min: 97, avg: 97, max: 97 },
    steps: 110,
    walk_min: 1,
  });
});

test('pas de mesure = pas de case', () => {
  const buckets = toBuckets([minute('10:00', { steps: 5 }), minute('11:00', { steps: 9 })]);
  assert.deepEqual(buckets.map(({ bpm, steps }) => [bpm, steps]), [[null, 5], [null, 9]]);
});

let api;
let url;
let broken = false;
const fall = { _id: { toString: () => 'a'.repeat(24) }, t: new Date(5), end: 'immobile', decided_at: new Date(9), stopped_at: null };
before(async () => {
  const answer = (value) => async () => {
    if (broken) throw new Error('arrêtée');
    return value;
  };
  const store = { falls: answer([fall]), minutes: answer([]), fall: answer(null) };
  api = createApi(store, () => ({ mqtt: 'ok' }));
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${api.address().port}`;
});
after(() => api.close());

const status = async (path, options) => (await fetch(url + path, options)).status;

test('adresses et erreurs', async () => {
  const [first] = await (await fetch(`${url}/api/falls`)).json();
  assert.deepEqual(first, { id: 'a'.repeat(24), end: 'immobile', t: 5, decided_at: 9, stopped_at: null });
  assert.equal(await status(`/api/falls/${'b'.repeat(24)}`), 404);
  assert.equal(await status('/api/falls?limit=0'), 400);
  assert.equal(await status('/api/falls?before=demain'), 400);
  assert.equal(await status('/api/falls', { method: 'POST' }), 405);
  broken = true;
  assert.equal(await status('/api/history'), 503);
  assert.equal(await status('/api/health'), 200);
  broken = false;
});

test('un autre site web ne peut pas lire les données', async () => {
  const allowed = async (origin) =>
    (await fetch(`${url}/api/health`, { headers: { origin } })).headers.get('access-control-allow-origin');
  assert.equal(await allowed('http://127.0.0.1:4200'), 'http://127.0.0.1:4200');
  assert.equal(await allowed('http://exemple.com'), null);
});
