import './index.css';

import { requestExpandedMode } from '@devvit/web/client';
import { StrictMode, useMemo, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import { dayKey, prettyDay, sheetForLevel, spell } from '../shared/puzzle';

/** Matches the game exactly, so the cover and the board are the same object. */
const footprint = (cap: number) => {
  const steps = ['66%', '75%', '84%', '90%', '95%', '100%'];
  return steps[Math.min(steps.length - 1, Math.max(0, cap - 1))]!;
};

const warning = (cap: number, pressure: number) => {
  const headroom = cap - pressure;
  if (headroom <= 0) return 1;
  if (headroom === 1) return 0.5;
  return 0;
};

export const Splash = () => {
  const today = useMemo(() => dayKey(new Date()), []);
  /* the opening rung of today's ladder — the board you actually land on */
  const sheet = useMemo(() => sheetForLevel(today, 1), [today]);

  return (
    <div className="stage cover">
      <div className="cover-copy">
        <div className="label">{prettyDay(today)}</div>
        <div className="cover-mark">Airtight</div>
        <p className="cover-hook">
          Pop all {spell(sheet.cells)}. One tear ends it.
        </p>
        <button
          className="btn cover-cta"
          onClick={(e) => requestExpandedMode(e.nativeEvent, 'game')}
        >
          Pop today&rsquo;s sheet
        </button>
        <div className="label cover-foot">New sheet every day</div>
      </div>

      {/*
       * Not decoration: this is genuinely today's sheet, untouched. The cover
       * is a look at the puzzle you are about to play, and it is cropped by
       * the card edge so it reads as a roll of wrap carrying on past the frame.
       */}
      <div className="cover-art" aria-hidden="true">
        <div className="sheet" style={{ '--grid': sheet.grid } as CSSProperties}>
          <div className="grid">
            {Array.from({ length: sheet.cells }, (_, i) => {
              const cap = sheet.cap[i]!;
              const pressure = sheet.start[i]!;
              return (
                <span
                  key={i}
                  className="cell"
                  data-state="full"
                  data-full={pressure >= cap}
                  style={
                    {
                      '--d': footprint(cap),
                      '--t': Math.min(1, pressure / cap).toFixed(2),
                      '--warn-a': warning(cap, pressure).toFixed(2),
                    } as CSSProperties
                  }
                >
                  <span className="weld">
                    <span className="dome" />
                  </span>
                </span>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Splash />
  </StrictMode>
);
