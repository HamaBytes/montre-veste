// API REST en lecture seule. Voir README.md pour la liste des adresses.
import { createServer } from 'node:http';
import { STEP_S, toBuckets } from './summary.mjs';

const DAY = 86_400_000;

class BadRequest extends Error {}

function number(query, name, fallback, low, high) {
  const text = query.get(name);
  const value = text === null ? fallback : Number(text);
  if (!Number.isFinite(value) || value < low || value > high) {
    throw new BadRequest(`${name} : nombre entre ${low} et ${high}`);
  }
  return value;
}

/** Date ISO (2026-12-24T10:00:00Z) ou millisecondes */
function date(query, name, fallback) {
  const text = query.get(name);
  if (text === null) return fallback;
  const value = new Date(/^\d+$/.test(text) ? Number(text) : text);
  if (Number.isNaN(value.getTime())) throw new BadRequest(`${name} : date ISO ou millisecondes`);
  return value;
}

export function publicFall({ _id, t, decided_at, stopped_at, ...fall }) {
  return {
    id: _id.toString(),
    ...fall,
    t: t.getTime(),
    decided_at: decided_at?.getTime() ?? null,
    stopped_at: stopped_at?.getTime() ?? null,
  };
}

async function route(store, health, path, query) {
  if (path === '/api/health') return health();

  if (path === '/api/history') {
    const days = number(query, 'days', 8, 1, 90);
    const now = Date.now();
    return {
      step_s: STEP_S,
      buckets: toBuckets(await store.minutes(new Date(now - days * DAY), new Date(now + DAY))),
    };
  }

  if (path === '/api/falls') {
    const falls = await store.falls(number(query, 'limit', 50, 1, 500), date(query, 'before', undefined));
    return falls.map(publicFall);
  }

  const [, id] = path.match(/^\/api\/falls\/([0-9a-f]{24})$/) ?? [];
  if (id) {
    const fall = await store.fall(id);
    return fall && publicFall(fall);
  }
  return null;
}

/** Une page web n'est acceptée que si elle vient de la même machine que l'API (dashboard, port 4200). */
function allowedOrigin({ origin, host }) {
  try {
    return new URL(origin).hostname === new URL(`http://${host}`).hostname ? origin : null;
  } catch {
    return null;
  }
}

export function createApi(store, health) {
  return createServer(async (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      response.end(JSON.stringify(body));
    };
    const origin = allowedOrigin(request.headers);
    response.setHeader('vary', 'origin');
    if (origin) response.setHeader('access-control-allow-origin', origin);
    if (request.method !== 'GET') return send(405, { error: 'Lecture seule : GET uniquement' });

    try {
      const { pathname, searchParams } = new URL(request.url, 'http://api');
      const body = await route(store, health, pathname, searchParams);
      if (body) send(200, body);
      else send(404, { error: 'Introuvable' });
    } catch (error) {
      if (error instanceof BadRequest) return send(400, { error: error.message });
      console.error(`[api] ${request.url} : ${error.message}`);
      send(503, { error: 'Base de données injoignable' });
    }
  });
}
