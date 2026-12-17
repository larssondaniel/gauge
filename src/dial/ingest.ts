/**
 * POST /ingest/dial: store what the phone sent, then tell it what is still
 * missing (D-029). Sessions are replaced whole. Nothing raw is kept in KV:
 * the phone holds the record and can send any of it again.
 */
import type { Env } from "../env.js";
import { getState, setState } from "../oura/sync.js";
import { MAX_SESSIONS_PER_PUSH, parseDialPush, reconcile, type DialPlanned, type DialSession } from "../parsers/dial.js";

export interface DialIngestResult {
  ok: true;
  message: string;
  need_sessions: string[];
  need_plan: boolean;
  need_exercises: boolean;
  max_sessions: number;
  stored: number;
  written: number;
  deleted: number;
  deletes_held: number;
}

const CHILD_TABLES = ["dial_session_exercises", "dial_sets", "dial_session_muscles"];
const BATCH_STATEMENTS = 300;

export async function ingestDial(env: Env, payload: unknown): Promise<DialIngestResult> {
  const now = new Date().toISOString();
  let p;
  try {
    p = parseDialPush(payload);
  } catch (e) {
    await env.DB.prepare("INSERT INTO dial_pushes (received_at, ok, error) VALUES (?, 0, ?)").bind(now, e instanceof Error ? e.message.slice(0, 500) : String(e)).run();
    throw e;
  }

  const stored = new Map((await env.DB.prepare("SELECT key, hash FROM dial_sessions").all<{ key: string; hash: string }>()).results.map((r) => [r.key, r.hash]));

  // Sessions: each one's statements stay in a single batch, so a session is never half written.
  const plans = await storedPlans(env, p.sessions.filter((s) => stored.has(s.key)).map((s) => s.key));
  let pending: D1PreparedStatement[] = [];
  for (const s of p.sessions) {
    pending.push(...sessionStatements(env, s, plans.get(s.key) ?? new Map(), now));
    if (pending.length >= BATCH_STATEMENTS) {
      await env.DB.batch(pending);
      pending = [];
    }
    stored.set(s.key, s.hash);
  }
  if (pending.length) await env.DB.batch(pending);

  const r = reconcile(p.manifest, stored, p.force_deletes);
  if (!r.held && r.gone.length) {
    const stmts = r.gone.flatMap((key) => [...CHILD_TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE session_key = ?`).bind(key)), env.DB.prepare("DELETE FROM dial_sessions WHERE key = ?").bind(key)]);
    for (let i = 0; i < stmts.length; i += BATCH_STATEMENTS) await env.DB.batch(stmts.slice(i, i + BATCH_STATEMENTS));
    for (const key of r.gone) stored.delete(key);
  }

  if (p.exercises) {
    const ins = env.DB.prepare("INSERT INTO dial_exercises (name, primary_muscle, muscles, notes, key_lift) VALUES (?, ?, ?, ?, ?)");
    const stmts = [env.DB.prepare("DELETE FROM dial_exercises"), ...p.exercises.map((e) => ins.bind(e.name, e.primary, JSON.stringify(e.muscles), e.notes, e.key_lift))];
    for (let i = 0; i < stmts.length; i += BATCH_STATEMENTS) await env.DB.batch(stmts.slice(i, i + BATCH_STATEMENTS));
    await setState(env, "dial.exercises_hash", p.exercises_hash);
  }
  if (p.plan) {
    await setState(env, "dial.plan", JSON.stringify(p.plan));
    await setState(env, "dial.plan_hash", p.plan_hash);
  }
  await setState(env, "dial.unit", p.unit);

  const needPlan = (await getState(env, "dial.plan_hash")) !== p.plan_hash;
  const needExercises = (await getState(env, "dial.exercises_hash")) !== p.exercises_hash;
  const deleted = r.held ? 0 : r.gone.length;
  const held = r.held ? r.gone.length : 0;
  await setState(env, "dial.last_push", JSON.stringify({ at: now, app: p.app, manifest_n: p.manifest.length, need_n: r.need.length, deletes_held: held }));
  await env.DB.prepare("INSERT INTO dial_pushes (received_at, app, manifest_n, written, deleted, deletes_held, need_n, ok) VALUES (?, ?, ?, ?, ?, ?, ?, 1)").bind(now, p.app, p.manifest.length, p.sessions.length, deleted, held, r.need.length).run();

  const parts = [`${p.sessions.length} written`, `${stored.size} stored`];
  if (deleted) parts.push(`${deleted} removed`);
  if (held) parts.push(`${held} removals held back (more than a quarter of what is stored; send force_deletes to apply)`);
  if (r.need.length) parts.push(`${r.need.length} still needed`);
  return {
    ok: true,
    message: `Dial: ${parts.join(", ")}.`,
    need_sessions: r.need,
    need_plan: needPlan,
    need_exercises: needExercises,
    max_sessions: MAX_SESSIONS_PER_PUSH,
    stored: stored.size,
    written: p.sessions.length,
    deleted,
    deletes_held: held,
  };
}

/** The plan already stored per exercise for sessions about to be rewritten: the first plan stands. */
async function storedPlans(env: Env, keys: string[]): Promise<Map<string, Map<string, DialPlanned>>> {
  const out = new Map<string, Map<string, DialPlanned>>();
  if (!keys.length) return out;
  const stmt = env.DB.prepare("SELECT session_key, exercise, planned_sets, planned_reps, planned_rpe, planned_rest_s, planned_note FROM dial_session_exercises WHERE session_key = ?");
  const res = await env.DB.batch<{ session_key: string; exercise: string; planned_sets: number | null; planned_reps: string | null; planned_rpe: number | null; planned_rest_s: number | null; planned_note: string | null }>(keys.map((k) => stmt.bind(k)));
  for (const q of res) {
    for (const row of q.results) {
      if (row.planned_sets === null && row.planned_reps === null && row.planned_rpe === null && row.planned_rest_s === null && row.planned_note === null) continue;
      const m = out.get(row.session_key) ?? new Map<string, DialPlanned>();
      m.set(row.exercise, { sets: row.planned_sets, reps: row.planned_reps, rpe: row.planned_rpe, rest_s: row.planned_rest_s, note: row.planned_note });
      out.set(row.session_key, m);
    }
  }
  return out;
}

function sessionStatements(env: Env, s: DialSession, kept: Map<string, DialPlanned>, now: string): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = CHILD_TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE session_key = ?`).bind(s.key));
  const exIns = env.DB.prepare("INSERT INTO dial_session_exercises (session_key, idx, date, exercise, superset, planned_sets, planned_reps, planned_rpe, planned_rest_s, planned_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const setIns = env.DB.prepare("INSERT INTO dial_sets (session_key, set_idx, date, exercise, exercise_idx, n, weight_lb, reps, type, is_drop, is_partials, time_local, e1rm_lb, counted, pr) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const muscleIns = env.DB.prepare("INSERT INTO dial_session_muscles (session_key, exercise_idx, date, exercise, muscle, effective_sets) VALUES (?, ?, ?, ?, ?, ?)");
  let setIdx = 0;
  let counted = 0;
  let volume = 0;
  s.exercises.forEach((e, i) => {
    const idx = i + 1;
    const plan = kept.get(e.name) ?? e.planned;
    stmts.push(exIns.bind(s.key, idx, s.date, e.name, e.superset, plan?.sets ?? null, plan?.reps ?? null, plan?.rpe ?? null, plan?.rest_s ?? null, plan?.note ?? null));
    e.sets.forEach((set, j) => {
      setIdx++;
      if (set.counted) {
        counted++;
        volume += set.weight_lb * set.reps;
      }
      stmts.push(setIns.bind(s.key, setIdx, s.date, e.name, idx, j + 1, set.weight_lb, set.reps, set.type, set.drop ? 1 : 0, set.partials ? 1 : 0, set.time, set.e1rm_lb, set.counted ? 1 : 0, set.pr));
    });
    for (const [muscle, sets] of Object.entries(e.muscles)) if (sets > 0) stmts.push(muscleIns.bind(s.key, idx, s.date, e.name, muscle, sets));
  });
  stmts.push(
    env.DB.prepare(
      `INSERT INTO dial_sessions (key, hash, date, start_local, tz_offset, duration_min, name, notes, program, program_version, version_name, slot, block_started, block_week, phase, phase_week, pr_count, exercises_n, sets_n, volume_lb, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET hash = excluded.hash, date = excluded.date, start_local = excluded.start_local, tz_offset = excluded.tz_offset, duration_min = excluded.duration_min, name = excluded.name, notes = excluded.notes,
         program = excluded.program, program_version = excluded.program_version, version_name = excluded.version_name, slot = excluded.slot, block_started = excluded.block_started, block_week = excluded.block_week,
         phase = excluded.phase, phase_week = excluded.phase_week, pr_count = excluded.pr_count, exercises_n = excluded.exercises_n, sets_n = excluded.sets_n, volume_lb = excluded.volume_lb, updated_at = excluded.updated_at`,
    ).bind(s.key, s.hash, s.date, s.start, s.tz_offset, s.duration_min, s.name, s.notes, s.program, s.program_version, s.version_name, s.slot, s.block_started, s.block_week, s.phase, s.phase_week, s.pr_count, s.exercises.length, counted, Math.round(volume * 10) / 10, now),
  );
  return stmts;
}
