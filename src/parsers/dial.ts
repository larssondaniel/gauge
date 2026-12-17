/**
 * Dial push payload (POST /ingest/dial, D-029). This file is the contract the
 * Dial app builds against.
 *
 * The phone is stateless. Every push carries a manifest of all completed
 * sessions as { key, hash }, plus hashes of the plan and the exercise list.
 * The reply says which of those the server lacks or holds under another hash;
 * the phone sends them in a following push. A push may also carry parts
 * unasked (the session just finished), so one request is the usual case.
 *
 * Request
 *   schema            1
 *   sent_at           ISO 8601 instant
 *   app               "1.1.0 (45)", informational
 *   unit              "lb" | "kg": Dial's display unit. Weights are always lb.
 *   manifest          [{ key, hash }] for every completed session
 *   plan_hash         hash of `plan` as the phone would send it now
 *   exercises_hash    hash of `exercises` as the phone would send it now
 *   sessions?         [Session], each with a key and hash present in the manifest
 *   plan?             Plan
 *   exercises?        [Exercise]: every exercise with a logged set or in the active program
 *   force_deletes?    true lets a push remove more sessions than the safety limit
 *
 * Session
 *   key               session start as an ISO instant in UTC; unique
 *   hash              opaque; must change whenever anything in the session object would
 *   date              local date of the start, YYYY-MM-DD
 *   start             local clock, YYYY-MM-DDTHH:MM
 *   tz_offset?        "+01:00"
 *   duration_min?, name?, notes?
 *   program?, program_version?, version_name?, slot? (1-based)
 *   block_started? (date), block_week?, phase? (cut|maintain|bulk), phase_week?
 *   pr_count?
 *   exercises         [{ name, superset?, planned?, muscles, sets }] in the order performed
 *     planned         { sets?, reps?, rpe?, rest_s?, note? }: the template's working sets as
 *                     written when the session is sent. The server keeps the first plan it
 *                     stored for an exercise in a session, so later template edits do not
 *                     rewrite history.
 *     muscles         { "Chest": 3, "Triceps": 1.5 }: effective sets this exercise gave
 *                     each muscle in this session
 *     sets            [{ weight_lb, reps, type, drop?, partials?, time?, e1rm_lb?, counted, pr? }]
 *       type          working | warmup | failure | excluded
 *       time          HH:MM:SS local clock when logged
 *       e1rm_lb       Dial's strength sample; null or absent when the set is not one
 *       counted       whether the set counts toward volume
 *       pr            record kinds set by this set, free text ("e1RM, weight")
 *
 * Plan
 *   program?          { name, mode?, version?, version_name?, activated?, sessions_per_week?,
 *                       next_slot?, slots, weekly_sets? }; null or absent = no active program
 *     slots           [{ rest, template?, exercises? }], exercises as
 *                     [{ name, superset?, sets, warmup_sets?, reps?, rpe?, rest_s?, note? }]
 *     weekly_sets     { muscle: designed effective sets per week }
 *   blocks            [{ program?, started, ended?, version_start?, version_end? }]
 *   phases            [{ kind, started, ended?, note? }]
 *   versions          [{ n, name?, opened?, frozen? }] of the active program
 *
 * Exercise
 *   name, primary?, muscles { muscle: contribution per set }, notes?, key_lift? (rank from 1)
 *
 * Reply (JSON)
 *   ok, message, need_sessions [key], need_plan, need_exercises, max_sessions,
 *   stored, written, deleted, deletes_held
 */

export const DIAL_SCHEMA = 1;
/** Sessions accepted in one push; the reply repeats it so the phone can chunk. */
export const MAX_SESSIONS_PER_PUSH = 20;
const MAX_MANIFEST = 20_000;

export const SET_TYPES = ["working", "warmup", "failure", "excluded"] as const;
export type SetType = (typeof SET_TYPES)[number];
export const PHASES = ["cut", "maintain", "bulk"] as const;

export interface DialSet {
  weight_lb: number;
  reps: number;
  type: SetType;
  drop: boolean;
  partials: boolean;
  time: string | null;
  e1rm_lb: number | null;
  counted: boolean;
  pr: string | null;
}

