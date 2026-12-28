/**
 * AIRTIGHT — daily puzzle generation and rules.
 *
 * Rules of the sheet:
 *  - A square grid of bubbles. Each has a size (how much air it can hold) and
 *    a starting pressure (how full it already is).
 *  - Popping a bubble pushes its air into its orthogonal neighbours: +1 each.
 *  - Fill a bubble past its capacity and it tears open. A torn bubble is gone
 *    for good — it can never be cleared — and the air it was holding spills
 *    into its own neighbours, which may tear in turn. That is the chain.
 *  - Air escapes freely through anything already opened, popped or torn, so a
 *    spent bubble is a vent. Routing air into holes is the whole skill.
 *  - One tear ends the run. That is the whole tension: there is no recovering
 *    from a careless pop, so every pop is a decision you have to be sure of.
 *    Your score is how far you got.
 *  - A position with no safe pop left is therefore already over — every move
 *    available would end you — so the run ends there and says so, rather than
 *    making you pick which bubble to die on.
 *
 * The day is a ladder rather than a single sheet: it opens at 4x4 and every
 * level you finish hands you a board one size bigger, up to 8x8.
 *
 * Every sheet is built backwards from a random clearing order, so a flawless
 * clear always exists. That is why there is no exhaustive solver here: at 4x4
 * we could search all 2^16 positions to prove a sheet was clearable, but an
 * 8x8 has 2^64 and that is not a search anyone can run. Construction gives us
 * the guarantee for free.
 *
 * Pure module: shared by client and server so both agree on the day's sheets.
 */

/** The ladder opens here and stops growing here; after that only the squeeze. */
export const MIN_GRID = 4;
export const MAX_GRID = 8;

/** What has happened to a bubble. */
export const AIR = 0;
export const POPPED = 1;
export const TORN = 2;
export type CellState = typeof AIR | typeof POPPED | typeof TORN;

export type Sheet = {
  /** Date key the sheet belongs to, e.g. "2026-12-08". */
  day: string;
  /** Rung of the day's ladder, from 1. */
  level: number;
  /** Bubbles per side. */
  grid: number;
  /** Bubbles in total. */
  cells: number;
  /** Starting pressure per cell, row-major. */
  start: number[];
  /** Capacity per cell — tears above this. Drives the bubble's size. */
  cap: number[];
  /** Share of careful runs that reach the end. Lower is harder. */
  ease: number;
  /**
   * One order that clears the whole sheet without a single tear: the order the
   * sheet was built around. Kept so the sheet's fairness is checkable rather
   * than asserted — there is nothing to hide, since the client works out the
   * day's sheet for itself anyway.
   */
  par: number[];
};

/** Everything the rules need to know about a sheet to resolve a pop. */
export type Rules = Pick<Sheet, 'cap' | 'grid' | 'cells'>;

/**
 * Live position. Pressure has to be carried rather than derived: once bursts
 * cascade, how full a bubble is depends on what tore and in which order, not
 * just on which bubbles have been popped.
 */
export type Board = {
  state: CellState[];
  pressure: number[];
};

/**
 * Orthogonal neighbours of every cell, row-major. Worked out once per board
 * size and kept, since the ladder walks back over the same handful of sizes
 * all day.
 */
const neighbourCache = new Map<number, number[][]>();

export const neighboursFor = (grid: number): number[][] => {
  const hit = neighbourCache.get(grid);
  if (hit) return hit;

  const out: number[][] = [];
  for (let r = 0; r < grid; r++) {
    for (let c = 0; c < grid; c++) {
      const n: number[] = [];
      if (r > 0) n.push((r - 1) * grid + c);
      if (r < grid - 1) n.push((r + 1) * grid + c);
      if (c > 0) n.push(r * grid + (c - 1));
      if (c < grid - 1) n.push(r * grid + (c + 1));
      out.push(n);
    }
  }
  neighbourCache.set(grid, out);
  return out;
};

export const newBoard = (sheet: Pick<Sheet, 'start'>): Board => ({
  state: Array<CellState>(sheet.start.length).fill(AIR),
  pressure: [...sheet.start],
});

