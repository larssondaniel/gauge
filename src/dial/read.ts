/**
 * Readers for the Dial training log: the training columns of get_daily and
 * get_weekly, and the text of get_workouts, get_workout, get_exercise_history
 * and get_program. Weights are stored in lb and shown in Dial's display unit
 * unless a tool call asks otherwise.
 */
import type { Env } from "../env.js";
import { getState } from "../oura/sync.js";
import { addDays } from "../parsers/dates.js";
import type { DialPlan } from "../parsers/dial.js";
import { renderCsv, type Column, type Value } from "../mcp/format.js";

export type Unit = "lb" | "kg";
const KG_PER_LB = 0.45359237;

/** Dial's muscle groups, in the order the app lists them. */
export const MUSCLES = ["Quads", "Hamstrings", "Glutes", "Calves", "Chest", "Lats", "Upper Back", "Front Delts", "Side Delts", "Rear Delts", "Biceps", "Triceps", "Forearms", "Abs", "Lower Back"];

export function inUnit(lb: number | null | undefined, unit: Unit, dp: number): number | null {
  if (lb === null || lb === undefined) return null;
  const f = 10 ** dp;
  return Math.round((unit === "kg" ? lb * KG_PER_LB : lb) * f) / f;
}

export function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

export async function dialUnit(env: Env, asked?: Unit | undefined): Promise<Unit> {
  if (asked) return asked;
  return (await getState(env, "dial.unit")) === "kg" ? "kg" : "lb";
}

// --------------------------------------------------------------------- status

export interface DialSummary {
  sessions: number;
  first: string | null;
  last: string | null;
  sets: number;
  exercises: number;
  has_plan: boolean;
  unit: Unit;
  last_push: { at: string; app: string | null; manifest_n: number; need_n: number; deletes_held: number } | null;
  last_error: { at: string; error: string } | null;
}

export async function dialSummary(env: Env): Promise<DialSummary> {
  const [s, sets, ex, err] = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) AS n, MIN(date) AS first, MAX(date) AS last FROM dial_sessions"),
    env.DB.prepare("SELECT COUNT(*) AS n FROM dial_sets"),
    env.DB.prepare("SELECT COUNT(*) AS n FROM dial_exercises"),
    env.DB.prepare("SELECT received_at, error, (SELECT MAX(received_at) FROM dial_pushes WHERE ok = 1) AS last_ok FROM dial_pushes WHERE ok = 0 ORDER BY id DESC LIMIT 1"),
  ]);
  const row = (r: D1Result | undefined) => (r?.results?.[0] ?? {}) as Record<string, string | number | null>;
  const push = await getState(env, "dial.last_push");
  const e = row(err);
  // A failed push only matters while nothing has succeeded since.
  const failed = typeof e.received_at === "string" && (e.last_ok === null || e.last_ok === undefined || (e.last_ok as string) < e.received_at);
  return {
    sessions: Number(row(s).n ?? 0),
    first: (row(s).first as string | null) ?? null,
    last: (row(s).last as string | null) ?? null,
    sets: Number(row(sets).n ?? 0),
    exercises: Number(row(ex).n ?? 0),
    has_plan: (await getState(env, "dial.plan")) !== null,
    unit: await dialUnit(env),
    last_push: push ? (JSON.parse(push) as DialSummary["last_push"]) : null,
    last_error: failed ? { at: e.received_at as string, error: String(e.error ?? "") } : null,
  };
}

/** One line on freshness for the '#' notes of a table. */
export function dialNote(d: DialSummary): string {
  if (!d.last_push) return "dial: nothing received yet";
  const pending = d.last_push.need_n ? `; ${d.last_push.need_n} sessions still to arrive` : "";
  return `dial: ${d.sessions} sessions ${d.first ?? "none"}..${d.last ?? "none"}; last push ${d.last_push.at} UTC${pending}`;
}

// ---------------------------------------------------------------------- daily

export const DIAL_GROUPS: Record<string, string[]> = { training: ["train_session", "train_start", "train_min", "train_sets", "train_prs"] };
export const DIAL_DEFAULT_GROUPS = ["training"];

interface SessionRow {
  key: string; date: string; start_local: string; tz_offset: string | null; duration_min: number | null; name: string | null; notes: string | null;
  program: string | null; program_version: number | null; version_name: string | null; slot: number | null; block_started: string | null; block_week: number | null;
  phase: string | null; phase_week: number | null; pr_count: number | null; exercises_n: number; sets_n: number; volume_lb: number | null;
}

