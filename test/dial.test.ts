import { describe, expect, it } from "vitest";
import { DialPayloadError, MAX_SESSIONS_PER_PUSH, parseDialPush, reconcile } from "../src/parsers/dial.js";
import { dialNote, dialSummary, flags, matchExercise, restSeconds, trainingWeeks, type TrainingInput } from "../src/dial/read.js";
import { ingestDial } from "../src/dial/ingest.js";
import { previewTool } from "../src/mcp/server.js";
import { weekStartOf } from "../src/mcp/tools2.js";
import { testEnv } from "./helpers/d1.js";
import { legSession, push, pushSession, sampleSessions } from "./helpers/dial-sample.js";

describe("dial payload", () => {
  it("accepts a full push and fills the optional fields", () => {
    const all = sampleSessions();
    const p = parseDialPush(push(all, { send: all, plan: true, exercises: true }));
    expect(p.manifest).toHaveLength(6);
    expect(p.sessions[0]!.exercises[0]!.sets[0]).toMatchObject({ type: "warmup", counted: false, e1rm_lb: null, drop: false, partials: false, pr: null });
    expect(p.sessions[0]!.exercises[2]!.planned).toBeNull();
    expect(p.plan?.program?.slots[1]).toEqual({ rest: true, template: null, exercises: [] });
    expect(p.exercises?.[2]!.key_lift).toBeNull();
  });
  it("accepts a manifest on its own", () => {
    const p = parseDialPush(push(sampleSessions()));
    expect(p.sessions).toEqual([]);
    expect(p.plan).toBeNull();
    expect(p.exercises).toBeNull();
  });
  it("names the field that is wrong", () => {
    const all = sampleSessions();
    const bad = (change: (s: Record<string, any>) => void) => {
      const s = structuredClone(all[0]!) as Record<string, any>;
      change(s);
      return () => parseDialPush(push(all, { send: [s] }));
    };
    expect(bad((s) => (s.exercises[0].sets[1].type = "amrap"))).toThrow(/sessions\[0\]\.exercises\[0\]\.sets\[1\]\.type/);
    expect(bad((s) => delete s.exercises[0].sets[1].counted)).toThrow(/counted/);
    expect(bad((s) => (s.hash = "other"))).toThrow(/different hash/);
    expect(bad((s) => (s.key = "2020-01-01T00:00:00Z"))).toThrow(/not in the manifest/);
    expect(bad((s) => (s.phase = "recomp"))).toThrow(/phase/);
    expect(() => parseDialPush({ ...push(all), schema: 2 })).toThrow(DialPayloadError);
    expect(() => parseDialPush({ ...push(all), manifest: [...(push(all).manifest as unknown[]), { key: all[0]!.key, hash: "x" }] })).toThrow(/twice/);
    const many = Array.from({ length: MAX_SESSIONS_PER_PUSH + 1 }, (_, i) => pushSession(`2025-01-${String(i + 1).padStart(2, "0")}`, 0));
    expect(() => parseDialPush(push(many, { send: many }))).toThrow(/limit/);
  });
});

describe("reconcile", () => {
  const manifest = [{ key: "a", hash: "1" }, { key: "b", hash: "2" }, { key: "c", hash: "3" }];
  it("asks for sessions that are missing or changed and lists the ones that went away", () => {
    const r = reconcile(manifest, new Map([["a", "1"], ["b", "old"], ["z", "9"]]), false);
    expect(r).toEqual({ need: ["b", "c"], gone: ["z"], held: false });
  });
  it("holds back a manifest that would remove most of what is stored", () => {
    const stored = new Map(Array.from({ length: 40 }, (_, i) => [`k${i}`, "h"]));
    expect(reconcile([], stored, false).held).toBe(true);
    expect(reconcile([], stored, true).held).toBe(false);
    const fewer = [...stored.keys()].slice(10).map((key) => ({ key, hash: "h" }));
    expect(reconcile(fewer, stored, false)).toMatchObject({ need: [], held: false });
    expect(reconcile(fewer.slice(1), stored, false).held).toBe(true);
  });
});

