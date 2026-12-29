// Résume les minutes de MongoDB en cases de 15 minutes pour les graphiques.
export const STEP_S = 900;
const MIN_READINGS = 5; // mesures valables pour accepter une minute
const WALK_STEPS = 40; // pas dans une minute pour la compter comme marche

const average = (values) => Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);

/** Le min et le max viennent de moyennes d'une minute : une mesure folle ne compte pas. */
function range(minutes, name) {
  const values = minutes
    .filter((minute) => minute[`${name}_n`] >= MIN_READINGS)
    .map((minute) => minute[`${name}_sum`] / minute[`${name}_n`]);
  if (!values.length) return null;
  return { min: Math.round(Math.min(...values)), avg: average(values), max: Math.round(Math.max(...values)) };
}

/** Une case sans mesure n'existe pas : le graphique montre alors un trou. */
export function toBuckets(minutes) {
  const slots = Map.groupBy(minutes, ({ t }) => Math.floor(t.getTime() / 1000 / STEP_S) * STEP_S);
  return [...slots].map(([start, rows]) => ({
    t: start * 1000,
    bpm: range(rows, 'bpm'),
    spo2: range(rows, 'spo2'),
    steps: rows.findLast((row) => row.steps !== undefined)?.steps ?? null,
    walk_min: rows.filter((row) => row.walked >= WALK_STEPS).length,
  }));
}