async function loadSessions(env: Env, start: string, end: string): Promise<SessionRow[]> {
  return (await env.DB.prepare("SELECT * FROM dial_sessions WHERE date BETWEEN ? AND ? ORDER BY start_local").bind(start, end).all<SessionRow>()).results;
}

export async function loadDialDays(env: Env, start: string, end: string): Promise<Map<string, Record<string, Value>>> {
  const out = new Map<string, Record<string, Value>>();
  for (const s of await loadSessions(env, start, end)) {
    const prev = out.get(s.date);
    if (!prev) {
      out.set(s.date, { train_session: s.name ?? "Workout", train_start: s.start_local.slice(11, 16), train_min: s.duration_min, train_sets: s.sets_n, train_prs: s.pr_count });
      continue;
    }
    prev.train_session = `${prev.train_session as string} + ${s.name ?? "Workout"}`;
    prev.train_min = add(prev.train_min as number | null, s.duration_min);
    prev.train_sets = add(prev.train_sets as number | null, s.sets_n);
    prev.train_prs = add(prev.train_prs as number | null, s.pr_count);
  }
  return out;
}

function add(a: number | null, b: number | null): number | null {
  return a === null && b === null ? null : (a ?? 0) + (b ?? 0);
}

export function dialRow(d: Record<string, Value> | undefined): Record<string, Value> {
  const r: Record<string, Value> = {};
  for (const col of DIAL_GROUPS.training!) r[col] = d?.[col] ?? null;
  return r;
}

// --------------------------------------------------------------------- weekly

export interface TrainingInput {
  sessions: { date: string; duration_min: number | null; sets_n: number }[];
  muscles: { date: string; muscle: string; effective_sets: number }[];
  /** Best e1RM per key lift per day, reaching back before the range so the first week has something to compare with. */
  lifts: { date: string; exercise: string; e1rm_lb: number }[];
  keyLifts: string[];
  /** First day Dial has any session for; weeks wholly before it stay empty instead of reading as zero. */
  coverageStart: string | null;
}

export function trainingColumns(keyLifts: string[], unit: Unit): string[] {
  return ["sessions_n", "train_min_total", "sets_n", ...MUSCLES.map((m) => `sets_${slug(m)}`), ...keyLifts.flatMap((l) => [`${slug(l)}_e1rm_${unit}`, `${slug(l)}_e1rm_chg_pct`])];
}

/**
 * Training columns per week. sets_n counts sets; sets_<muscle> are effective
 * (fractional) sets. A key lift's e1RM is the week's best; its change is
 * against the latest earlier week that has the lift.
 */
export function trainingWeeks(input: TrainingInput, weeks: Map<string, string[]>, weekOf: (date: string) => string, unit: Unit): Map<string, Record<string, Value>> {
  const bestByWeek = new Map<string, Map<string, number>>();
  for (const l of input.lifts) {
    const ws = weekOf(l.date);
    const m = bestByWeek.get(l.exercise) ?? new Map<string, number>();
    m.set(ws, Math.max(m.get(ws) ?? 0, l.e1rm_lb));
    bestByWeek.set(l.exercise, m);
  }
  const out = new Map<string, Record<string, Value>>();
  for (const [ws, days] of weeks) {
    const last = days[days.length - 1]!;
    const r: Record<string, Value> = {};
    if (input.coverageStart === null || last < input.coverageStart) {
      for (const c of trainingColumns(input.keyLifts, unit)) r[c] = null;
      out.set(ws, r);
      continue;
    }
    const inWeek = <T extends { date: string }>(rows: T[]) => rows.filter((x) => x.date >= days[0]! && x.date <= last);
    const sessions = inWeek(input.sessions);
    r.sessions_n = sessions.length;
    r.train_min_total = sessions.reduce((a, s) => a + (s.duration_min ?? 0), 0);
    r.sets_n = sessions.reduce((a, s) => a + s.sets_n, 0);
    const byMuscle = new Map<string, number>();
    for (const m of inWeek(input.muscles)) byMuscle.set(m.muscle, (byMuscle.get(m.muscle) ?? 0) + m.effective_sets);
    for (const m of MUSCLES) r[`sets_${slug(m)}`] = Math.round((byMuscle.get(m) ?? 0) * 10) / 10;
    for (const lift of input.keyLifts) {
      const byWeek = bestByWeek.get(lift);
      const now = byWeek?.get(ws) ?? null;
      let before: number | null = null;
      if (now !== null && byWeek) {
        const earlier = [...byWeek.keys()].filter((w) => w < ws).sort();
        const prev = earlier[earlier.length - 1];
        before = prev ? byWeek.get(prev)! : null;
      }
      r[`${slug(lift)}_e1rm_${unit}`] = inUnit(now, unit, 1);
      r[`${slug(lift)}_e1rm_chg_pct`] = now !== null && before ? Math.round(((now - before) / before) * 1000) / 10 : null;
    }
    out.set(ws, r);
  }
  return out;
}