export interface DialPlanned {
  sets: number | null;
  reps: string | null;
  rpe: number | null;
  rest_s: number | null;
  note: string | null;
}

export interface DialSessionExercise {
  name: string;
  superset: string | null;
  planned: DialPlanned | null;
  muscles: Record<string, number>;
  sets: DialSet[];
}

export interface DialSession {
  key: string;
  hash: string;
  date: string;
  start: string;
  tz_offset: string | null;
  duration_min: number | null;
  name: string | null;
  notes: string | null;
  program: string | null;
  program_version: number | null;
  version_name: string | null;
  slot: number | null;
  block_started: string | null;
  block_week: number | null;
  phase: string | null;
  phase_week: number | null;
  pr_count: number | null;
  exercises: DialSessionExercise[];
}

export interface DialPlanExercise {
  name: string;
  superset: string | null;
  sets: number;
  warmup_sets: number | null;
  reps: string | null;
  rpe: number | null;
  rest_s: number | null;
  note: string | null;
}

export interface DialPlan {
  program: {
    name: string;
    mode: string | null;
    version: number | null;
    version_name: string | null;
    activated: string | null;
    sessions_per_week: number | null;
    next_slot: number | null;
    slots: { rest: boolean; template: string | null; exercises: DialPlanExercise[] }[];
    weekly_sets: Record<string, number> | null;
  } | null;
  blocks: { program: string | null; started: string; ended: string | null; version_start: number | null; version_end: number | null }[];
  phases: { kind: string; started: string; ended: string | null; note: string | null }[];
  versions: { n: number; name: string | null; opened: string | null; frozen: string | null }[];
}

export interface DialExercise {
  name: string;
  primary: string | null;
  muscles: Record<string, number>;
  notes: string | null;
  key_lift: number | null;
}

export interface DialPush {
  sent_at: string | null;
  app: string | null;
  unit: "lb" | "kg";
  manifest: { key: string; hash: string }[];
  plan_hash: string;
  exercises_hash: string;
  sessions: DialSession[];
  plan: DialPlan | null;
  exercises: DialExercise[] | null;
  force_deletes: boolean;
}

export class DialPayloadError extends Error {
  override readonly name = "DialPayloadError";
}

type Obj = Record<string, unknown>;

/** Validate and normalise a push. Throws DialPayloadError naming the first field that is wrong. */
export function parseDialPush(payload: unknown): DialPush {
  const o = obj(payload, "payload");
  if (o["schema"] !== DIAL_SCHEMA) throw new DialPayloadError(`schema must be ${DIAL_SCHEMA} (got ${JSON.stringify(o["schema"] ?? null)})`);
  const unit = o["unit"];
  if (unit !== "lb" && unit !== "kg") throw new DialPayloadError(`unit must be "lb" or "kg"`);

  const rawManifest = arr(o["manifest"], "manifest");
  if (rawManifest.length > MAX_MANIFEST) throw new DialPayloadError(`manifest has ${rawManifest.length} entries; the limit is ${MAX_MANIFEST}`);
  const seen = new Map<string, string>();
  const manifest = rawManifest.map((m, i) => {
    const e = obj(m, `manifest[${i}]`);
    const key = sessionKey(e["key"], `manifest[${i}].key`);
    const hash = str(e["hash"], `manifest[${i}].hash`);
    if (seen.has(key)) throw new DialPayloadError(`manifest lists ${key} twice`);
    seen.set(key, hash);
    return { key, hash };
  });

  const rawSessions = o["sessions"] === undefined || o["sessions"] === null ? [] : arr(o["sessions"], "sessions");
  if (rawSessions.length > MAX_SESSIONS_PER_PUSH) throw new DialPayloadError(`${rawSessions.length} sessions in one push; the limit is ${MAX_SESSIONS_PER_PUSH}`);
  const sent = new Set<string>();
  const sessions = rawSessions.map((s, i) => {
    const session = parseSession(s, `sessions[${i}]`);
    const listed = seen.get(session.key);
    if (listed === undefined) throw new DialPayloadError(`sessions[${i}] (${session.key}) is not in the manifest`);
    if (listed !== session.hash) throw new DialPayloadError(`sessions[${i}] (${session.key}) has a different hash than its manifest entry`);
    if (sent.has(session.key)) throw new DialPayloadError(`sessions carries ${session.key} twice`);
    sent.add(session.key);
    return session;
  });

  return {
    sent_at: optStr(o["sent_at"], "sent_at"),
    app: optStr(o["app"], "app"),
    unit,
    manifest,
    plan_hash: str(o["plan_hash"], "plan_hash"),
    exercises_hash: str(o["exercises_hash"], "exercises_hash"),
    sessions,
    plan: o["plan"] === undefined || o["plan"] === null ? null : parsePlan(o["plan"]),
    exercises: o["exercises"] === undefined || o["exercises"] === null ? null : parseExercises(o["exercises"]),
    force_deletes: o["force_deletes"] === true,
  };
}

