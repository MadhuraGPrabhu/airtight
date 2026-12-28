/**
 * The ladder you have climbed, kept on this device.
 *
 * Separate from stats.ts on purpose. Stats answer "how did that run go"; this
 * answers "how far up am I", and the two have different lifetimes: a run is
 * over in a minute, whereas a rung you have cleared stays cleared.
 *
 * It survives the day boundary deliberately. The sheets are new every morning,
 * but being sent back to the 4x4 every morning would make the climb pointless
 * — so what you keep is the right to start at a rung, and what changes daily
 * is the sheet you meet when you get there.
 */

import { LEVELS, starsForScore, unlockCost } from '../shared/puzzle';

/* Bumped from v1: rungs carry banked points now, and a v1 record has none. */
const KEY = 'airtight.progress.v2';

/** Best possible on a rung, and the most stars a node can show. */
export const MAX_STARS = 3;

export type Rung = {
  /** Best stars ever earned here. */
  best: number;
  /** Best single run here, in points. */
  high: number;
  /** Points banked here over every run, which is what opens the next rung. */
  points: number;
  /** Attempts since the last time this rung was cleared. */
  run: number;
  /** Times cleared, ever. */
  clears: number;
};

export type Progress = {
  /** Highest rung you are allowed to start. Always at least 1. */
  unlocked: number;
  /** Per rung, keyed by level number as a string. */
  rungs: Record<string, Rung>;
};

const EMPTY: Progress = { unlocked: 1, rungs: {} };
const BLANK: Rung = { best: 0, high: 0, points: 0, run: 0, clears: 0 };

export const rungAt = (progress: Progress, level: number): Rung =>
  progress.rungs[String(level)] ?? BLANK;

/** Every point you have ever banked, across the whole ladder. */
export const totalPoints = (progress: Progress): number =>
  Object.values(progress.rungs).reduce((n, r) => n + r.points, 0);

/**
 * How close banked points are to opening the next rung, 0 to 1.
 *
 * Reads 1 the moment the rung is cleared, because at that point the next one
 * is open and a meter still creeping along under it would be measuring
 * something nobody needs any more.
 */
export const unlockShare = (progress: Progress, level: number): number => {
  if (progress.unlocked > level) return 1;
  return Math.min(1, rungAt(progress, level).points / unlockCost(level));
};

/* Storage is allowed to be missing or full; a lost scoreboard is not worth a
 * lost run, so reads fall back to blank and writes may fail in silence. */
export const loadProgress = (): Progress => {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...EMPTY };
    const got = JSON.parse(raw) as Partial<Progress>;
    const rungs: Record<string, Rung> = {};
    /* fill the shape in rather than trusting it: an older record is missing
     * fields, and a half-built rung would read as NaN all the way to the UI */
    for (const [k, v] of Object.entries(got.rungs ?? {}))
      rungs[k] = { ...BLANK, ...v };
    return { unlocked: Math.max(1, got.unlocked ?? 1), rungs };
  } catch {
    return { ...EMPTY };
  }
};

const save = (progress: Progress) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(progress));
  } catch {
    /* no room, no permission, no matter */
  }
};

/** One more go at a rung. Counted before the result is known. */
export const noteAttempt = (level: number): Progress => {
  const prev = loadProgress();
  const rung = rungAt(prev, level);
  const next: Progress = {
    ...prev,
    rungs: { ...prev.rungs, [level]: { ...rung, run: rung.run + 1 } },
  };
  save(next);
  return next;
};

export type Finish = {
  level: number;
  /** Points earned this run. Banked whether or not the sheet went clean. */
  score: number;
  cleared: boolean;
};

/**
 * Fold a finished run into the ladder.
 *
 * Every run banks its points, which is the part that changed. A run that tore
 * used to be worth nothing at all beyond the lesson — now it buys a little
 * ground on the rung you are stuck on, and enough ground opens the next one
 * even without a clear.
 *
 * Clearing still opens the next rung outright, and that ordering matters: if
 * points were the only road, a player who had just cleared a sheet could find
 * the next one still shut, which is the kind of rule that reads as a bug. So
 * clearing is the fast way up and points are the slow way, and the slow way is
 * only ever a floor under someone who is stuck.
 *
 * The slow way stops short of the top. On the last level points buy nothing,
 * because the only thing left to buy is "ladder finished" — and handing that
 * to someone who never cleared its final sheet would make the one achievement
 * in the game the one thing you cannot fail to get.
 *
 * Stars and highs only ever go up. A sloppy clear cannot take back a clean one.
 */
export const noteFinish = ({ level, score, cleared }: Finish): Progress => {
  const prev = loadProgress();
  const rung = rungAt(prev, level);
  const points = rung.points + score;
  const stars = cleared ? starsForScore(level, score) : 0;
  const bought = level < LEVELS && points >= unlockCost(level);

  const next: Progress = {
    unlocked: Math.max(prev.unlocked, cleared || bought ? level + 1 : 1),
    rungs: {
      ...prev.rungs,
      [level]: {
        best: Math.max(rung.best, stars),
        high: Math.max(rung.high, score),
        points,
        /* the attempt counter resets on a clear, so a later day can still earn
         * the first-go bonus here rather than being docked for old history */
        run: cleared ? 0 : rung.run,
        clears: rung.clears + (cleared ? 1 : 0),
      },
    },
  };
  save(next);
  return next;
};