const LIFT_LOOKBACK_DAYS = 84;

export async function loadTrainingInput(env: Env, start: string, end: string): Promise<TrainingInput> {
  const keyLifts = (await env.DB.prepare("SELECT name FROM dial_exercises WHERE key_lift IS NOT NULL ORDER BY key_lift").all<{ name: string }>()).results.map((r) => r.name);
  const [sessions, muscles, first] = await env.DB.batch([
    env.DB.prepare("SELECT date, duration_min, sets_n FROM dial_sessions WHERE date BETWEEN ? AND ?").bind(start, end),
    env.DB.prepare("SELECT date, muscle, SUM(effective_sets) AS effective_sets FROM dial_session_muscles WHERE date BETWEEN ? AND ? GROUP BY date, muscle").bind(start, end),
    env.DB.prepare("SELECT MIN(date) AS d FROM dial_sessions"),
  ]);
  let lifts: TrainingInput["lifts"] = [];
  if (keyLifts.length) {
    const marks = keyLifts.map(() => "?").join(", ");
    lifts = (await env.DB.prepare(`SELECT date, exercise, MAX(e1rm_lb) AS e1rm_lb FROM dial_sets WHERE e1rm_lb IS NOT NULL AND date BETWEEN ? AND ? AND exercise IN (${marks}) GROUP BY date, exercise`).bind(addDays(start, -LIFT_LOOKBACK_DAYS), end, ...keyLifts.slice(0, 90)).all<TrainingInput["lifts"][number]>()).results;
  }
  return {
    sessions: (sessions?.results ?? []) as TrainingInput["sessions"],
    muscles: (muscles?.results ?? []) as TrainingInput["muscles"],
    lifts,
    keyLifts,
    coverageStart: ((first?.results?.[0] as { d: string | null } | undefined)?.d) ?? null,
  };
}

// --------------------------------------------------------------- get_workouts

export async function workoutsList(env: Env, start: string, end: string, unit: Unit, notes: string[]): Promise<{ columns: Column[]; rows: Record<string, Value>[] }> {
  const rows = (await loadSessions(env, start, end)).map((s): Record<string, Value> => ({
    date: s.date, start: s.start_local.slice(11, 16), min: s.duration_min, name: s.name, program: s.program, version: s.program_version, slot: s.slot,
    block_week: s.block_week, phase: s.phase, phase_week: s.phase_week, exercises_n: s.exercises_n, sets_n: s.sets_n, [`volume_${unit}`]: inUnit(s.volume_lb, unit, 0), prs: s.pr_count, notes: s.notes,
  }));
  notes.push(`sessions ${start}..${end}: ${rows.length}. sets_n and volume count the sets Dial counts toward volume (warmups are not). slot = position in the program's rotation; block_week = week of the current run of the program.`);
  const columns: Column[] = ["date", "start", "min", "name", "program", "version", "slot", "block_week", "phase", "phase_week", "exercises_n", "sets_n", `volume_${unit}`, "prs", "notes"].map((n) => ({ name: n }));
  return { columns, rows };
}

// ---------------------------------------------------------------- get_workout

interface SetRow {
  session_key: string; set_idx: number; date: string; exercise: string; exercise_idx: number; n: number; weight_lb: number; reps: number; type: string;
  is_drop: number; is_partials: number; time_local: string | null; e1rm_lb: number | null; counted: number; pr: string | null;
}
interface ExerciseRow {
  session_key: string; idx: number; exercise: string; superset: string | null; planned_sets: number | null; planned_reps: string | null; planned_rpe: number | null; planned_rest_s: number | null; planned_note: string | null;
}