function parseSession(v: unknown, at: string): DialSession {
  const o = obj(v, at);
  const start = str(o["start"], `${at}.start`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(start)) throw new DialPayloadError(`${at}.start must be local YYYY-MM-DDTHH:MM`);
  const phase = optStr(o["phase"], `${at}.phase`);
  if (phase !== null && !(PHASES as readonly string[]).includes(phase)) throw new DialPayloadError(`${at}.phase must be one of ${PHASES.join(", ")}`);
  const exercises = arr(o["exercises"], `${at}.exercises`).map((e, i) => parseSessionExercise(e, `${at}.exercises[${i}]`));
  return {
    key: sessionKey(o["key"], `${at}.key`),
    hash: str(o["hash"], `${at}.hash`),
    date: date(o["date"], `${at}.date`),
    start: start.slice(0, 16),
    tz_offset: tzOffset(o["tz_offset"], `${at}.tz_offset`),
    duration_min: optInt(o["duration_min"], `${at}.duration_min`),
    name: optStr(o["name"], `${at}.name`),
    notes: optStr(o["notes"], `${at}.notes`),
    program: optStr(o["program"], `${at}.program`),
    program_version: optInt(o["program_version"], `${at}.program_version`),
    version_name: optStr(o["version_name"], `${at}.version_name`),
    slot: optInt(o["slot"], `${at}.slot`),
    block_started: optDate(o["block_started"], `${at}.block_started`),
    block_week: optInt(o["block_week"], `${at}.block_week`),
    phase,
    phase_week: optInt(o["phase_week"], `${at}.phase_week`),
    pr_count: optInt(o["pr_count"], `${at}.pr_count`),
    exercises,
  };
}

function parseSessionExercise(v: unknown, at: string): DialSessionExercise {
  const o = obj(v, at);
  const sets = arr(o["sets"], `${at}.sets`).map((s, i) => parseSet(s, `${at}.sets[${i}]`));
  let planned: DialPlanned | null = null;
  if (o["planned"] !== undefined && o["planned"] !== null) {
    const p = obj(o["planned"], `${at}.planned`);
    planned = {
      sets: optInt(p["sets"], `${at}.planned.sets`),
      reps: optStr(p["reps"], `${at}.planned.reps`),
      rpe: optNum(p["rpe"], `${at}.planned.rpe`),
      rest_s: optInt(p["rest_s"], `${at}.planned.rest_s`),
      note: optStr(p["note"], `${at}.planned.note`),
    };
  }
  return {
    name: str(o["name"], `${at}.name`),
    superset: optStr(o["superset"], `${at}.superset`),
    planned,
    muscles: numberMap(o["muscles"] ?? {}, `${at}.muscles`),
    sets,
  };
}

