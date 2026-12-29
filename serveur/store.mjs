// Tout ce qui touche à MongoDB.
//
//   falls    un document par chute : impact, score du modèle, décision, durée
//            d'immobilité, qui a arrêté l'alarme, et les 2 s de mesures (window)
//   minutes  un document par minute : sommes de BPM et SpO2, pas. Gardés 90 jours.
//
// Si MongoDB est arrêté, les écritures attendent en mémoire et repartent ensuite.
import { MongoClient, MongoNetworkError, MongoServerSelectionError, ObjectId } from 'mongodb';

const MINUTE = 60_000;
const KEEP_MINUTES_S = 90 * 24 * 3600;
const MAX_WAITING = 5000; // environ 2 h de mesures
const RETRY_MS = 2000;
const REPEAT_MS = 10 * MINUTE; // même numéro de chute dans ce délai = même chute

const isOffline = (error) =>
  error instanceof MongoNetworkError || error instanceof MongoServerSelectionError;
const ok = (value, low, high) => typeof value === 'number' && value >= low && value <= high;
const numberOrNull = (value) => (Number.isFinite(value) ? value : null);

export class Store {
  online = false;
  #client;
  #falls;
  #minutes;
  #waiting = [];
  #running = false;
  #lastSteps = null;

  constructor(url, database = 'p13') {
    this.#client = new MongoClient(url, { serverSelectionTimeoutMS: 2000 });
    const db = this.#client.db(database);
    this.#falls = db.collection('falls');
    this.#minutes = db.collection('minutes');
    this.#write(() =>
      Promise.all([
        this.#falls.createIndex({ t: -1 }),
        this.#falls.createIndex({ event_id: 1, t: -1 }),
        this.#minutes.createIndex({ t: 1 }, { expireAfterSeconds: KEEP_MINUTES_S }),
      ]),
    );
  }

  close() {
    return this.#client.close();
  }

  // ------------------------------- Écriture --------------------------------

  vitals({ bpm, spo2, finger_detected }, now) {
    const inc = {};
    if (finger_detected && ok(bpm, 30, 220)) Object.assign(inc, { bpm_sum: bpm, bpm_n: 1 });
    if (finger_detected && ok(spo2, 50, 100)) Object.assign(inc, { spo2_sum: spo2, spo2_n: 1 });
    if (Object.keys(inc).length) this.#updateMinute(now, { $inc: inc });
  }

  motion({ steps }, now) {
    if (!ok(steps, 0, 1e6)) return;
    // Compteur revenu en arrière = nouveau jour, ou montre redémarrée
    const walked = this.#lastSteps === null ? 0 : Math.max(0, steps - this.#lastSteps);
    this.#lastSteps = steps;
    this.#updateMinute(now, { $set: { steps }, $inc: { walked } });
  }

  /** p13/node1/event : SUSPECT, CONFIRMED ou CANCELLED */
  event({ event_id, state, impact_g, turn_deg, ml, reason, immobile_s }, now) {
    if (!Number.isInteger(event_id)) return;
    const about = {
      impact_g: numberOrNull(impact_g),
      turn_deg: numberOrNull(turn_deg),
      score: numberOrNull(ml?.score),
      model: typeof ml?.model === 'string' ? ml.model : null,
    };
    const ended = state === 'CONFIRMED' || state === 'CANCELLED';
    if (!ended && state !== 'SUSPECT') return;
    this.#write(async () => {
      const id = (await this.#current(event_id, now)) ?? (await this.#insert(event_id, now, about));
      if (!ended) return;
      const end = reason ?? (state === 'CANCELLED' ? 'got_up' : 'immobile');
      await this.#falls.updateOne(
        { _id: id },
        { $set: { end, decided_at: new Date(now) }, $max: { immobile_s: immobile_s ?? 0 } },
      );
    });
  }

  /** p13/node1/window : les 100 mesures autour du choc */
  window({ event_id, hz, ...axes }, now) {
    const names = ['ax', 'ay', 'az', 'gx', 'gy', 'gz'];
    const valid = names.every((name) => Array.isArray(axes[name]) && axes[name].every(Number.isFinite));
    if (!valid || !ok(hz, 1, 1000)) return;
    const window = { hz, ...Object.fromEntries(names.map((name) => [name, axes[name]])) };
    this.#updateFall(event_id, now, { $set: { window } });
  }

  /** p13/node1/status pendant une alarme : depuis combien de temps la personne ne bouge plus */
  status({ event_id, state, immobile_s }, now) {
    if ((state !== 'SUSPECT' && state !== 'CONFIRMED') || !ok(immobile_s, 0, 1e6)) return;
    this.#updateFall(event_id, now, { $max: { immobile_s } });
  }

  /** p13/app/ack : quelqu'un a arrêté l'alarme */
  ack({ event_id, by }, now) {
    this.#write(async () => {
      const id = await this.#current(event_id, now);
      if (!id) return;
      const stopped_by = typeof by === 'string' ? by.slice(0, 40) : null;
      await this.#falls.updateOne({ _id: id, stopped_at: null }, [
        {
          $set: {
            stopped_at: new Date(now),
            stopped_by: { $literal: stopped_by },
            end: { $ifNull: ['$end', 'stopped'] }, // arrêtée avant la décision de la montre
          },
        },
      ]);
    });
  }

  /** p13/alert reçu au démarrage : une alarme a commencé pendant que ce serveur était arrêté */
  missed({ event_id, state }, now) {
    if (state !== 'SUSPECT' && state !== 'CONFIRMED') return;
    this.#write(async () => {
      if (!(await this.#current(event_id, now))) await this.#insert(event_id, now, { late: true });
    });
  }

  /** La chute en cours avec ce numéro. Une montre remise à zéro peut réutiliser un vieux numéro. */
  async #current(event_id, now) {
    const [fall] = await this.#falls
      .find({ event_id }, { projection: { t: 1, stopped_at: 1, end: 1 } })
      .sort({ t: -1 })
      .limit(1)
      .toArray();
    if (!fall) return null;
    const closed = fall.stopped_at || fall.end === 'got_up';
    return !closed || now - fall.t.getTime() < REPEAT_MS ? fall._id : null;
  }

  async #insert(event_id, now, about) {
    const fall = {
      event_id,
      t: new Date(now),
      impact_g: null,
      turn_deg: null,
      score: null,
      model: null,
      end: null, // got_up, immobile, no_getup, stopped
      decided_at: null,
      immobile_s: 0,
      stopped_at: null,
      stopped_by: null,
      ...about,
    };
    return (await this.#falls.insertOne(fall)).insertedId;
  }

  #updateFall(event_id, now, update) {
    this.#write(async () => {
      const id = await this.#current(event_id, now);
      if (id) await this.#falls.updateOne({ _id: id }, update);
    });
  }

  #updateMinute(now, update) {
    const t = new Date(Math.floor(now / MINUTE) * MINUTE);
    this.#write(() => this.#minutes.updateOne({ _id: t }, { $setOnInsert: { t }, ...update }, { upsert: true }));
  }

  /** Une écriture à la fois, dans l'ordre des messages */
  #write(task) {
    if (this.#waiting.length >= MAX_WAITING) this.#waiting.shift();
    this.#waiting.push(task);
    if (!this.#running) this.#run();
  }

  async #run() {
    this.#running = true;
    while (this.#waiting.length) {
      const task = this.#waiting[0];
      try {
        await task();
        this.#setOnline(true);
      } catch (error) {
        if (isOffline(error)) {
          this.#setOnline(false);
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
          continue; // même tâche : aucune mesure perdue
        }
        console.error('[mongo] Écriture refusée :', error.message);
      }
      if (this.#waiting[0] === task) this.#waiting.shift();
    }
    this.#running = false;
  }

  #setOnline(online) {
    if (online !== this.online) console.log(online ? '[mongo] Connecté' : '[mongo] Injoignable, les mesures attendent');
    this.online = online;
  }

  // -------------------------------- Lecture --------------------------------

  minutes(from, to) {
    return this.#minutes
      .find({ t: { $gte: from, $lt: to } })
      .sort({ t: 1 })
      .toArray();
  }

  falls(limit, before = new Date(8.64e15)) {
    return this.#falls
      .find({ t: { $lt: before } }, { projection: { window: 0 } })
      .sort({ t: -1 })
      .limit(limit)
      .toArray();
  }

  fall(id) {
    return ObjectId.isValid(id) ? this.#falls.findOne({ _id: new ObjectId(id) }) : null;
  }
}
