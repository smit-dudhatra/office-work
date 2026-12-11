import { useState } from 'react';
import { NEAR_MAX, NEAR_MIN, NEAR_PCT, NEAR_STEP } from '../lib/daily.js';

const NEAR_KEY = 'daily-near-pct';

const clean = (value) => Math.round(Math.min(NEAR_MAX, Math.max(NEAR_MIN, value)) * 100) / 100;

function readNear() {
  try {
    const saved = localStorage.getItem(NEAR_KEY);
    const value = saved === null ? NaN : Number(saved);
    return Number.isFinite(value) ? clean(value) : NEAR_PCT;
  } catch {
    return NEAR_PCT;
  }
}

/** The near-high / near-low threshold in % (NEAR_MIN to NEAR_MAX), remembered in this browser. Returns [pct, setPct]. */
export function useNearPct() {
  const [pct, setPct] = useState(readNear);
  function choose(next) {
    const value = clean(next);
    setPct(value);
    try {
      localStorage.setItem(NEAR_KEY, String(value));
    } catch {
      // Not remembered; the slider still moves
    }
  }
  return [pct, choose];
}

/**
 * One slider for how close to today's high or low the LTP counts as near: it sets the Daily analysis table's
 * Near To High / Near To Low rows and the Daily candle chart's Today High / Today Low badges alike.
 */
export default function NearThreshold({ value, onChange }) {
  return (
    <section className="near-bar" aria-label="Near today's high or low">
      <label className="decay-slider">
        <span className="near-bar-label">Near today&apos;s high / low within</span>
        <input
          type="range"
          min={NEAR_MIN}
          max={NEAR_MAX}
          step={NEAR_STEP}
          value={value}
          aria-valuetext={`${value.toFixed(2)}%`}
          onChange={(event) => onChange(Number(event.target.value))}
        />
        <output className="decay-value">{value.toFixed(2)}%</output>
      </label>
      <span className="near-bar-note">
        of the LTP: badges the table&apos;s Near To High / Low and the chart&apos;s Today High / Low
      </span>
    </section>
  );
}
