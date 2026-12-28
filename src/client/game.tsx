import './index.css';

import {
  StrictMode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createRoot } from 'react-dom/client';
import {
  AIR,
  LEVELS,
  POPPED,
  TORN,
  type Board,
  type Sheet,
  blastWaves,
  clearBonus,
  dayKey,
  firstGoBonus,
  grade,
  gridForLevel,
  DEFUSE_POINTS,
  POP_POINTS,
  isDefuse,
  neighboursFor,
  newBoard,
  popPoints,
  prettyDay,
  resolvePop,
  safePops,
  sheetForLevel,
  spell,
  starTargets,
  tally,
  unlockCost,
} from '../shared/puzzle';
import {
  MAX_STARS,
  loadProgress,
  noteAttempt,
  noteFinish,
  rungAt,
  totalPoints,
  unlockShare,
  type Progress,
} from './progress';
import {
  buzz,
  isMuted,
  playBurst,
  playClear,
  playPop,
  setMuted,
} from './sound';
import { BANDS, load, record, type Stats } from './stats';

/** Points with a thousands separator, because four figures arrive quickly. */
const commas = (n: number) => n.toLocaleString('en-GB');

/** Capacity drives the bubble's footprint: a bigger bubble holds more air. */
const footprint = (cap: number) => {
  const steps = ['66%', '75%', '84%', '90%', '95%', '100%'];
  return steps[Math.min(steps.length - 1, Math.max(0, cap - 1))]!;
};

/**
 * How loudly a bubble should warn you, from how many more pops it can absorb.
 *
 * This is deliberately *not* a percentage. The only question a player ever
 * asks is "can this one take another?", so there are three answers and no
 * arithmetic: roomy, one left, or full. Fullness itself is carried separately
 * by --t, as colour.
 */
const warning = (cap: number, pressure: number) => {
  const headroom = cap - pressure;
  if (headroom <= 0) return 1;
  if (headroom === 1) return 0.5;
  return 0;
};

/** Milliseconds between waves of a chain, so you can watch it travel. */
const WAVE = 125;

/**
 * How a run can end. Three endings, and they are not the same ending:
 *  - cleared: the whole sheet, no tears. The only way up the ladder.
 *  - torn: you fed a full bubble and it went. Your fault, and visibly so.
 *  - stuck: no free pop left anywhere. Every move available would end you, so
 *    the run is already over — we say so rather than making you choose which
 *    bubble to die on, which is a decision with no information in it.
 */
type Status = 'playing' | 'cleared' | 'torn' | 'stuck';

type Run = {
  board: Board;
  /** The order you cleared them in, for the numbers debossed into the film. */
  order: number[];
  status: Status;
};

/**
 * What the finished sheet was worth, itemised.
 *
 * Kept as its parts rather than a total so the card can show the arithmetic.
 * A score you cannot account for is a score you cannot play towards, and the
 * two bonuses here are the only things a player can actually aim at.
 */
type Result = {
  /** Points from popping, defuse bonuses included. */
  popped: number;
  /** Full bubbles defused, for the line that explains them. */
  defused: number;
  /** The clean-sheet bonus, or 0. */
  clear: number;
  /** The first-go bonus, or 0. */
  firstGo: number;
  total: number;
};

/**
 * What the next level offers, or nothing if this was the last one.
 *
 * The day's ladder is five levels and five board sizes, so the promise is
 * always the same shape — a bigger sheet — and the only special case is the
 * end of it. Returning null rather than inventing a sixth level is what lets
 * the card say "that's today" instead of offering a door that isn't there.
 */
const nextRung = (level: number) => {
  if (level >= LEVELS) return null;
  const side = gridForLevel(level + 1);
  return {
    label: `Next level \u00b7 ${side}\u00d7${side}`,
    note: 'Each level is a bigger sheet with less room to move the air.',
  };
};

const ordinal = (n: number) =>
  `${n}${n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th'}`;

/**
 * The line you paste into the comments.
 *
 * Three rules it has to obey. It must give away nothing about the sheet — no
 * route, no capacities, no which-ones-were-safe — because everyone is playing
 * the same board today and a spoiler would wreck their day rather than start a
 * conversation. It must not say how long the ladder is, for the same reason the
 * map doesn't: the stars run out where your climb does, so a row of five
 * reveals nothing to someone on rung two. And it has to read as a brag with a
 * question in it, or nobody replies.
 *
 * Plain text and plain stars, no emoji grid. Reddit renders this identically
 * everywhere, which an emoji block does not.
 */