function parseSet(v: unknown, at: string): DialSet {
  const o = obj(v, at);
  const type = o["type"];
  if (typeof type !== "string" || !(SET_TYPES as readonly string[]).includes(type)) throw new DialPayloadError(`${at}.type must be one of ${SET_TYPES.join(", ")}`);
  const time = optStr(o["time"], `${at}.time`);
  if (time !== null && !/^\d{2}:\d{2}(:\d{2})?$/.test(time)) throw new DialPayloadError(`${at}.time must be HH:MM:SS`);
  if (typeof o["counted"] !== "boolean") throw new DialPayloadError(`${at}.counted must be true or false`);
  const reps = num(o["reps"], `${at}.reps`);
  if (!Number.isInteger(reps) || reps < 0) throw new DialPayloadError(`${at}.reps must be a whole number`);
  const weight = num(o["weight_lb"], `${at}.weight_lb`);
  if (weight < 0) throw new DialPayloadError(`${at}.weight_lb must not be negative`);
  return {
    weight_lb: weight,
    reps,
    type: type as SetType,
    drop: o["drop"] === true,
    partials: o["partials"] === true,
    time,
    e1rm_lb: optNum(o["e1rm_lb"], `${at}.e1rm_lb`),
    counted: o["counted"],
    pr: optStr(o["pr"], `${at}.pr`),
  };
}

function parsePlan(v: unknown): DialPlan {
  const o = obj(v, "plan");
  let program: DialPlan["program"] = null;
  if (o["program"] !== undefined && o["program"] !== null) {
    const p = obj(o["program"], "plan.program");
    const slots = arr(p["slots"], "plan.program.slots").map((s, i) => {
      const at = `plan.program.slots[${i}]`;
      const so = obj(s, at);
      const exercises = so["exercises"] === undefined || so["exercises"] === null ? [] : arr(so["exercises"], `${at}.exercises`);
      return {
        rest: so["rest"] === true,
        template: optStr(so["template"], `${at}.template`),
        exercises: exercises.map((e, j): DialPlanExercise => {
          const eat = `${at}.exercises[${j}]`;
          const eo = obj(e, eat);
          return {
            name: str(eo["name"], `${eat}.name`),
            superset: optStr(eo["superset"], `${eat}.superset`),
            sets: optInt(eo["sets"], `${eat}.sets`) ?? 0,
            warmup_sets: optInt(eo["warmup_sets"], `${eat}.warmup_sets`),
            reps: optStr(eo["reps"], `${eat}.reps`),
            rpe: optNum(eo["rpe"], `${eat}.rpe`),
            rest_s: optInt(eo["rest_s"], `${eat}.rest_s`),
            note: optStr(eo["note"], `${eat}.note`),
          };
        }),
      };
    });
    program = {
      name: str(p["name"], "plan.program.name"),
      mode: optStr(p["mode"], "plan.program.mode"),
      version: optInt(p["version"], "plan.program.version"),
      version_name: optStr(p["version_name"], "plan.program.version_name"),
      activated: optDate(p["activated"], "plan.program.activated"),
      sessions_per_week: optNum(p["sessions_per_week"], "plan.program.sessions_per_week"),
      next_slot: optInt(p["next_slot"], "plan.program.next_slot"),
      slots,
      weekly_sets: p["weekly_sets"] === undefined || p["weekly_sets"] === null ? null : numberMap(p["weekly_sets"], "plan.program.weekly_sets"),
    };
  }
  const list = (k: string) => (o[k] === undefined || o[k] === null ? [] : arr(o[k], `plan.${k}`));
  return {
    program,
    blocks: list("blocks").map((b, i) => {
      const at = `plan.blocks[${i}]`;
      const bo = obj(b, at);
      return { program: optStr(bo["program"], `${at}.program`), started: date(bo["started"], `${at}.started`), ended: optDate(bo["ended"], `${at}.ended`), version_start: optInt(bo["version_start"], `${at}.version_start`), version_end: optInt(bo["version_end"], `${at}.version_end`) };
    }),
    phases: list("phases").map((p, i) => {
      const at = `plan.phases[${i}]`;
      const po = obj(p, at);
      return { kind: str(po["kind"], `${at}.kind`), started: date(po["started"], `${at}.started`), ended: optDate(po["ended"], `${at}.ended`), note: optStr(po["note"], `${at}.note`) };
    }),
    versions: list("versions").map((ver, i) => {
      const at = `plan.versions[${i}]`;
      const vo = obj(ver, at);
      const n = optInt(vo["n"], `${at}.n`);
      if (n === null) throw new DialPayloadError(`${at}.n is required`);
      return { n, name: optStr(vo["name"], `${at}.name`), opened: optDate(vo["opened"], `${at}.opened`), frozen: optDate(vo["frozen"], `${at}.frozen`) };
    }),
  };
}