describe("training weeks", () => {
  const weekOf = (d: string) => weekStartOf(d, "monday");
  const weeks = new Map([["2026-11-30", ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]], ["2026-12-07", ["2026-12-07", "2026-12-08"]]]);
  const input: TrainingInput = {
    sessions: [{ date: "2026-11-30", duration_min: 70, sets_n: 8 }, { date: "2026-12-03", duration_min: null, sets_n: 3 }],
    muscles: [{ date: "2026-11-30", muscle: "Chest", effective_sets: 5 }, { date: "2026-12-03", muscle: "Chest", effective_sets: 0.5 }, { date: "2026-12-03", muscle: "Quads", effective_sets: 3 }],
    lifts: [{ date: "2026-11-09", exercise: "Bench Press", e1rm_lb: 250 }, { date: "2026-11-30", exercise: "Bench Press", e1rm_lb: 260 }, { date: "2026-12-02", exercise: "Bench Press", e1rm_lb: 255 }],
    keyLifts: ["Bench Press", "Squat"],
    coverageStart: "2026-11-09",
  };
  it("sums the week and compares a lift with the latest earlier week that has it", () => {
    const w = trainingWeeks(input, weeks, weekOf, "lb");
    expect(w.get("2026-11-30")).toMatchObject({ sessions_n: 2, train_min_total: 70, sets_n: 11, sets_chest: 5.5, sets_quads: 3, sets_calves: 0, bench_press_e1rm_lb: 260, bench_press_e1rm_chg_pct: 4, squat_e1rm_lb: null, squat_e1rm_chg_pct: null });
    expect(w.get("2026-12-07")).toMatchObject({ sessions_n: 0, sets_n: 0, sets_chest: 0, bench_press_e1rm_lb: null, bench_press_e1rm_chg_pct: null });
  });
  it("leaves weeks before Dial's first session empty and converts to kg", () => {
    const w = trainingWeeks({ ...input, coverageStart: "2026-12-07" }, weeks, weekOf, "kg");
    expect(w.get("2026-11-30")).toMatchObject({ sessions_n: null, sets_chest: null });
    expect(trainingWeeks(input, weeks, weekOf, "kg").get("2026-11-30")!.bench_press_e1rm_kg).toBe(117.9);
  });
});

describe("small readers", () => {
  it("builds set flags", () => {
    expect(flags({ type: "working", is_drop: 0, is_partials: 0 })).toBe("");
    expect(flags({ type: "failure", is_drop: 1, is_partials: 1 })).toBe("FDP");
    expect(flags({ type: "excluded", is_drop: 0, is_partials: 0 })).toBe("E");
  });
  it("measures rest by the clock, through supersets and past midnight", () => {
    expect(restSeconds(["18:05:00", "18:09:00", null, "18:12:30"], "18:02")).toEqual([null, 240, null, 210]);
    // Two exercises alternating: A1, A2 listed before B1, B2.
    expect(restSeconds(["18:21:00", "18:24:00", "18:22:10", "18:25:30"], "18:02")).toEqual([null, 110, 70, 90]);
    expect(restSeconds(["23:59:30", "00:01:00"], "23:10")).toEqual([null, 90]);
  });
  it("prefers an exact exercise name over partial matches", () => {
    const names = ["Bench Press", "Incline Dumbbell Bench Press", "Squat"];
    expect(matchExercise(names, "bench press")).toEqual(["Bench Press"]);
    expect(matchExercise(names, "bench")).toEqual(["Bench Press", "Incline Dumbbell Bench Press"]);
    expect(matchExercise(names, "incline press")).toEqual(["Incline Dumbbell Bench Press"]);
    expect(matchExercise(names, "deadlift")).toEqual([]);
  });
});