const shareLine = (
  sheet: Sheet,
  progress: Progress,
  result: Result,
  cleared: number,
  won: boolean
) => {
  /*
   * Only the rungs you have actually stood on — the highest one with a record
   * against it, not the highest one that is open. A rung you have unlocked and
   * never played would post as three empty stars, which reads as a failure you
   * did not have, and it would also hand the reader one level more of the
   * ladder than you have seen yourself.
   */
  const climbed = Object.keys(progress.rungs).reduce(
    (n, k) => Math.max(n, Number(k)),
    1
  );
  const ladder = Array.from({ length: climbed }, (_, i) => {
    const got = rungAt(progress, i + 1).best;
    return '★'.repeat(got) + '☆'.repeat(MAX_STARS - got);
  }).join(' ');

  const head = won
    ? `Cleared level ${sheet.level} (${sheet.grid}×${sheet.grid}) · ${commas(result.total)} points`
    : `Level ${sheet.level} (${sheet.grid}×${sheet.grid}) · ${cleared} of ${sheet.cells} · ${commas(result.total)} points`;

  return [
    `Airtight · ${prettyDay(sheet.day)}`,
    head,
    `My ladder: ${ladder}`,
    '',
    'Same sheets for everyone today — how far did you get?',
  ].join('\n');
};

/**
 * Put text on the clipboard, by whichever route this webview allows.
 *
 * A Devvit app runs in a sandboxed iframe, and the modern clipboard API is one
 * of the things a sandbox is allowed to refuse — silently, and differently on
 * iOS than on desktop. So there are three attempts in descending order of
 * niceness, and the last one is "show the player the text and let them copy it
 * themselves", because a share button that quietly does nothing is worse than
 * no share button.
 */
const toClipboard = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    /* fall through to the old way, which predates the permission model */
  }
  try {
    const pad = document.createElement('textarea');
    pad.value = text;
    /* off-screen but not hidden: a display:none field cannot be selected */
    pad.style.cssText = 'position:fixed;top:-1000px;opacity:0';
    document.body.appendChild(pad);
    pad.select();
    pad.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    pad.remove();
    return ok;
  } catch {
    return false;
  }
};

/**
 * The sheet card.
 *
 * This is the one moment the board is allowed to be covered, because it is
 * also the moment the player is deciding whether to carry on — and that
 * decision deserves the whole screen. The board is a tap away behind it, so
 * nothing is taken from anyone who would rather read their route than their
 * score.
 */
