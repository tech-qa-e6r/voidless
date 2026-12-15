// FSRS scheduling via the `ts-fsrs` library — the SAME library and version
// (5.4.1) the Spaced Repetition plugin uses, so a review done here produces the
// exact numbers Obsidian would, and neither app fights over the schedule.
//
// We use ts-fsrs default parameters (matches SR unless the user ran the
// optimizer to tune weights — a future setting if needed).

import { fsrs, createEmptyCard, Rating, type Card as FsrsCard, type Grade } from "ts-fsrs";
import { FsrsSchedule } from "./srFormat";

// Mirror the SR plugin's buildFsrsParameters() defaults exactly (default weights,
// fuzz off → deterministic). User confirmed stock FSRS in Obsidian.
const scheduler = fsrs({
  request_retention: 0.9,
  maximum_interval: 36525,
  enable_short_term: true,
});

/** UI rating buttons (Again/Hard/Good/Easy) → ts-fsrs grades. */
const UI_TO_GRADE: Grade[] = [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy];

/** A brand-new, due-now FSRS schedule (state New). */
export function newSchedule(now: Date = new Date()): FsrsSchedule {
  return cardToSchedule(createEmptyCard(now));
}

/** Reschedule via FSRS. `ratingIndex` is the UI button index 0..3. */
export function reviewSchedule(
  sched: FsrsSchedule,
  ratingIndex: number,
  now: Date = new Date(),
): FsrsSchedule {
  const grade = UI_TO_GRADE[ratingIndex] ?? Rating.Good;
  const { card } = scheduler.next(scheduleToCard(sched, now), now, grade);
  return cardToSchedule(card);
}

const DAY_MS = 86_400_000;

function scheduleToCard(s: FsrsSchedule, now: Date): FsrsCard {
  const lastReview = s.lastReview ? new Date(s.lastReview) : null;
  return {
    due: new Date(s.due),
    stability: s.stability,
    difficulty: s.difficulty,
    elapsed_days: lastReview ? Math.max(0, Math.floor((now.getTime() - lastReview.getTime()) / DAY_MS)) : 0,
    scheduled_days: s.interval,
    learning_steps: s.learningSteps,
    reps: s.reps,
    lapses: s.lapses,
    state: s.state,
    last_review: lastReview ?? undefined,
  };
}

function cardToSchedule(c: FsrsCard): FsrsSchedule {
  return {
    kind: "fsrs",
    due: c.due.toISOString(),
    interval: c.scheduled_days,
    stability: c.stability,
    difficulty: c.difficulty,
    state: c.state,
    reps: c.reps,
    lapses: c.lapses,
    learningSteps: c.learning_steps,
    lastReview: c.last_review ? c.last_review.toISOString() : null,
  };
}
