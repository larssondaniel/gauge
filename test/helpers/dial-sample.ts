/** A synthetic Dial push: three weeks of a two-day rotation. No real training data. */

type Obj = Record<string, unknown>;

function set(weight_lb: number, reps: number, time: string, extra: Obj = {}): Obj {
  const type = (extra.type as string | undefined) ?? "working";
  const counted = type !== "warmup" && type !== "excluded";
  const sample = counted && extra.drop !== true;
  const credit = type === "failure" ? 0 : 1;
  return { weight_lb, reps, type, time, counted, e1rm_lb: sample ? Math.round(weight_lb * (1 + (reps + credit) / 30) * 10) / 10 : null, ...extra };
}

export function pushSession(date: string, n: number): Obj {
  const push = {
    key: `${date}T17:02:11.000Z`,
    hash: `push-${date}-1`,
    date,
    start: `${date}T18:02`,
    tz_offset: "+01:00",
    duration_min: 70 + n,
    name: "Push A",
    notes: n === 0 ? "Shoulder felt tight\non the first set" : null,
    program: "Upper Lower",
    program_version: 2,
    version_name: "More chest",
    slot: 1,
    block_started: "2026-11-02",
    block_week: 3 + n,
    phase: "cut",
    phase_week: 5 + n,
    pr_count: n === 2 ? 1 : 0,
    exercises: [
      {
        name: "Bench Press",
        superset: null,
        planned: { sets: 3, reps: "6-8", rpe: 8, rest_s: 180, note: "Pause the first rep" },
        muscles: { Chest: 3, Triceps: 1.5, "Front Delts": 1.5 },
        sets: [
          set(135, 8, "18:05:00", { type: "warmup" }),
          set(200 + 5 * n, 8, "18:09:00"),
          set(200 + 5 * n, 7, "18:12:30", n === 2 ? { pr: "e1RM" } : {}),
          set(200 + 5 * n, 6, "18:16:00", { type: "failure" }),
        ],
      },
      {
        name: "Incline Dumbbell Bench Press",
        superset: "A",
        planned: { sets: 2, reps: "10-12", rpe: null, rest_s: 90, note: null },
        muscles: { Chest: 2, "Front Delts": 1, Triceps: 1 },
        sets: [set(60, 12, "18:21:00"), set(60, 10, "18:24:00"), set(45, 9, "18:24:40", { drop: true })],
      },
      {
        name: "Lateral Raise",
        superset: "A",
        planned: null,
        muscles: { "Side Delts": 2 },
        sets: [set(20, 15, "18:22:10"), set(20, 14, "18:25:30", { partials: true }), set(20, 5, "18:27:00", { type: "excluded" })],
      },
    ],
  };
  return push;
}

export function legSession(date: string, n: number): Obj {
  return {
    key: `${date}T06:30:00.000Z`,
    hash: `legs-${date}-1`,
    date,
    start: `${date}T07:30`,
    tz_offset: "+01:00",
    duration_min: 60,
    name: "Legs A",
    program: "Upper Lower",
    program_version: 2,
    slot: 2,
    block_started: "2026-11-02",
    block_week: 3 + n,
    phase: "cut",
    phase_week: 5 + n,
    pr_count: 0,
    exercises: [
      { name: "Squat", planned: { sets: 3, reps: "5", rpe: 8, rest_s: 240 }, muscles: { Quads: 3, Glutes: 1.5, "Lower Back": 1.5 }, sets: [set(275 + 10 * n, 5, "07:40:00"), set(275 + 10 * n, 5, "07:45:00"), set(275 + 10 * n, 5, "07:50:00")] },
    ],
  };
}

/** Mondays and Thursdays of three weeks starting 2026-11-23 (a Monday). */
export function sampleSessions(): Obj[] {
  const mondays = ["2026-11-23", "2026-11-30", "2026-12-07"];
  const thursdays = ["2026-11-26", "2026-12-03", "2026-12-10"];
  return [...mondays.map((d, i) => pushSession(d, i)), ...thursdays.map((d, i) => legSession(d, i))];
}

export const samplePlan: Obj = {
  program: {
    name: "Upper Lower",
    mode: "rotation",
    version: 2,
    version_name: "More chest",
    activated: "2026-11-02",
    sessions_per_week: null,
    next_slot: 1,
    slots: [
      {
        rest: false,
        template: "Push A",
        exercises: [
          { name: "Bench Press", sets: 3, warmup_sets: 1, reps: "6-8", rpe: 8, rest_s: 180, note: "Pause the first rep" },
          { name: "Incline Dumbbell Bench Press", superset: "A", sets: 2, reps: "10-12", rest_s: 90 },
          { name: "Lateral Raise", superset: "A", sets: 2, reps: "12-15", rest_s: 90 },
        ],
      },
      { rest: true },
      { rest: false, template: "Legs A", exercises: [{ name: "Squat", sets: 3, reps: "5", rpe: 8, rest_s: 240 }] },
      { rest: true },
    ],
    weekly_sets: { Chest: 8.8, Quads: 5.3 },
  },
  blocks: [
    { program: "Old Split", started: "2026-07-13", ended: "2026-11-01", version_start: 1, version_end: 1 },
    { program: "Upper Lower", started: "2026-11-02", ended: null, version_start: 1, version_end: 2 },
  ],
  phases: [{ kind: "cut", started: "2026-10-19", ended: null, note: "Down to 180" }],
  versions: [{ n: 1, name: "First draft", opened: "2026-11-02", frozen: "2026-11-02" }, { n: 2, name: "More chest", opened: "2026-11-15", frozen: "2026-11-16" }],
};

export const sampleExercises: Obj[] = [
  { name: "Bench Press", primary: "Chest", muscles: { Chest: 1, Triceps: 0.5, "Front Delts": 0.5 }, notes: "Grip one finger inside the ring", key_lift: 1 },
  { name: "Squat", primary: "Quads", muscles: { Quads: 1, Glutes: 0.5, "Lower Back": 0.5 }, notes: null, key_lift: 2 },
  { name: "Incline Dumbbell Bench Press", primary: "Chest", muscles: { Chest: 1, "Front Delts": 0.5, Triceps: 0.5 } },
  { name: "Lateral Raise", primary: "Side Delts", muscles: { "Side Delts": 1 }, notes: "Lean forward a little" },
];

export function push(sessions: Obj[], opts: { send?: Obj[]; plan?: boolean; exercises?: boolean; extra?: Obj } = {}): Obj {
  return {
    schema: 1,
    sent_at: "2026-12-10T08:40:00Z",
    app: "1.2.0 (46)",
    unit: "lb",
    manifest: sessions.map((s) => ({ key: s.key, hash: s.hash })),
    plan_hash: "plan-1",
    exercises_hash: "exercises-1",
    ...(opts.send ? { sessions: opts.send } : {}),
    ...(opts.plan ? { plan: samplePlan } : {}),
    ...(opts.exercises ? { exercises: sampleExercises } : {}),
    ...opts.extra,
  };
}