/** W, F or E for the effort state, then D for a drop portion and P for partials. */
export function flags(s: { type: string; is_drop: number; is_partials: number }): string {
  return `${s.type === "warmup" ? "W" : s.type === "failure" ? "F" : s.type === "excluded" ? "E" : ""}${s.is_drop ? "D" : ""}${s.is_partials ? "P" : ""}`;
}

function seconds(t: string | null): number | null {
  const m = t ? /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(t) : null;
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0) : null;
}

/**
 * Seconds between each set and the one logged before it, by the clock: in a
 * superset the sets alternate between exercises, so the listed order is not
 * the order performed. A session may run past midnight.
 */
export function restSeconds(times: (string | null)[], sessionStart: string | null): (number | null)[] {
  const start = seconds(sessionStart);
  const logged = times
    .map((t, i) => {
      const v = seconds(t);
      return v === null ? null : { i, at: start !== null && start - v > 43_200 ? v + 86_400 : v };
    })
    .filter((x): x is { i: number; at: number } => x !== null)
    .sort((a, b) => a.at - b.at || a.i - b.i);
  const out: (number | null)[] = times.map(() => null);
  for (let k = 1; k < logged.length; k++) out[logged[k]!.i] = logged[k]!.at - logged[k - 1]!.at;
  return out;
}

export async function workoutDetail(env: Env, date: string | undefined, unit: Unit, freshness: string): Promise<string> {
  const day = date ?? (await env.DB.prepare("SELECT MAX(date) AS d FROM dial_sessions").first<{ d: string | null }>())?.d ?? null;
  if (!day) return `# ${freshness}\n# no Dial sessions stored`;
  const sessions = await loadSessions(env, day, day);
  if (!sessions.length) {
    const near = await env.DB.prepare("SELECT (SELECT MAX(date) FROM dial_sessions WHERE date < ?) AS before, (SELECT MIN(date) FROM dial_sessions WHERE date > ?) AS after").bind(day, day).first<{ before: string | null; after: string | null }>();
    return `# ${freshness}\n# no Dial session on ${day}; nearest: ${near?.before ?? "none"} before, ${near?.after ?? "none"} after`;
  }
  const blocks: string[] = [`# ${freshness}`];
  for (const s of sessions) {
    const [setsRes, exRes, muscleRes] = await env.DB.batch([
      env.DB.prepare("SELECT * FROM dial_sets WHERE session_key = ? ORDER BY set_idx").bind(s.key),
      env.DB.prepare("SELECT * FROM dial_session_exercises WHERE session_key = ? ORDER BY idx").bind(s.key),
      env.DB.prepare("SELECT muscle, SUM(effective_sets) AS effective_sets FROM dial_session_muscles WHERE session_key = ? GROUP BY muscle ORDER BY effective_sets DESC").bind(s.key),
    ]);
    const sets = (setsRes?.results ?? []) as SetRow[];
    const exercises = (exRes?.results ?? []) as ExerciseRow[];
    const superset = new Map(exercises.map((e) => [e.idx, e.superset]));

    const head = [`session: ${s.name ?? "Workout"}, ${s.date} ${s.start_local.slice(11, 16)}${s.tz_offset ? ` (UTC${s.tz_offset})` : ""}${s.duration_min !== null ? `, ${s.duration_min} min` : ""}`];
    if (s.program) head.push(`program: ${s.program}${s.program_version !== null ? ` v${s.program_version}` : ""}${s.version_name ? ` "${s.version_name}"` : ""}${s.slot !== null ? `, slot ${s.slot}` : ""}${s.block_week !== null ? `; block week ${s.block_week}${s.block_started ? ` (block started ${s.block_started})` : ""}` : ""}`);
    else head.push("program: none (a session outside the program)");
    if (s.phase) head.push(`phase: ${s.phase}${s.phase_week !== null ? `, week ${s.phase_week}` : ""}`);
    head.push(`counted sets: ${s.sets_n}; volume: ${inUnit(s.volume_lb, unit, 0)} ${unit}; records: ${s.pr_count ?? "unknown"}`);
    if (s.notes) head.push(`notes: ${s.notes.replace(/\s*\n\s*/g, " / ")}`);
    head.push("flags: W warmup, F to failure, E excluded, D drop portion, P partials after the full reps. rest_s = seconds since the previous set was logged, by the clock (sets of a superset alternate). e1rm = Dial's effort-adjusted estimate (empty when the set is not a strength sample). counted = counts toward volume.");

    const rest = restSeconds(sets.map((x) => x.time_local), s.start_local.slice(11, 16));
    const setRows = sets.map((x, i): Record<string, Value> => {
      return { exercise: x.exercise, superset: superset.get(x.exercise_idx) ?? null, set: x.n, [`weight_${unit}`]: inUnit(x.weight_lb, unit, 2), reps: x.reps, flags: flags(x) || null, time: x.time_local?.slice(0, 5) ?? null, rest_s: rest[i] ?? null, [`e1rm_${unit}`]: inUnit(x.e1rm_lb, unit, 1), counted: x.counted === 1, pr: x.pr };
    });
    blocks.push(renderCsv(head, ["exercise", "superset", "set", `weight_${unit}`, "reps", "flags", "time", "rest_s", `e1rm_${unit}`, "counted", "pr"].map((n) => ({ name: n })), setRows));

    const planRows = exercises.map((e): Record<string, Value> => {
      const mine = sets.filter((x) => x.exercise_idx === e.idx && x.counted === 1);
      return { exercise: e.exercise, planned_sets: e.planned_sets, done_sets: mine.length, planned_reps: e.planned_reps, done_reps: mine.map((x) => x.reps).join(" ") || null, planned_rpe: e.planned_rpe, planned_rest_s: e.planned_rest_s, note: e.planned_note };
    });
    blocks.push(renderCsv(["plan and result per exercise: planned = the template's working sets as written when the session was logged (empty for exercises added on the day or sessions without a template); done = counted sets"], ["exercise", "planned_sets", "done_sets", "planned_reps", "done_reps", "planned_rpe", "planned_rest_s", "note"].map((n) => ({ name: n })), planRows));

    const muscleRows = ((muscleRes?.results ?? []) as { muscle: string; effective_sets: number }[]).map((m): Record<string, Value> => ({ muscle: m.muscle, effective_sets: Math.round(m.effective_sets * 10) / 10 }));
    blocks.push(renderCsv(["effective sets per muscle this session (fractional: an exercise gives part of a set to the muscles it works indirectly)"], [{ name: "muscle" }, { name: "effective_sets" }], muscleRows));
  }
  return blocks.join("\n\n");
}