describe("dial ingest and tools on the real schema", () => {
  const all = sampleSessions();

  it("asks for everything from a bare manifest, then for nothing once it has arrived", async () => {
    const env = testEnv();
    const first = await ingestDial(env, push(all));
    expect(first).toMatchObject({ stored: 0, written: 0, need_plan: true, need_exercises: true, max_sessions: MAX_SESSIONS_PER_PUSH });
    expect(first.need_sessions).toEqual(all.map((s) => s.key));
    const second = await ingestDial(env, push(all, { send: all, plan: true, exercises: true }));
    expect(second).toMatchObject({ stored: 6, written: 6, need_sessions: [], need_plan: false, need_exercises: false, deleted: 0 });
    const third = await ingestDial(env, push(all));
    expect(third).toMatchObject({ stored: 6, written: 0, need_sessions: [], need_plan: false, need_exercises: false });
    const changedPlan = await ingestDial(env, push(all, { extra: { plan_hash: "plan-2" } }));
    expect(changedPlan.need_plan).toBe(true);
  });

  it("rewrites an edited session whole and keeps the plan it first had", async () => {
    const env = testEnv();
    await ingestDial(env, push(all, { send: all, plan: true, exercises: true }));
    const edited = structuredClone(all[0]!) as Record<string, any>;
    edited.hash = "push-edited";
    edited.exercises[0].planned = { sets: 4, reps: "3-5", rpe: 9, rest_s: 240 };
    edited.exercises[0].sets.pop();
    edited.exercises.pop();
    const list = [edited, ...all.slice(1)];
    const stale = await ingestDial(env, push(list));
    expect(stale.need_sessions).toEqual([edited.key]);
    const r = await ingestDial(env, push(list, { send: [edited] }));
    expect(r).toMatchObject({ written: 1, stored: 6, need_sessions: [] });
    const out = await previewTool(env, "query", { sql: `SELECT s.sets_n, s.exercises_n, e.planned_sets, e.planned_reps, (SELECT COUNT(*) FROM dial_sets WHERE session_key = s.key) AS rows_n FROM dial_sessions s JOIN dial_session_exercises e ON e.session_key = s.key AND e.idx = 1 WHERE s.key = '${edited.key}'` });
    expect(out.split("\n").pop()).toBe("5,2,3,6-8,6");
  });

  it("removes sessions the phone no longer lists, unless that would remove most of them", async () => {
    const env = testEnv();
    await ingestDial(env, push(all, { send: all }));
    const one = await ingestDial(env, push(all.slice(1)));
    expect(one).toMatchObject({ deleted: 1, stored: 5, deletes_held: 0 });
    expect(await previewTool(env, "query", { sql: `SELECT COUNT(*) AS n FROM dial_sets WHERE session_key = '${all[0]!.key}'` })).toMatch(/\n0$/);

    const more = Array.from({ length: 10 }, (_, i) => legSession(`2026-10-${String(i + 1).padStart(2, "0")}`, 0));
    await ingestDial(env, push([...all.slice(1), ...more], { send: more }));
    const held = await ingestDial(env, push(all.slice(1, 3)));
    expect(held).toMatchObject({ deleted: 0, stored: 15, deletes_held: 13 });
    expect(held.message).toMatch(/held back/);
    const forced = await ingestDial(env, push(all.slice(1, 3), { extra: { force_deletes: true } }));
    expect(forced).toMatchObject({ deleted: 13, stored: 2, deletes_held: 0 });
  });

  it("logs a rejected push and stores nothing from it", async () => {
    const env = testEnv();
    await expect(ingestDial(env, { schema: 1 })).rejects.toThrow(DialPayloadError);
    expect(await previewTool(env, "query", { sql: "SELECT ok, error FROM dial_pushes" })).toMatch(/\n0,"unit must be/);
    const failed = await dialSummary(env);
    expect(failed).toMatchObject({ sessions: 0, last_push: null, has_plan: false });
    expect(failed.last_error?.error).toMatch(/unit must be/);
    expect(dialNote(failed)).toBe("dial: nothing received yet");

    const kg = push(all, { send: all.slice(0, 2), extra: { unit: "kg" } });
    await ingestDial(env, kg);
    const ok = await dialSummary(env);
    expect(ok).toMatchObject({ sessions: 2, first: "2026-11-23", last: "2026-11-30", sets: 20, unit: "kg", last_error: null });
    expect(ok.last_push).toMatchObject({ app: "1.2.0 (46)", manifest_n: 6, need_n: 4, deletes_held: 0 });
    expect(dialNote(ok)).toMatch(/^dial: 2 sessions 2026-11-23\.\.2026-11-30; last push .* UTC; 4 sessions still to arrive$/);
    expect(await previewTool(env, "get_workouts", { start: "2026-11-23", end: "2026-11-23" })).toContain("volume_kg");
  });

  it("answers the weekly, session, exercise and program questions", async () => {
    const env = testEnv();
    await ingestDial(env, push(all, { send: all, plan: true, exercises: true }));

    const weekly = await previewTool(env, "get_weekly", { start: "2026-11-16", end: "2026-12-13", sources: "dial" });
    const lines = weekly.split("\n").filter((l) => !l.startsWith("#"));
    const header = lines[0]!.split(",");
    const row = (i: number) => Object.fromEntries(lines[i]!.split(",").map((v, j) => [header[j]!, v]));
    expect(header.slice(0, 5)).toEqual(["week_start", "days_n", "sessions_n", "train_min_total", "sets_n"]);
    expect(row(1)).toMatchObject({ week_start: "2026-11-16", sessions_n: "", sets_chest: "" });
    expect(row(2)).toMatchObject({ week_start: "2026-11-23", sessions_n: "2", train_min_total: "130", sets_n: "11", sets_chest: "5", sets_triceps: "2.5", sets_side_delts: "2", sets_quads: "3", sets_calves: "0", bench_press_e1rm_lb: "260", bench_press_e1rm_chg_pct: "", squat_e1rm_lb: "330" });
    expect(row(3)).toMatchObject({ week_start: "2026-11-30", bench_press_e1rm_lb: "266.5", bench_press_e1rm_chg_pct: "2.5", squat_e1rm_chg_pct: "3.6" });
    expect(row(4)).toMatchObject({ week_start: "2026-12-07", bench_press_e1rm_lb: "273", bench_press_e1rm_chg_pct: "2.4" });

    const daily = await previewTool(env, "get_daily", { start: "2026-11-23", end: "2026-11-24", sources: "dial" });
    expect(daily).toContain("date,train_session,train_start,train_min,train_sets,train_prs");
    expect(daily).toContain("2026-11-23,Push A,18:02,70,8,0\n2026-11-24,,,,,");

    const list = await previewTool(env, "get_workouts", { start: "2026-11-23", end: "2026-11-29" });
    expect(list).toContain("2026-11-23,18:02,70,Push A,Upper Lower,2,1,3,cut,5,3,8,6505,0,");
    expect(list).toContain("2026-11-26,07:30,60,Legs A");

    const workout = await previewTool(env, "get_workout", { date: "2026-11-23" });
    expect(workout).toContain('# program: Upper Lower v2 "More chest", slot 1; block week 3 (block started 2026-11-02)');
    expect(workout).toContain("# notes: Shoulder felt tight / on the first set");
    expect(workout).toContain("Bench Press,,1,135,8,W,18:05,,,0,");
    expect(workout).toContain("Bench Press,,2,200,8,,18:09,240,260,1,");
    expect(workout).toContain("Bench Press,,4,200,6,F,18:16,210,240,1,");
    expect(workout).toContain("Incline Dumbbell Bench Press,A,1,60,12,,18:21,300,86,1,");
    expect(workout).toContain("Incline Dumbbell Bench Press,A,3,45,9,D,18:24,40,");
    expect(workout).toContain("Lateral Raise,A,1,20,15,,18:22,70,");
    expect(workout).toContain("Lateral Raise,A,3,20,5,E,18:27,");
    expect(workout).toContain("Bench Press,3,3,6-8,8 7 6,8,180,Pause the first rep");
    expect(workout).toContain("Lateral Raise,,2,,15 14,,,");
    expect(workout).toContain("Chest,5\n");
    expect(await previewTool(env, "get_workout", {})).toContain("session: Legs A, 2026-12-10 07:30");
    expect(await previewTool(env, "get_workout", { date: "2026-11-24" })).toContain("no Dial session on 2026-11-24; nearest: 2026-11-23 before, 2026-11-26 after");
    expect(await previewTool(env, "get_workout", { date: "2026-11-23", unit: "kg" })).toContain("Bench Press,,2,90.72,8,,18:09,240,117.9,1,");

    const history = await previewTool(env, "get_exercise_history", { exercise: "bench press", start: "2026-11-01", end: "2026-12-13" });
    expect(history).toContain("# exercise: Bench Press (key lift)");
    expect(history).toContain("# a set counts toward: Chest 1, Triceps 0.5, Front Delts 0.5");
    expect(history).toContain("# exercise notes: Grip one finger inside the ring");
    expect(history).toContain("2026-11-23,Push A,cut,3,3,200,8,,260,,200x8 200x7 200x6F,4200,3,6-8,8,");
    expect(history).toContain("2026-12-07,Push A,cut,5,3,210,8,,273,2.4,210x8 210x7 210x6F,4410,3,6-8,8,e1RM");
    expect(await previewTool(env, "get_exercise_history", { exercise: "bench" })).toContain('"bench" matches 2 exercises; ask again with one of: Bench Press | Incline Dumbbell Bench Press');
    expect(await previewTool(env, "get_exercise_history", { exercise: "deadlift" })).toContain('no logged exercise matches "deadlift"');
    const withSets = await previewTool(env, "get_exercise_history", { exercise: "Squat", start: "2026-11-26", end: "2026-11-26", include_sets: true });
    expect(withSets).toContain("2026-11-26,1,275,5,,07:40,330,1,");

    const program = await previewTool(env, "get_program", {});
    expect(program).toContain('# program: Upper Lower (rotation), version 2 "More chest", active since 2026-11-02');
    expect(program).toContain("# rotation: 1 Push A > 2 Rest > 3 Legs A > 4 Rest");
    expect(program).toContain("# next up: slot 1 of 4 (Push A)");
    expect(program).toContain("# designed effective sets a week: Quads 5.3, Chest 8.8");
    expect(program).toContain("1,Push A,Bench Press,,3,1,6-8,8,180,Pause the first rep");
    expect(program).toContain("3,Legs A,Squat,,3,,5,8,240,");
    expect(program).toContain("# key lifts: Bench Press, Squat");
    expect(program).toContain("Lateral Raise,Lean forward a little");
    expect(program).toContain("cut,2026-10-19,,Down to 180");
    expect(program).toContain("Upper Lower,2026-11-02,,1,2");

    const sql = await previewTool(env, "query", { sql: "SELECT muscle, ROUND(SUM(effective_sets), 1) AS sets FROM dial_session_muscles WHERE date BETWEEN '2026-11-23' AND '2026-11-29' GROUP BY muscle ORDER BY sets DESC LIMIT 2" });
    expect(sql).toContain("Chest,5\nQuads,3");
  });
});