const cloneBoard = (board: Board): Board => ({
  state: [...board.state],
  pressure: [...board.pressure],
});

export const canPop = (board: Board, cell: number) => board.state[cell] === AIR;

/**
 * One frame of a pop: the position afterwards, and what tore to get there.
 *
 * A clean pop is a single frame with nothing torn. A chain is several, which
 * the board plays out one wave at a time so you can watch the damage travel
 * instead of having it appear all at once.
 */
export type Frame = { board: Board; torn: number[] };

/**
 * Pop a bubble and let the consequences run. Returns every intermediate
 * position, so this is equally a prediction and a move — the board only
 * changes if you choose to keep the frames.
 */
export const resolvePop = (
  rules: Rules,
  board: Board,
  cell: number
): Frame[] => {
  const nbrs = neighboursFor(rules.grid);
  const next = cloneBoard(board);
  next.state[cell] = POPPED;

  const frames: Frame[] = [];
  /* Cells currently venting air outward: the one you popped, then each wave
   * of casualties after it. */
  let sources = [cell];

  for (;;) {
    /*
     * Gather the whole wave before testing it. Two sources either side of the
     * same bubble deliver two pops of air, and checking them one at a time
     * would quietly lose the second.
     */
    const gained = new Map<number, number>();
    for (const src of sources) {
      for (const n of nbrs[src]!) {
        /* popped and torn bubbles are holes — air goes straight through */
        if (next.state[n] !== AIR) continue;
        gained.set(n, (gained.get(n) ?? 0) + 1);
      }
    }

    const torn: number[] = [];
    for (const [n, air] of gained) {
      next.pressure[n] = next.pressure[n]! + air;
      if (next.pressure[n]! > rules.cap[n]!) torn.push(n);
    }

    for (const n of torn) next.state[n] = TORN;
    frames.push({ board: cloneBoard(next), torn });

    if (torn.length === 0) break;
    /* each wave tears at least one bubble, so this always runs out */
    sources = torn;
  }

  return frames;
};

/** Every bubble that would tear if you popped this one, nearest wave first. */
export const blastWaves = (
  rules: Rules,
  board: Board,
  cell: number
): number[][] =>
  resolvePop(rules, board, cell)
    .map((f) => f.torn)
    .filter((t) => t.length > 0);

/** Still-inflated neighbours that would take this bubble's air and survive. */
export const airTakers = (
  rules: Rules,
  board: Board,
  cell: number
): number[] => {
  const doomed = new Set(blastWaves(rules, board, cell).flat());
  return neighboursFor(rules.grid)[cell]!.filter(
    (n) => board.state[n] === AIR && !doomed.has(n)
  );
};

/**
 * Does this pop cost nothing? Cheap and exact: a single pop gives every
 * inflated neighbour exactly one pop of air, and if none of them tears there
 * is no chain to work out.
 */
export const isSafePop = (
  rules: Rules,
  board: Board,
  cell: number
): boolean => {
  if (board.state[cell] !== AIR) return false;
  for (const n of neighboursFor(rules.grid)[cell]!) {
    if (board.state[n] !== AIR) continue;
    if (board.pressure[n]! + 1 > rules.cap[n]!) return false;
  }
  return true;
};

/** Every pop that costs nothing, which under instant death is every legal move. */
export const safePops = (rules: Rules, board: Board): number[] => {
  const out: number[] = [];
  for (let i = 0; i < rules.cells; i++)
    if (board.state[i] === AIR && isSafePop(rules, board, i)) out.push(i);
  return out;
};

export const tally = (board: Board) => {
  let cleared = 0;
  let torn = 0;
  let left = 0;
  for (const s of board.state) {
    if (s === POPPED) cleared++;
    else if (s === TORN) torn++;
    else left++;
  }
  return { cleared, torn, left };
};