const ResultCard = ({
  sheet,
  cleared,
  status,
  result,
  stats,
  stars,
  progress,
  onNext,
  onReplay,
  onMap,
  onClose,
}: {
  sheet: Sheet;
  cleared: number;
  status: Status;
  result: Result;
  stats: Stats;
  progress: Progress;
  /** Stars standing on this rung now the run is counted. */
  stars: number;
  onNext: () => void;
  onReplay: () => void;
  onMap: () => void;
  onClose: () => void;
}) => {
  const band = grade(cleared, sheet.cells);
  const won = status === 'cleared';
  const rung = nextRung(sheet.level);
  const target = starTargets(sheet.level);
  /* every bar is drawn against the tallest, so one is always full height */
  const tallest = Math.max(1, ...BANDS.map((b) => stats.spread[b] ?? 0));

  const share = shareLine(sheet, progress, result, cleared, won);
  const [copied, setCopied] = useState<'no' | 'yes' | 'manual'>('no');

  /* why it ended — the one thing a player wants said out loud */
  const because =
    status === 'cleared'
      ? `All ${sheet.cells}, not a tear on the sheet.`
      : status === 'torn'
        ? `You cleared ${cleared} of ${sheet.cells}. Then one tore.`
        : `You cleared ${cleared} of ${sheet.cells}. Nothing safe left to pop.`;

  return (
    <div className="scrim" onClick={onClose}>
      <div
        className="card"
        role="dialog"
        aria-modal="true"
        aria-label={`Sheet complete: ${band}`}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          className="card-x"
          onClick={onClose}
          aria-label="Close and look at the sheet"
        >
          &times;
        </button>

        <div className="label">
          Level {sheet.level} &middot; {sheet.grid}&times;{sheet.grid}
        </div>
        <h2 className="card-head">{band}</h2>
        <p className="card-sub">{because}</p>

        {/* the rung's standing, earned this run or held from an earlier one */}
        {won && (
          <div className="card-stars">
            <Stars got={stars} />
            <span>
              {stars === MAX_STARS
                ? 'Three stars. Nothing left to take on this level.'
                : `${stars} of ${MAX_STARS} stars · ${commas(target.three)} points for three.`}
            </span>
          </div>
        )}

        <div className="score" data-win={won}>
          <b>{commas(result.total)}</b>
          <span>points</span>
        </div>

        {/*
         * The sum, itemised. A score you cannot account for is a score you
         * cannot play towards, and two of these four lines are things a player
         * can deliberately go after next time.
         */}
        <div className="ledger">
          <div className="led">
            <span>
              {cleared} popped
              {result.defused > 0 && ` \u00b7 ${result.defused} defused`}
            </span>
            <b>{commas(result.popped)}</b>
          </div>
          {result.clear > 0 && (
            <div className="led">
              <span>Clean sheet</span>
              <b>+{commas(result.clear)}</b>
            </div>
          )}
          {result.firstGo > 0 && (
            <div className="led">
              <span>Cleared it first go</span>
              <b>+{commas(result.firstGo)}</b>
            </div>
          )}
          {!won && (
            <div className="led" data-missed="true">
              <span>Clean sheet, missed</span>
              <b>+{commas(clearBonus(sheet.level))}</b>
            </div>
          )}
        </div>

        {/*
         * The one thing on this card that leaves the app.
         *
         * It sits here rather than down with the buttons on purpose: the moment
         * to want to tell someone is the moment you read the score, not after
         * you have decided what to play next. One tap, and what lands on the
         * clipboard is spoiler-free by construction — see shareLine.
         */}
        <div className="share">
          <button
            className="btn"
            data-variant="share"
            onClick={() =>
              void toClipboard(share).then((ok) =>
                setCopied(ok ? 'yes' : 'manual')
              )
            }
          >
            {copied === 'yes'
              ? 'Copied. Paste it in the comments'
              : 'Share your score'}
          </button>
          {copied === 'manual' && (
            <>
              {/*
               * The clipboard was refused. Rather than fail quietly, hand the
               * player the text already selected so a long-press copies it.
               */}
              <p className="share-why">
                This browser blocked the clipboard. Here it is — copy it from
                the box.
              </p>
              <textarea
                className="share-text"
                readOnly
                rows={6}
                value={share}
                onFocus={(e) => e.currentTarget.select()}
                autoFocus
              />
            </>
          )}
        </div>

        <div className="tiles">
          <div className="tile">
            <b>{stats.bestLevel}</b>
            <span>Best level</span>
          </div>
          <div className="tile">
            <b>{stats.airtight}</b>
            <span>Sheets cleared</span>
          </div>
          <div className="tile">
            <b>{stats.streak}</b>
            <span>Day streak</span>
          </div>
        </div>

        {/*
         * Your own spread, not the crowd's. We can't honestly say "better than
         * 71% of 4,271 solvers" — that needs every player's result in one
         * place, which means the server side that isn't built. So the question
         * this answers is the one we can actually answer: is today better or
         * worse than how you usually do?
         */}
        <div className="spread">
          <div className="label">Your results so far</div>
          {BANDS.map((b) => {
            const n = stats.spread[b] ?? 0;
            const mine = b === band;
            return (
              <div className="bar" key={b} data-mine={mine}>
                <span className="bar-name">{b}</span>
                <span className="bar-track">
                  <i style={{ width: `${(n / tallest) * 100}%` }} />
                </span>
                <span className="bar-n">
                  {n}
                  {mine && <em>you</em>}
                </span>
              </div>
            );
          })}
        </div>

        {/*
         * The ladder is gated on clearing, and the gate is the point. If a
         * torn sheet still offered "next level" the tear would cost nothing
         * and we would be back to a game you cannot lose.
         */}
        <div className="card-acts">
          {won ? (
            <>
              {rung && (
                <button className="btn" onClick={onNext}>
                  {rung.label}
                </button>
              )}
              <button
                className="btn"
                data-variant={rung ? 'quiet' : undefined}
                onClick={onReplay}
              >
                Replay this level
              </button>
            </>
          ) : (
            <button className="btn" onClick={onReplay}>
              Try level {sheet.level} again
            </button>
          )}
          <button className="btn" data-variant="quiet" onClick={onMap}>
            Back to levels
          </button>
        </div>
        <p className="card-foot">
          {won
            ? (rung?.note ??
              'That is the last level. Come back tomorrow for a fresh set.')
            : status === 'torn'
              ? 'A tear ends the run, but the points stay banked. Look before you pop: the red ones go.'
              : 'Pop yourself a vent early — air escapes through empty bubbles.'}
        </p>
      </div>
    </div>
  );
};

/** Three pips per rung, filled in as you earn them. */
const Stars = ({ got }: { got: number }) => (
  <span className="stars" aria-hidden="true">
    {Array.from({ length: MAX_STARS }, (_, i) => (
      <i key={i} data-on={i < got} />
    ))}
  </span>
);

/**
 * The ladder, drawn.
 *
 * The levels existed before this screen did, but only as a surprise: you found
 * out rung two was there by finishing rung one. Laying the whole climb out
 * changes what the game is asking of you — you can see how far it goes, which
 * rung you are on, and what it cost you to get there. The nodes are bubbles
 * because the trail is a strip of wrap: cleared rungs are popped and carry
 * their number, the one you are on is still inflated, and the rest are flat
 * film you have not reached.
 */
/*
 * Where the roadside bubbles sit, as a share of the trail.
 *
 * Only the outer sixth of each edge is free: a node is about a third of the
 * screen wide and it leans half that again either way, so anything inboard of
 * these would end up underneath one.
 */
const FLORA = [
  { x: 7, y: 9, r: 15 },
  { x: 91, y: 14, r: 10 },
  { x: 4, y: 27, r: 9 },
  { x: 89, y: 33, r: 19 },
  { x: 10, y: 48, r: 12 },
  { x: 93, y: 56, r: 9 },
  { x: 6, y: 68, r: 17 },
  { x: 88, y: 79, r: 11 },
  { x: 12, y: 88, r: 9 },
  { x: 92, y: 94, r: 14 },
];