function parseExercises(v: unknown): DialExercise[] {
  const names = new Set<string>();
  return arr(v, "exercises").map((e, i) => {
    const at = `exercises[${i}]`;
    const o = obj(e, at);
    const name = str(o["name"], `${at}.name`);
    if (names.has(name)) throw new DialPayloadError(`exercises lists "${name}" twice`);
    names.add(name);
    return { name, primary: optStr(o["primary"], `${at}.primary`), muscles: numberMap(o["muscles"] ?? {}, `${at}.muscles`), notes: optStr(o["notes"], `${at}.notes`), key_lift: optInt(o["key_lift"], `${at}.key_lift`) };
  });
}

// ------------------------------------------------------------------ reconcile

export interface Reconciled {
  /** Manifest keys the server lacks or holds under another hash. */
  need: string[];
  /** Stored keys the manifest no longer lists. */
  gone: string[];
  /** True when `gone` is over the safety limit and the push did not force it. */
  held: boolean;
}

/**
 * Compare the phone's manifest with what is stored (after this push's own
 * sessions are applied). A manifest that would remove a large share of the
 * stored sessions is more likely a phone that has not finished syncing from
 * iCloud than a real clean-out, so those deletions wait for `force`.
 */
export function reconcile(manifest: { key: string; hash: string }[], stored: Map<string, string>, force: boolean): Reconciled {
  const listed = new Set(manifest.map((m) => m.key));
  const need = manifest.filter((m) => stored.get(m.key) !== m.hash).map((m) => m.key);
  const gone = [...stored.keys()].filter((k) => !listed.has(k));
  const limit = Math.max(5, Math.floor(stored.size * 0.25));
  return { need, gone, held: !force && gone.length > limit };
}

// -------------------------------------------------------------------- helpers

function obj(v: unknown, at: string): Obj {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new DialPayloadError(`${at} must be an object`);
  return v as Obj;
}
function arr(v: unknown, at: string): unknown[] {
  if (!Array.isArray(v)) throw new DialPayloadError(`${at} must be a list`);
  return v;
}
function str(v: unknown, at: string): string {
  if (typeof v !== "string" || v.trim() === "") throw new DialPayloadError(`${at} must be a non-empty string`);
  return v;
}
function optStr(v: unknown, at: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new DialPayloadError(`${at} must be a string`);
  const t = v.trim();
  return t === "" ? null : t;
}
function num(v: unknown, at: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new DialPayloadError(`${at} must be a number`);
  return v;
}
function optNum(v: unknown, at: string): number | null {
  return v === undefined || v === null ? null : num(v, at);
}
function optInt(v: unknown, at: string): number | null {
  const n = optNum(v, at);
  return n === null ? null : Math.round(n);
}
function date(v: unknown, at: string): string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(v)) throw new DialPayloadError(`${at} must be a date, YYYY-MM-DD`);
  return v.slice(0, 10);
}
function optDate(v: unknown, at: string): string | null {
  return v === undefined || v === null || v === "" ? null : date(v, at);
}
function tzOffset(v: unknown, at: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !/^[+-]\d{2}:\d{2}$/.test(v)) throw new DialPayloadError(`${at} must look like +01:00`);
  return v;
}
function sessionKey(v: unknown, at: string): string {
  const s = str(v, at);
  if (Number.isNaN(Date.parse(s)) || !/^\d{4}-\d{2}-\d{2}T/.test(s)) throw new DialPayloadError(`${at} must be an ISO 8601 instant`);
  return s;
}
function numberMap(v: unknown, at: string): Record<string, number> {
  const o = obj(v, at);
  const out: Record<string, number> = {};
  for (const [k, val] of Object.entries(o)) out[k] = num(val, `${at}.${k}`);
  return out;
}