// ------------------------------------------------------- get_exercise_history

/** Exact name first (case-insensitive), else every name containing all the words asked for. */
export function matchExercise(names: string[], asked: string): string[] {
  const q = asked.trim().toLowerCase();
  const exact = names.filter((n) => n.toLowerCase() === q);
  if (exact.length) return exact;
  const words = q.split(/\s+/).filter(Boolean);
  return names.filter((n) => words.every((w) => n.toLowerCase().includes(w)));
}

export async function exerciseHistory(env: Env, asked: string, start: string, end: string, includeSets: boolean, unit: Unit, freshness: string): Promise<string> {
  const names = (await env.DB.prepare("SELECT exercise AS name FROM dial_sets GROUP BY exercise ORDER BY COUNT(*) DESC").all<{ name: string }>()).results.map((r) => r.name);
  const hits = matchExercise(names, asked);
  if (hits.length === 0) {
    const first = asked.trim().toLowerCase().split(/\s+/)[0] ?? "";
    const close = names.filter((n) => first && n.toLowerCase().includes(first)).slice(0, 20);
    return `# ${freshness}\n# no logged exercise matches "${asked}"${close.length ? `; similar: ${close.join(" | ")}` : `; ${names.length} exercises on file (the query tool can list them: SELECT DISTINCT exercise FROM dial_sets)`}`;
  }
  if (hits.length > 1) return `# ${freshness}\n# "${asked}" matches ${hits.length} exercises; ask again with one of: ${hits.slice(0, 30).join(" | ")}`;
  const name = hits[0]!;

  const [setsRes, exRes, sessRes, metaRes] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM dial_sets WHERE exercise = ? AND date BETWEEN ? AND ? ORDER BY date, session_key, set_idx").bind(name, start, end),
    env.DB.prepare("SELECT session_key, planned_sets, planned_reps, planned_rpe FROM dial_session_exercises WHERE exercise = ? AND date BETWEEN ? AND ?").bind(name, start, end),
    env.DB.prepare("SELECT key, name, phase, block_week FROM dial_sessions WHERE date BETWEEN ? AND ?").bind(start, end),
    env.DB.prepare("SELECT primary_muscle, muscles, notes, key_lift FROM dial_exercises WHERE name = ?").bind(name),
  ]);
  const sets = (setsRes?.results ?? []) as SetRow[];
  const planned = new Map(((exRes?.results ?? []) as { session_key: string; planned_sets: number | null; planned_reps: string | null; planned_rpe: number | null }[]).map((r) => [r.session_key, r]));
  const sessions = new Map(((sessRes?.results ?? []) as { key: string; name: string | null; phase: string | null; block_week: number | null }[]).map((r) => [r.key, r]));
  const meta = metaRes?.results?.[0] as { primary_muscle: string | null; muscles: string; notes: string | null; key_lift: number | null } | undefined;

  const notes = [freshness, `exercise: ${name}${meta?.key_lift ? " (key lift)" : ""}; ${start}..${end}`];
  if (meta) {
    const contrib = Object.entries(JSON.parse(meta.muscles) as Record<string, number>).sort((a, b) => b[1] - a[1]).map(([m, v]) => `${m} ${v}`).join(", ");
    if (contrib) notes.push(`a set counts toward: ${contrib}`);
    if (meta.notes) notes.push(`exercise notes: ${meta.notes.replace(/\s*\n\s*/g, " / ")}`);
  }
  notes.push("one row per session. top set = the set with the highest e1rm (Dial's effort-adjusted estimate: Epley, an untagged working set gets one rep of credit, a set to failure none; warmups, excluded sets and drop portions give no estimate). e1rm_chg_pct is against the previous row. done = counted sets as weight x reps.");

  const bySession = new Map<string, SetRow[]>();
  for (const s of sets) bySession.set(s.session_key, [...(bySession.get(s.session_key) ?? []), s]);
  let prev: number | null = null;
  const rows: Record<string, Value>[] = [];
  for (const [key, list] of bySession) {
    const counted = list.filter((s) => s.counted === 1);
    const samples = list.filter((s) => s.e1rm_lb !== null);
    const top = samples.length ? samples.reduce((a, b) => (b.e1rm_lb! > a.e1rm_lb! ? b : a)) : counted.length ? counted.reduce((a, b) => (b.weight_lb > a.weight_lb ? b : a)) : null;
    const e1rm = top?.e1rm_lb ?? null;
    const plan = planned.get(key);
    const sess = sessions.get(key);
    rows.push({
      date: list[0]!.date, session: sess?.name ?? null, phase: sess?.phase ?? null, block_week: sess?.block_week ?? null, sets_n: counted.length,
      [`top_weight_${unit}`]: inUnit(top?.weight_lb, unit, 2), top_reps: top?.reps ?? null, top_flags: top ? flags(top) || null : null,
      [`e1rm_${unit}`]: inUnit(e1rm, unit, 1), e1rm_chg_pct: e1rm !== null && prev ? Math.round(((e1rm - prev) / prev) * 1000) / 10 : null,
      done: counted.map((s) => `${inUnit(s.weight_lb, unit, 2)}x${s.reps}${flags(s)}`).join(" ") || null,
      [`volume_${unit}`]: inUnit(counted.reduce((a, s) => a + s.weight_lb * s.reps, 0), unit, 0),
      planned_sets: plan?.planned_sets ?? null, planned_reps: plan?.planned_reps ?? null, planned_rpe: plan?.planned_rpe ?? null,
      pr: [...new Set(list.map((s) => s.pr).filter((x): x is string => !!x))].join(", ") || null,
    });
    if (e1rm !== null) prev = e1rm;
  }
  const columns: Column[] = ["date", "session", "phase", "block_week", "sets_n", `top_weight_${unit}`, "top_reps", "top_flags", `e1rm_${unit}`, "e1rm_chg_pct", "done", `volume_${unit}`, "planned_sets", "planned_reps", "planned_rpe", "pr"].map((n) => ({ name: n }));
  let out = renderCsv(notes, columns, rows);
  if (includeSets) {
    const cap = 600;
    const setRows = sets.slice(-cap).map((x): Record<string, Value> => ({ date: x.date, set: x.n, [`weight_${unit}`]: inUnit(x.weight_lb, unit, 2), reps: x.reps, flags: flags(x) || null, time: x.time_local?.slice(0, 5) ?? null, [`e1rm_${unit}`]: inUnit(x.e1rm_lb, unit, 1), counted: x.counted === 1, pr: x.pr }));
    out += `\n\n${renderCsv([`every set${sets.length > cap ? ` (latest ${cap} of ${sets.length}; narrow the range for earlier ones)` : ""}, warmups included`], ["date", "set", `weight_${unit}`, "reps", "flags", "time", `e1rm_${unit}`, "counted", "pr"].map((n) => ({ name: n })), setRows)}`;
  }
  return out;
}