/** Deterministic PRNG so a given day produces the same sheet everywhere. */
const mulberry32 = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const hashDay = (day: string) => {
  let h = 2166136261;
  for (let i = 0; i < day.length; i++) {
    h ^= day.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

const shuffled = (n: number, rand: () => number) => {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
};

/**
 * Share of careful runs that reach the end: a player who only ever takes free
 * pops, and loses when there are none left.
 *
 * This is the right measure of difficulty under instant death, and it is not
 * the measure we used when a tear was survivable. Then the question was "how
 * much of the board does carelessness cost you"; now carelessness costs you
 * everything, so the only question is whether care alone is enough. 1 means
 * any careful route works, 0.05 means one careful route in twenty does.
 *
 * It flatters nobody and underrates humans a little: this player picks among
 * its free pops at random, where a person can see which free pop keeps the
 * next one available. Read these numbers as a floor.
 */
const clearRate = (
  rules: Rules & Pick<Sheet, 'start'>,
  rand: () => number,
  trials = 50
) => {
  let wins = 0;

  for (let t = 0; t < trials; t++) {
    const board = newBoard(rules);
    for (;;) {
      const safe = safePops(rules, board);
      if (safe.length === 0) break;
      const pick = safe[Math.floor(rand() * safe.length)]!;
      const last = resolvePop(rules, board, pick).pop()!.board;
      board.state = last.state;
      board.pressure = last.pressure;
    }
    if (tally(board).left === 0) wins++;
  }

  return wins / trials;
};

/**
 * Build one candidate sheet around a random clearing order, then loosen each
 * bubble by a random amount of slack. Because the sheet is derived from a
 * known-good order a flawless clear always exists; the slack is the dial that
 * decides how many other orders also work.
 */
const candidate = (
  grid: number,
  rand: () => number,
  slackBias: number,
  taut: number
) => {
  const cells = grid * grid;
  const nbrs = neighboursFor(grid);
  const order = shuffled(cells, rand);
  const pos = new Array<number>(cells);
  order.forEach((cell, i) => (pos[cell] = i));

  const start: number[] = [];
  const cap: number[] = [];

  for (let i = 0; i < cells; i++) {
    // Air this bubble must absorb before its turn comes round.
    const before = nbrs[i]!.filter((n) => pos[n]! < pos[i]!).length;

    /*
     * A bubble whose turn comes before all of its neighbours' takes no air at
     * all, so with no slack it starts already full — and a full bubble is the
     * one thing on this board that is drawn in orange.
     *
     * Those two facts are worth tying together deliberately. Left to chance
     * the easy opening sheets came out entirely slack and entirely pale, which
     * made them both duller to look at and a lie: the tutorial line says
     * "orange is full" while pointing at a board with no orange on it. Forcing
     * most of these cells taut guarantees a handful of full bubbles at every
     * difficulty, and they are honest signposts rather than decoration — a
     * full bubble is exactly the one you want to pop early.
     */
    const slack =
      before === 0
        ? rand() < taut
          ? 0
          : 1
        : rand() < slackBias
          ? 0
          : rand() < slackBias + 0.3
            ? 1
            : 2;
    const headroom = Math.min(before + slack, nbrs[i]!.length);

    const s = rand() < 0.62 ? 1 : 2;
    start.push(s);
    cap.push(s + headroom);
  }

  return { start, cap, order };
};

/** Bubbles that start at capacity — the orange ones, and the sheet's tension. */
const fullAtStart = (start: number[], cap: number[]) =>
  start.reduce((n, s, i) => n + (s >= cap[i]! ? 1 : 0), 0);

/**
 * The ladder is one board size per level, 4x4 up to 8x8, and then it stops.
 *
 * It grew every second level for a while, so that two levels shared a size and
 * the second of the pair was the same board with less slack in it. That bought
 * ten levels out of five sizes, but it read as a bug: two levels labelled 4x4
 * look like a mistake however carefully the second one is labelled. A level is
 * a new board now, and when the boards run out the day's ladder is finished —
 * which suits a daily puzzle better than an endless one anyway. You can finish
 * today.
 */
export const LEVELS = MAX_GRID - MIN_GRID + 1;

export const gridForLevel = (level: number) =>
  Math.min(MAX_GRID, MIN_GRID + Math.max(0, level - 1));

/** Floor on the band, so the generator is never asked for the impossible. */
export const HARDEST = 0.05;

/**
 * The squeeze, level by level — a geometric decay rather than a straight line,
 * because the interesting part of this scale is all crowded down near zero.
 *
 * The decay is tuned to the five sizes rather than to a feeling. A bigger board
 * is harder before any slack is taken out of it at all — a careful player
 * clears the most generous 8x8 about a quarter of the time — so each level's
 * band has to sit inside what its own size can actually produce. Measured
 * ceilings per size are what set the 0.62 fall-off: push it gentler and the top
 * levels ask for sheets their size cannot build, push it harder and level two
 * is already a wall.
 */
export const bandForLevel = (level: number) => {
  const target = Math.max(HARDEST, 0.7 * 0.62 ** (level - 1));
  return { min: target / 1.7, max: Math.min(1, target * 1.7) };
};

/** The last level of the day's ladder. Clearing it finishes the day. */
export const PEAK_LEVEL = LEVELS;

/* ---------------------------------------------------------------- points --
 *
 * Points exist to make the climb something you earn rather than a gate you
 * either pass or don't.
 *
 * The thing to know about scoring under instant death is that a clear has no
 * natural variance in it: you pop every bubble exactly once, so two players who
 * both finish a sheet have done the identical amount of work. If points are
 * going to separate them, the difference has to come from something real — and
 * there are only two real things. Whether you needed more than one go, and
 * whether you found the moves on a board that had almost none left.
 *
 * So both are paid, both are printed on the card, and nothing is multiplied by
 * anything. Every point on the screen traces back to a line you can read.
 */

/** A bubble safely popped. */
export const POP_POINTS = 10;

/**
 * Defusing: popping a bubble that is already at capacity, while the sheet is
 * still crowded enough for it to be a threat.
 *
 * This is the one bonus worth paying, because it is the strategy. A full
 * bubble is the thing that ends runs, popping it costs nothing while its
 * neighbours still have room, and the longer you leave it the more likely
 * something feeds it. So the game pays you for doing the thing it spends its
 * first level teaching you, and the number goes up when you play well rather
 * than when you play long.
 *
 * The earlier version of this paid for finding a move on a board that had
 * almost none left. Measured, that fired 0.3 times a run for a careless player
 * and never at all for a careful one — it was rewarding getting into trouble
 * and then out of it, which is backwards, and a rule that never fires is worse
 * than no rule because it still has to be explained.
 */
export const DEFUSE_POINTS = 15;

/** A whole sheet, no tears. The big one, and it grows with the board. */
export const clearBonus = (level: number) => 100 * level;

/**
 * Cleared it without needing a second go.
 *
 * This is the only thing standing between two stars and three, so its size
 * decides whether a retry can ever earn three by defusing instead. That was
 * worth measuring rather than guessing. Simulating a player who always defuses
 * first, across four days and every level:
 *
 *   50 a level — a retry reaches three 67-92% of the time. First go stops
 *                meaning anything.
 *   75 a level — 24% on the 4x4, 18% on the 5x5, and essentially never above
 *                that.
 *  100 a level — never, on any level.
 *
 * 75 is the one that leaves a door open without leaving it wide open. On the
 * small boards an exceptionally well-defused retry can still take three, which
 * is where a new player is most likely to be retrying and most in need of a
 * reason to play the retry properly. On the big boards there is only the one
 * road, and it is first go.
 */
export const firstGoBonus = (level: number) => 75 * level;

/**
 * Was this bubble worth defusing? Full, and with the sheet still over half up.
 *
 * The second clause is what stops it paying out for the endgame. Late on, most
 * of what is left is full simply because everything around it has already gone
 * — that is the sheet running down, not a threat being handled.
 */
export const isDefuse = (
  cap: number,
  pressure: number,
  leftBefore: number,
  cells: number
) => pressure >= cap && leftBefore > cells / 2;

/**
 * What one pop earned.
 *
 * A pop that tore something takes the base and nothing else. Paying the defuse
 * bonus for the move that ended the run is the opposite of what it is for.
 */
export const popPoints = (defused: boolean, safe: boolean) =>
  POP_POINTS + (safe && defused ? DEFUSE_POINTS : 0);

/** A clean clear with no heroics: the yardstick the stars are cut from. */
export const levelPar = (level: number) =>
  gridForLevel(level) ** 2 * POP_POINTS + clearBonus(level);

/**
 * What each star costs on a level.
 *
 * Two stars is par — you finished the sheet. Three is par plus the first-go
 * bonus, so mostly it means you cleared it first time; see firstGoBonus for
 * where the retry route stays open and where it closes.
 */
export const starTargets = (level: number) => ({
  two: levelPar(level),
  three: levelPar(level) + firstGoBonus(level),
});

export const starsForScore = (level: number, score: number) => {
  const target = starTargets(level);
  if (score >= target.three) return 3;
  if (score >= target.two) return 2;
  return 1;
};

/**
 * Points banked on a level that open the next one without a clear.
 *
 * This is a mercy rule, and it is deliberately the slow road: roughly two
 * sheets' worth of popping, which is more runs than simply clearing the thing
 * would have taken. Nobody is ever permanently stuck on a sheet they cannot
 * read, and nobody is ever better off grinding than playing well.
 */
export const unlockCost = (level: number) => levelPar(level) * 2;

/**
 * One rung of a day's ladder: flawlessly clearable, inside that rung's
 * difficulty band, and the same for everyone who asks for the same day and
 * level.
 */
export const sheetForLevel = (day: string, level: number): Sheet => {
  const grid = gridForLevel(level);
  const cells = grid * grid;
  const band = bandForLevel(level);
  const rand = mulberry32(hashDay(`${day}#${level}`));

  let closest: Sheet | null = null;
  let closestGap = Infinity;

  for (let attempt = 0; attempt < 70; attempt++) {
    // Sweep the slack dial across attempts so the band is reachable whatever
    // the day's seed happens to favour.
    const slackBias = (attempt % 10) * 0.11;
    const { start, cap, order } = candidate(grid, rand, slackBias, 0.8);
    const probe = { start, cap, grid, cells };

    /* a sheet with no tension in it is the wrong sheet whatever its odds */
    if (fullAtStart(start, cap) < 2) continue;

    const ease = clearRate(probe, rand);
    const sheet: Sheet = {
      day,
      level,
      grid,
      cells,
      start,
      cap,
      ease,
      par: order,
    };
    if (ease >= band.min && ease <= band.max) return sheet;

    const gap = ease < band.min ? band.min - ease : ease - band.max;
    if (gap < closestGap) {
      closestGap = gap;
      closest = sheet;
    }
  }

  return (
    closest ?? {
      day,
      level,
      grid,
      cells,
      start: Array(cells).fill(1),
      cap: Array(cells).fill(5),
      ease: 1,
      par: Array.from({ length: cells }, (_, i) => i),
    }
  );
};

/** Day key in UTC, so the whole world turns over at the same moment. */
export const dayKey = (now: Date): string => now.toISOString().slice(0, 10);

export const prettyDay = (day: string): string => {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1));
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
};

/**
 * The score, as a word.
 *
 * It grades how far you got, not how much you tore — once a single tear ends
 * the run, "how much damage" is a number between one and about nine and tells
 * you nothing. The distance you covered before it is the whole story.
 */
export const AIRTIGHT = 'Airtight';

export const grade = (cleared: number, cells: number): string => {
  if (cleared >= cells) return AIRTIGHT;
  const share = cleared / cells;
  if (share >= 0.85) return 'So close';
  if (share >= 0.6) return 'Good run';
  if (share >= 0.3) return 'Cut short';
  return 'Early';
};

const WORDS: Record<number, string> = {
  16: 'sixteen',
  25: 'twenty-five',
  36: 'thirty-six',
  49: 'forty-nine',
  64: 'sixty-four',
};

export const spell = (n: number) => WORDS[n] ?? String(n);
