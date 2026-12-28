/**
 * The player's own record, kept on their device.
 *
 * Everything here is first-person: your deepest level, your sheets, your
 * streak, the spread of your own results. Deliberately so — the honest kind
 * of comparison we can make today. A crowd figure ("better than 71% of 4,271
 * solvers") needs every player's result in one place, which means the server
 * and Redis, and that isn't built. Rather than invent a crowd, we show you
 * against yourself, which is the comparison a daily puzzle actually runs on.
 */

import { grade } from '../shared/puzzle';

const KEY = 'airtight.stats.v1';

/** The result bands, best first — the buckets the distribution is drawn in. */
export const BANDS = ['Airtight', 'So close', 'Good run', 'Cut short', 'Early'];

export type Stats = {
  /** Runs played, ever — cleared, torn or stuck. */
  sheets: number;
  /** Of those, how many were cleared outright. */
  airtight: number;
  /** Deepest rung of the ladder finished. */
  bestLevel: number;
  /** Best points total for a single day's run. */
  bestRun: number;
  /** Last day played, for the streak. */
  lastDay: string;
  /** Consecutive days played. */
  streak: number;
  /** How your finished sheets fall across the bands. */
  spread: Record<string, number>;
};

const EMPTY: Stats = {
  sheets: 0,
  airtight: 0,
  bestLevel: 0,
  bestRun: 0,
  lastDay: '',
  streak: 0,
  spread: {},
};

/**
 * Storage can be unavailable or full, and in a webview it can be partitioned
 * away without warning. None of that is worth losing a run over, so every
 * read falls back to a blank record and every write is allowed to fail
 * silently — the game is still the game without a scoreboard.
 */
export const load = (): Stats => {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...EMPTY };
    return { ...EMPTY, ...(JSON.parse(raw) as Partial<Stats>) };
  } catch {
    return { ...EMPTY };
  }
};

const save = (stats: Stats) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(stats));
  } catch {
    /* no room, no permission, no matter */
  }
};

const dayBefore = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  const t = Date.UTC(y!, (m ?? 1) - 1, d ?? 1) - 86400000;
  return new Date(t).toISOString().slice(0, 10);
};

export type Finish = {
  day: string;
  level: number;
  cleared: number;
  cells: number;
  /** Points for the whole run so far, not just this sheet. */
  runPoints: number;
};

/**
 * Fold one finished run into the record and hand back the new one.
 *
 * Only levels you actually cleared count towards your best level. A run that
 * tore on rung seven got you to six, and a record that claimed otherwise
 * would be the one number on the card nobody could trust.
 *
 * The streak counts days you turned up, not days you played well — it only
 * moves on the first run of a day, so climbing the ladder can't inflate it.
 */
export const record = (finish: Finish): Stats => {
  const prev = load();
  const firstToday = prev.lastDay !== finish.day;
  const cleared = finish.cleared >= finish.cells;

  const streak = !firstToday
    ? prev.streak
    : prev.lastDay === dayBefore(finish.day)
      ? prev.streak + 1
      : 1;

  const band = grade(finish.cleared, finish.cells);

  const next: Stats = {
    sheets: prev.sheets + 1,
    airtight: prev.airtight + (cleared ? 1 : 0),
    bestLevel: cleared
      ? Math.max(prev.bestLevel, finish.level)
      : prev.bestLevel,
    bestRun: Math.max(prev.bestRun, finish.runPoints),
    lastDay: finish.day,
    streak,
    spread: { ...prev.spread, [band]: (prev.spread[band] ?? 0) + 1 },
  };

  save(next);
  return next;
};

/**
 * Points for one sheet: a bubble cleared is a point, and clearing the whole
 * sheet is worth double. One rule, printed next to the number, and it makes
 * the cost of a tear explicit — it takes the bubble and the bonus on every
 * other bubble with it.
 */
export const points = (cleared: number, cells: number) =>
  cleared >= cells ? cleared * 2 : cleared;
