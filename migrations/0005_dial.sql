-- Dial training log (D-029). The phone pushes whole sessions; every figure
-- that needs Dial's rules (e1RM, which sets count, effective sets per muscle)
-- arrives computed. `date` is repeated on the child tables so `query` can
-- filter and join by day without going through dial_sessions.
CREATE TABLE dial_sessions (
  key TEXT PRIMARY KEY,            -- Dial's session start instant, UTC
  hash TEXT NOT NULL,              -- content hash from the phone; opaque here
  date TEXT NOT NULL,              -- local date the session started
  start_local TEXT NOT NULL,       -- YYYY-MM-DDTHH:MM, local clock
  tz_offset TEXT,
  duration_min INTEGER,
  name TEXT,
  notes TEXT,
  program TEXT,
  program_version INTEGER,
  version_name TEXT,
  slot INTEGER,                    -- 1-based position in the program's rotation
  block_started TEXT,              -- start date of the block (one run of a program)
  block_week INTEGER,
  phase TEXT,                      -- cut | maintain | bulk
  phase_week INTEGER,
  pr_count INTEGER,
  exercises_n INTEGER NOT NULL,
  sets_n INTEGER NOT NULL,         -- counted sets (Dial's rule)
  volume_lb REAL,                  -- weight x reps over counted sets
  updated_at TEXT NOT NULL
);
CREATE INDEX dial_sessions_date ON dial_sessions (date);

CREATE TABLE dial_session_exercises (
  session_key TEXT NOT NULL,
  idx INTEGER NOT NULL,            -- order performed, from 1
  date TEXT NOT NULL,
  exercise TEXT NOT NULL,
  superset TEXT,                   -- group label within the session; null = standalone
  planned_sets INTEGER,
  planned_reps TEXT,
  planned_rpe REAL,
  planned_rest_s INTEGER,
  planned_note TEXT,
  PRIMARY KEY (session_key, idx)
);
CREATE INDEX dial_session_exercises_exercise ON dial_session_exercises (exercise, date);

CREATE TABLE dial_sets (
  session_key TEXT NOT NULL,
  set_idx INTEGER NOT NULL,        -- order within the session, from 1
  date TEXT NOT NULL,
  exercise TEXT NOT NULL,
  exercise_idx INTEGER NOT NULL,
  n INTEGER NOT NULL,              -- order within the exercise, from 1
  weight_lb REAL NOT NULL,
  reps INTEGER NOT NULL,
  type TEXT NOT NULL,              -- working | warmup | failure | excluded
  is_drop INTEGER NOT NULL,
  is_partials INTEGER NOT NULL,
  time_local TEXT,                 -- HH:MM:SS the set was logged
  e1rm_lb REAL,                    -- Dial's effort-adjusted estimate; null when the set is not a strength sample
  counted INTEGER NOT NULL,        -- 1 = counts toward volume
  pr TEXT,
  PRIMARY KEY (session_key, set_idx)
);
CREATE INDEX dial_sets_exercise ON dial_sets (exercise, date);
CREATE INDEX dial_sets_date ON dial_sets (date);

CREATE TABLE dial_session_muscles (
  session_key TEXT NOT NULL,
  exercise_idx INTEGER NOT NULL,
  date TEXT NOT NULL,
  exercise TEXT NOT NULL,
  muscle TEXT NOT NULL,
  effective_sets REAL NOT NULL,    -- fractional: counted sets x the exercise's contribution
  PRIMARY KEY (session_key, exercise_idx, muscle)
);
CREATE INDEX dial_session_muscles_date ON dial_session_muscles (date);

CREATE TABLE dial_exercises (
  name TEXT PRIMARY KEY,
  primary_muscle TEXT,
  muscles TEXT NOT NULL,           -- JSON: muscle -> contribution per set
  notes TEXT,
  key_lift INTEGER                 -- rank among the key lifts, from 1; null = not one
);

CREATE TABLE dial_pushes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  received_at TEXT NOT NULL,
  app TEXT,
  manifest_n INTEGER,
  written INTEGER,
  deleted INTEGER,
  deletes_held INTEGER,
  need_n INTEGER,
  ok INTEGER NOT NULL,
  error TEXT
);