const LevelMap = ({
  progress,
  today,
  onPlay,
}: {
  progress: Progress;
  today: string;
  onPlay: (level: number) => void;
}) => {
  /* once the last rung is cleared there is no level you are "on" any more */
  const done = progress.unlocked > LEVELS;
  /*
   * How far down the trail you can see.
   *
   * Laying all five out meant the first thing a new player read was the end of
   * the game — a grey node captioned "hardest" sitting there before they had
   * popped a single bubble. That is a spoiler and it is also discouraging: the
   * screen's job is to show you the next step, not the size of the whole
   * climb. So the trail runs out two rungs past wherever you are and fades,
   * and the end of it is something you arrive at rather than something you are
   * shown.
   */
  const horizon = Math.min(LEVELS, progress.unlocked + 2);
  const rungs = Array.from({ length: horizon }, (_, i) => i + 1);
  const stars = Array.from(
    { length: LEVELS },
    (_, i) => rungAt(progress, i + 1).best
  ).reduce((a, b) => a + b, 0);
  const banked = totalPoints(progress);

  const open = useRef<HTMLButtonElement | null>(null);
  /* land on the rung you are actually playing, however long the trail gets */
  useEffect(() => {
    open.current?.scrollIntoView({ block: 'center' });
  }, []);

  const more = !done && horizon < LEVELS;

  /*
   * The road, measured rather than guessed.
   *
   * A straight line down the middle of the screen says "list". A road that
   * bends around each stop says "journey", which is the whole trick behind a
   * level map — and it is why the nodes lean off centre at all. Drawing the
   * curve means knowing where the nodes actually landed, and under a flexible
   * layout nothing but the browser knows that, so we ask it and then draw.
   */
  const rowsRef = useRef<HTMLDivElement | null>(null);
  const [road, setRoad] = useState<{ w: number; h: number; d: string } | null>(
    null
  );
  useEffect(() => {
    const rows = rowsRef.current;
    if (!rows) return;
    const draw = () => {
      const box = rows.getBoundingClientRect();
      const stops = Array.from(rows.querySelectorAll('.node')).map((node) => {
        const at = node.getBoundingClientRect();
        return {
          x: at.left - box.left + at.width / 2,
          y: at.top - box.top + at.height / 2,
        };
      });
      const last = stops[stops.length - 1];
      if (!last) return;
      /* when there is more ladder than you can see, the road runs off the
       * bottom edge and the fade takes it from there */
      const all = more ? [...stops, { x: last.x, y: box.height }] : stops;
      let d = `M ${all[0]!.x.toFixed(1)} ${all[0]!.y.toFixed(1)}`;
      for (let i = 1; i < all.length; i++) {
        const from = all[i - 1]!;
        const to = all[i]!;
        /* control points pulled straight down and straight up, which is what
         * makes each bend an S rather than a corner */
        const bend = ((to.y - from.y) * 0.55).toFixed(1);
        d +=
          ` C ${from.x.toFixed(1)} ${(from.y + +bend).toFixed(1)},` +
          ` ${to.x.toFixed(1)} ${(to.y - +bend).toFixed(1)},` +
          ` ${to.x.toFixed(1)} ${to.y.toFixed(1)}`;
      }
      setRoad({ w: box.width, h: box.height, d });
    };
    draw();
    /* rows move when the gauge appears, when the phone turns, when the
     * keyboard opens — redraw on any of it rather than only on mount */
    const watch = new ResizeObserver(draw);
    watch.observe(rows);
    return () => watch.disconnect();
  }, [more, progress]);

  return (
    <div className="map">
      <div className="map-trail">
        {/* the road is drawn on the rows, not the scroll area, so it ends
            where the levels end instead of running off into empty paper */}
        <div className="map-rows" data-more={more} ref={rowsRef}>
          {/*
           * Roadside. Stray bubbles that never made it onto a sheet, sitting
           * out at the margins where no node or road can reach them.
           *
           * Hand-placed rather than random: the map redraws on every resize
           * and scenery that moved each time would read as a glitch. They are
           * the only thing on this screen that is pure decoration, which is
           * also why they are this faint.
           */}
          <div className="map-flora" aria-hidden="true">
            {FLORA.map((it, i) => (
              <i
                key={i}
                style={
                  {
                    left: `${it.x}%`,
                    top: `${it.y}%`,
                    '--size': `${it.r}px`,
                  } as CSSProperties
                }
              />
            ))}
          </div>
          {road && (
            <svg
              className="map-road"
              viewBox={`0 0 ${road.w} ${road.h}`}
              width={road.w}
              height={road.h}
              aria-hidden="true"
            >
              {/* a band of film, then the perforations running down it */}
              <path className="road-bed" d={road.d} />
              <path className="road-dots" d={road.d} />
            </svg>
          )}
          {rungs.map((level) => {
            const rung = rungAt(progress, level);
            const grid = gridForLevel(level);
            const cleared = rung.clears > 0;
            const locked = level > progress.unlocked;
            const here = !done && level === progress.unlocked;
            /* the next rung tells you its size, because that is the decision
             * in front of you. Anything past it is still just a shape. */
            const fogged = level > progress.unlocked + 1;
            /*
             * The slow road up, shown only once there is something on it — and
             * never on the last level, where there is no next rung for points
             * to buy. Letting them buy one there would finish the ladder for a
             * player who never cleared its last sheet.
             */
            const toll = here && rung.points > 0 && level < LEVELS;
            const owed = unlockCost(level) - rung.points;
            return (
              <div
                className="map-row"
                key={level}
                /* every stop sits off to one side of the last, by an uneven
                 * amount, because a perfectly regular zig-zag reads as a
                 * pattern and a slightly irregular one reads as terrain */
                style={
                  { '--lean': [-1, 0.9, -0.55, 1][level % 4] } as CSSProperties
                }
              >
                <button
                  ref={here ? open : null}
                  className="node"
                  data-state={locked ? 'locked' : cleared ? 'done' : 'open'}
                  data-here={here}
                  /* the far stop sits back in the distance, which is how a
                   * road says "further away" without saying how much further */
                  data-far={fogged}
                  disabled={locked}
                  onClick={() => onPlay(level)}
                  aria-label={
                    locked
                      ? `Level ${level}, locked — clear level ${level - 1} first`
                      : `Level ${level}, ${grid} by ${grid}${
                          cleared
                            ? `, cleared, ${rung.best} of ${MAX_STARS} stars`
                            : ', not cleared yet'
                        }`
                  }
                >
                  <span className="node-bubble">
                    <span className="node-n">{level}</span>
                  </span>
                  <span className="node-meta">
                    {/*
                     * Stars appear when they have been earned and not before.
                     * Three empty slots on a rung nobody has played is either
                     * decoration or a lie depending on how closely you look —
                     * and on the lime node the empty ones read as filled.
                     */}
                    {cleared && <Stars got={rung.best} />}
                    {!fogged && (
                      <em>
                        {grid}&times;{grid}
                      </em>
                    )}
                  </span>
                </button>

                {toll && (
                  <div className="node-gauge">
                    <div
                      className="gauge"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={unlockCost(level)}
                      aria-valuenow={rung.points}
                      aria-label={`Points towards unlocking level ${level + 1}`}
                    >
                      <span
                        style={{
                          width: `${unlockShare(progress, level) * 100}%`,
                        }}
                      />
                    </div>
                    {/*
                     * One number and what it buys.
                     *
                     * This used to read "155 / 900 opens the next", which is
                     * three things to work out before you learn anything: that
                     * they are points, that the gap between them is what
                     * matters, and what "the next" is. The bar already says
                     * what share is done, so the words only have to say what
                     * is left and what it gets you.
                     */}
                    <em>
                      {commas(owed)} more points unlocks level {level + 1}
                    </em>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="map-foot">
        <div className="label">
          {prettyDay(today)} &middot; new sheets today
        </div>
        {/*
         * Points and stars, not "two of five cleared". A fraction with a
         * denominator in it is the same spoiler as the grey node was: it tells
         * you how long the game is before you have played it. These two
         * numbers only ever go up, which is the thing worth watching anyway.
         */}
        <div className="map-sum">
          {done && <b className="map-done">Every level cleared</b>}
          <b>{commas(banked)}</b> points &middot; <b>{stars}</b>{' '}
          {stars === 1 ? 'star' : 'stars'}
        </div>
      </div>
    </div>
  );
};

export const App = () => {
  const today = useMemo(() => dayKey(new Date()), []);
  /* worked out once: generating a sheet is real arithmetic, not a lookup */
  const first = useMemo(() => sheetForLevel(today, 1), [today]);
  const [sheet, setSheet] = useState<Sheet>(first);
  const [run, setRun] = useState<Run>(() => ({
    board: newBoard(first),
    order: [],
    status: 'playing',
  }));
  const [armed, setArmed] = useState<number | null>(null);
  const [wobbling, setWobbling] = useState<number[]>([]);
  const [popping, setPopping] = useState<number | null>(null);
  const [tearing, setTearing] = useState<number[]>([]);
  const [shake, setShake] = useState(false);
  const [sound, setSound] = useState(!isMuted());
  /*
   * The running score, held in a ref and only mirrored into state for the
   * number on screen. A chain plays out over several frames and several
   * timers, and a score accumulated in state would be adding to whatever copy
   * the closure happened to capture.
   */
  const earned = useRef({ pts: 0, defused: 0 });
  const [livePts, setLivePts] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [stats, setStats] = useState<Stats>(() => load());
  const [progress, setProgress] = useState<Progress>(loadProgress);
  /* the map is the front door: you choose a rung, you don't get handed one */
  const [view, setView] = useState<'map' | 'play'>('map');
  const [card, setCard] = useState(false);
  const timers = useRef<number[]>([]);
  /* held only while a chain is still ripping, so you cannot pop over it */
  const busy = useRef(false);

  const after = (ms: number, fn: () => void) => {
    timers.current.push(window.setTimeout(fn, ms));
  };

  const score = tally(run.board);
  const isOver = run.status !== 'playing';
  const won = run.status === 'cleared';

  /**
   * What popping the armed bubble would do: who takes its air, what tears
   * immediately, and what the chain reaction takes down after that. Showing
   * the whole blast radius rather than only the first casualty is what makes
   * the chain a decision instead of a nasty surprise.
   */
  const preview = useMemo(() => {
    const empty = {
      taking: [] as number[],
      fatal: [] as number[],
      chain: [] as number[],
    };
    if (armed === null || isOver) return empty;
    if (run.board.state[armed] !== AIR) return empty;

    const waves = blastWaves(sheet, run.board, armed);
    const fatal = waves[0] ?? [];
    const chain = waves.slice(1).flat();
    const doomed = new Set([...fatal, ...chain]);
    const taking = neighboursFor(sheet.grid)[armed]!.filter(
      (n) => run.board.state[n] === AIR && !doomed.has(n)
    );
    return { taking, fatal, chain };
  }, [armed, isOver, run.board, sheet]);

  const pop = useCallback(
    (cell: number) => {
      if (run.status !== 'playing' || busy.current) return;
      if (run.board.state[cell] !== AIR) return;

      const frames = resolvePop(sheet, run.board, cell);
      const tension = Math.min(1, run.board.pressure[cell]! / sheet.cap[cell]!);
      const nextOrder = [...run.order, cell];

      /*
       * Score the pop against the position it was played into, before any of
       * it moves. Afterwards the board no longer knows the bubble was full or
       * that the sheet was crowded, and both are what is being paid for.
       */
      const tore = frames.some((f) => f.torn.length > 0);
      const defused = isDefuse(
        sheet.cap[cell]!,
        run.board.pressure[cell]!,
        tally(run.board).left,
        sheet.cells
      );
      const gained = popPoints(defused, !tore);
      earned.current = {
        pts: earned.current.pts + gained,
        defused: earned.current.defused + (gained > POP_POINTS ? 1 : 0),
      };
      setLivePts(earned.current.pts);

      playPop(tension);
      buzz(8);
      setPopping(cell);
      setArmed(null);
      // long enough for the shock ring to finish travelling
      after(360, () => setPopping(null));

      const takers = neighboursFor(sheet.grid)[cell]!.filter(
        (n) => run.board.state[n] === AIR
      );
      setWobbling(takers);
      after(380, () => setWobbling([]));

      /*
       * Settle up here rather than in an effect. The final position is already
       * known the moment you click, and scoring it from a click is scored once
       * — scoring it from a state change has to defend itself against every
       * re-render that follows.
       */
      const last = frames[frames.length - 1]!.board;
      const end = tally(last);
      const ending: Status =
        end.torn > 0
          ? 'torn'
          : end.left === 0
            ? 'cleared'
            : safePops(sheet, last).length === 0
              ? 'stuck'
              : 'playing';

      /*
       * The position is settled the instant you click, but it is handed to the
       * screen one wave at a time. This matters more now than it did when a
       * tear was survivable: the chain *is* the ending, so it has to be
       * watchable. You get to see the damage travel and understand what you
       * did, rather than the board simply going dark.
       */
      let ripped: number[] = [];
      frames.forEach((frame, k) => {
        const show = () => {
          setRun({
            board: frame.board,
            order: nextOrder,
            /* the verdict lands only on the final frame — mid-cascade the run
             * is still notionally alive, which is what keeps the cells drawn */
            status: k === frames.length - 1 ? ending : 'playing',
          });
          if (frame.torn.length === 0) return;
          ripped = [...ripped, ...frame.torn];
          setTearing(ripped);
          playBurst();
          buzz(26);
          setShake(true);
          after(430, () => setShake(false));
        };
        if (k === 0) show();
        else after(k * WAVE, show);
      });

      if (frames.length > 1) {
        busy.current = true;
        after(frames.length * WAVE + 420, () => {
          /* the holes stay torn; only the ripping animation is cleared */
          setTearing([]);
          busy.current = false;
        });
      }

      if (ending === 'playing') return;

      /*
       * The two bonuses only land on a clean sheet, which is what makes a tear
       * expensive: it costs the bubble, and then it costs every point the
       * finish would have paid.
       */
      const clean = ending === 'cleared';
      const clear = clean ? clearBonus(sheet.level) : 0;
      const firstGo =
        clean && rungAt(progress, sheet.level).run <= 1
          ? firstGoBonus(sheet.level)
          : 0;
      const total = earned.current.pts + clear + firstGo;

      setResult({
        popped: earned.current.pts,
        defused: earned.current.defused,
        clear,
        firstGo,
        total,
      });
      setStats(
        record({
          day: sheet.day,
          level: sheet.level,
          cleared: end.cleared,
          cells: sheet.cells,
          runPoints: total,
        })
      );
      /* every run banks what it earned; only a clear opens the rung outright */
      setProgress(
        noteFinish({ level: sheet.level, score: total, cleared: clean })
      );

      const settled = frames.length * WAVE;
      if (ending === 'cleared') after(settled + 300, playClear);
      // let the last wave land and the sheet stop shaking before the card
      after(settled + (ending === 'torn' ? 1000 : 700), () => setCard(true));
    },
    [progress, run.board, run.order, run.status, sheet]
  );

  const start = useCallback((next: Sheet) => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    busy.current = false;
    /* counted on the way in, not on the way out: a run you walked away from
     * still used up a go, and the stars have to mean "first time" honestly */
    setProgress(noteAttempt(next.level));
    setSheet(next);
    setRun({ board: newBoard(next), order: [], status: 'playing' });
    /* points are per sheet: a level you re-enter starts you at nothing, and
     * what you earned last time is already banked on the rung */
    earned.current = { pts: 0, defused: 0 };
    setLivePts(0);
    setArmed(null);
    setWobbling([]);
    setPopping(null);
    setTearing([]);
    setShake(false);
    setResult(null);
    setCard(false);
  }, []);

  /** Up a rung: a board one size bigger with less room to move the air. */
  const nextLevel = useCallback(() => {
    start(sheetForLevel(today, sheet.level + 1));
  }, [sheet.level, start, today]);

  /** Same sheet again. */
  const replay = useCallback(() => {
    start(sheetForLevel(today, sheet.level));
  }, [sheet.level, start, today]);

  /** Jump to any rung the map lets you tap. */
  const launch = useCallback(
    (level: number) => {
      start(sheetForLevel(today, level));
      setView('play');
    },
    [start, today]
  );

  const toMap = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    busy.current = false;
    setCard(false);
    setView('map');
  }, []);

  const toggleSound = () => {
    const next = !sound;
    setSound(next);
    setMuted(!next);
  };

  const hint = (() => {
    if (run.status === 'cleared')
      return 'Every single one. Not a tear on the sheet.';
    if (run.status === 'torn')
      return `One tore on pop ${run.order.length}. That's the run.`;
    if (run.status === 'stuck')
      return 'Nothing safe left to pop. Every bubble here would tear.';

    /* the warning, and it is now a warning about losing rather than a price */
    const doomed = preview.fatal.length + preview.chain.length;
    if (doomed > 0) {
      if (preview.chain.length > 0)
        return `That tears ${doomed} in a chain. It would end the run.`;
      return 'The red one tears, and a tear ends the run.';
    }

    const n = score.cleared;
    /* the rules, taught on the opening board and never repeated after it */
    if (sheet.level === 1) {
      if (n === 0)
        return 'Pop a bubble. Its air moves into the ones beside it.';
      if (n === 1) return 'Warm bubbles have one pop of room left.';
      if (n === 2)
        return 'Orange is full. Feed it again and it tears — run over.';
      if (n === 4)
        return 'Pop the orange ones early, before anything feeds them.';
      /* the bonus is taught where the habit is taught, not on a rules screen */
      if (n === 5)
        return `An orange one popped early is worth ${POP_POINTS + DEFUSE_POINTS} instead of ${POP_POINTS}.`;
      if (n === 7)
        return 'Air escapes through empty ones. Pop yourself a vent.';
    }
    const free = safePops(sheet, run.board).length;
    if (free === 1) return 'One safe pop left on the board. Find it.';
    if (free <= 3) return `Only ${free} safe pops left.`;
    return `Clear all ${spell(sheet.cells)} without a tear.`;
  })();

  return (
    <div className="stage">
      <div className="shell">
        <header className="flex items-start justify-between gap-3">
          <div>
            <div className="wordmark">Airtight</div>
            <div className="label mt-1.5">
              {view === 'map'
                ? 'Pick a level'
                : `${prettyDay(today)} · Level ${sheet.level}`}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {view === 'play' && (
              <button
                className="pill"
                onClick={toMap}
                aria-label="Back to the level map"
              >
                Levels
              </button>
            )}
            <button
              className="pill"
              onClick={toggleSound}
              aria-label={sound ? 'Mute' : 'Unmute'}
            >
              {sound ? 'Sound on' : 'Sound off'}
            </button>
          </div>
        </header>

        {view === 'map' ? (
          <LevelMap progress={progress} today={today} onPlay={launch} />
        ) : (
          <>
            <div className="flex flex-1 items-center">
              <div
                className="sheet w-full"
                data-shake={shake}
                /* one number drives the columns, the seams, the padding and the
                 * debossed order marks, so every board size stays in proportion */
                style={{ '--grid': sheet.grid } as CSSProperties}
              >
                <div
                  className="grid"
                  role="group"
                  aria-label={`Level ${sheet.level} sheet, ${sheet.grid} by ${sheet.grid}`}
                >
                  {Array.from({ length: sheet.cells }, (_, i) => {
                    const cellState = run.board.state[i]!;
                    const cap = sheet.cap[i]!;
                    const pressure = run.board.pressure[i]!;
                    const tension = Math.min(1, pressure / cap);
                    const state =
                      cellState === TORN
                        ? 'burst'
                        : cellState === POPPED
                          ? 'popped'
                          : 'full';
                    // Which pop this was. Debossed into the spent film so you can
                    // retrace your route — and see where it went wrong.
                    const nth = run.order.indexOf(i) + 1;
                    const headroom = cap - pressure;

                    return (
                      <button
                        key={i}
                        className="cell"
                        data-state={state}
                        data-full={cellState === AIR && pressure >= cap}
                        data-armed={
                          preview.fatal.includes(i)
                            ? 'danger'
                            : preview.chain.includes(i)
                              ? 'chain'
                              : armed === i
                                ? /*
                                   * Stays lime even when the pop would cost you.
                                   * Its job is only "you are here", and it has to
                                   * be findable among sixty-four at a glance — a
                                   * third shade of red next to the casualties made
                                   * it impossible to tell which one you were on.
                                   * The warning is carried by them, not by it.
                                   */
                                  'self'
                                : preview.taking.includes(i)
                                  ? 'taking'
                                  : undefined
                        }
                        data-wobble={wobbling.includes(i)}
                        data-popping={popping === i}
                        data-bursting={tearing.includes(i)}
                        data-last={nth > 0 && nth === score.cleared}
                        style={
                          {
                            '--d': footprint(cap),
                            '--t': tension.toFixed(2),
                            '--warn-a': warning(cap, pressure).toFixed(2),
                          } as CSSProperties
                        }
                        disabled={cellState !== AIR || isOver}
                        onPointerEnter={() => setArmed(i)}
                        onPointerLeave={() =>
                          setArmed((a) => (a === i ? null : a))
                        }
                        onPointerDown={() => setArmed(i)}
                        /* keyboard gets the same look-before-you-leap as a cursor */
                        onFocus={() => setArmed(i)}
                        onBlur={() => setArmed((a) => (a === i ? null : a))}
                        onClick={() => pop(i)}
                        aria-label={
                          cellState === TORN
                            ? `Bubble ${i + 1}, torn open — lost`
                            : cellState === POPPED
                              ? `Bubble ${i + 1}, cleared ${ordinal(nth)}`
                              : headroom <= 0
                                ? `Bubble ${i + 1}, full — one more pop tears it`
                                : `Bubble ${i + 1}, room for ${headroom} more ${
                                    headroom === 1 ? 'pop' : 'pops'
                                  }`
                        }
                      >
                        <span className="weld">
                          <span className="dome" />
                          <span className="dimple" />
                          {cellState === POPPED && (
                            <span className="stamp" aria-hidden="true">
                              {nth}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <footer className="flex flex-col gap-2.5">
              <div className="flex items-end justify-between gap-4">
                <div>
                  {isOver && (
                    <div className="label mb-1.5">
                      {grade(score.cleared, sheet.cells)}
                    </div>
                  )}
                  <div
                    className="tally"
                    aria-label={`${score.cleared} of ${sheet.cells} cleared, ${score.torn} torn`}
                  >
                    {String(score.cleared).padStart(2, '0')}
                    <span className="tally-of"> / {sheet.cells}</span>
                    {score.torn > 0 && (
                      <span className="tally-torn">{score.torn} torn</span>
                    )}
                    {/* the points tick up as you pop, so the earning is
                        something you watch rather than something you are told
                        about once the sheet is already over */}
                    <span className="tally-pts">{commas(livePts)} pts</span>
                  </div>
                </div>
                <p
                  className="hint flex-1 text-right"
                  role="status"
                  aria-live="polite"
                >
                  {hint}
                </p>
              </div>
              {/*
               * One track, both halves of the story: how much you saved, and how
               * much you lost, against the same board.
               */}
              <div
                className="meter"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={sheet.cells}
                aria-valuenow={score.cleared}
                aria-label="Bubbles cleared"
              >
                <span
                  style={{ width: `${(score.cleared / sheet.cells) * 100}%` }}
                />
                <i
                  style={{
                    left: `${(score.cleared / sheet.cells) * 100}%`,
                    width: `${(score.torn / sheet.cells) * 100}%`,
                  }}
                />
              </div>
              {/*
               * With the card dismissed, the same choices stay on the page. Nobody
               * should have to reopen a dialog they closed on purpose to find the
               * button that carries on.
               */}
              {isOver && !card && (
                <div className="endbar">
                  {won && nextRung(sheet.level) ? (
                    <button className="btn" onClick={nextLevel}>
                      {nextRung(sheet.level)!.label}
                    </button>
                  ) : won ? null : (
                    <button className="btn" onClick={replay}>
                      Try again
                    </button>
                  )}
                  {result && (
                    <button
                      className="btn"
                      data-variant="quiet"
                      onClick={() => setCard(true)}
                    >
                      Stats
                    </button>
                  )}
                  <button className="btn" data-variant="quiet" onClick={toMap}>
                    Levels
                  </button>
                </div>
              )}
            </footer>
          </>
        )}
      </div>

      {card && result && (
        <ResultCard
          sheet={sheet}
          cleared={score.cleared}
          status={run.status}
          result={result}
          stats={stats}
          stars={rungAt(progress, sheet.level).best}
          progress={progress}
          onNext={nextLevel}
          onReplay={replay}
          onMap={toMap}
          onClose={() => setCard(false)}
        />
      )}
    </div>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