// ---------------------------------------------------------------- get_program

export async function programText(env: Env, freshness: string): Promise<string> {
  const raw = await getState(env, "dial.plan");
  if (!raw) return `# ${freshness}\n# no program received from Dial yet`;
  const plan = JSON.parse(raw) as DialPlan;
  const blocks: string[] = [];
  const p = plan.program;
  const head = [freshness];
  if (!p) {
    head.push("no active program in Dial");
    blocks.push(head.map((l) => `# ${l}`).join("\n"));
  } else {
    head.push(`program: ${p.name}${p.mode ? ` (${p.mode})` : ""}${p.version !== null ? `, version ${p.version}` : ""}${p.version_name ? ` "${p.version_name}"` : ""}${p.activated ? `, active since ${p.activated}` : ""}${p.sessions_per_week !== null ? `, ${p.sessions_per_week} sessions a week stated` : ""}`);
    const next = p.next_slot !== null ? p.slots[p.next_slot - 1] : undefined;
    head.push(`rotation: ${p.slots.map((s, i) => `${i + 1} ${s.rest ? "Rest" : (s.template ?? "Workout")}`).join(" > ")}`);
    if (p.next_slot !== null) head.push(`next up: slot ${p.next_slot} of ${p.slots.length}${next ? ` (${next.rest ? "Rest" : (next.template ?? "Workout")})` : ""}`);
    if (p.weekly_sets) {
      const designed = MUSCLES.filter((m) => p.weekly_sets![m] !== undefined).map((m) => `${m} ${Math.round(p.weekly_sets![m]! * 10) / 10}`);
      if (designed.length) head.push(`designed effective sets a week: ${designed.join(", ")}`);
    }
    head.push("sets = working sets as written; warmup_sets are extra. One row per exercise, in order; rest days have no rows.");
    const rows: Record<string, Value>[] = [];
    p.slots.forEach((s, i) => {
      for (const e of s.exercises) rows.push({ slot: i + 1, workout: s.template, exercise: e.name, superset: e.superset, sets: e.sets, warmup_sets: e.warmup_sets, reps: e.reps, rpe: e.rpe, rest_s: e.rest_s, note: e.note });
    });
    blocks.push(renderCsv(head, ["slot", "workout", "exercise", "superset", "sets", "warmup_sets", "reps", "rpe", "rest_s", "note"].map((n) => ({ name: n })), rows));

    const inProgram = [...new Set(p.slots.flatMap((s) => s.exercises.map((e) => e.name)))];
    if (inProgram.length) {
      const lib = (await env.DB.prepare("SELECT name, notes, key_lift FROM dial_exercises WHERE notes IS NOT NULL OR key_lift IS NOT NULL").all<{ name: string; notes: string | null; key_lift: number | null }>()).results;
      const keyLifts = lib.filter((e) => e.key_lift !== null).sort((a, b) => a.key_lift! - b.key_lift!).map((e) => e.name);
      const noteRows = lib.filter((e) => e.notes && inProgram.includes(e.name)).map((e): Record<string, Value> => ({ exercise: e.name, notes: e.notes }));
      blocks.push(renderCsv([`key lifts: ${keyLifts.join(", ") || "none chosen"}`, "exercise notes (the lifter's own, for exercises in the program)"], [{ name: "exercise" }, { name: "notes" }], noteRows));
    }
  }
  if (plan.phases.length) blocks.push(renderCsv(["phases (the lifter's named stretches; an empty end = running now)"], ["kind", "started", "ended", "note"].map((n) => ({ name: n })), plan.phases.map((x) => ({ ...x }))));
  if (plan.blocks.length) blocks.push(renderCsv(["blocks (each run of a program; an empty end = running now)"], ["program", "started", "ended", "version_start", "version_end"].map((n) => ({ name: n })), plan.blocks.map((x) => ({ ...x }))));
  if (plan.versions.length) blocks.push(renderCsv(["versions of the active program (frozen = the first session ran on it)"], ["n", "name", "opened", "frozen"].map((n) => ({ name: n })), plan.versions.map((x) => ({ ...x }))));
  return blocks.join("\n\n");
}
