import {
  isOnDisplay,
  lastIndexAtOrBefore,
  sampleCursor,
  type CursorClick,
  type CursorTrack,
} from "@shared/cursor-track";

const TAU_PER_SMOOTHING_MS = 2;
const MAX_PIN_SIGMA_MS = 80;
const BELL_REACH_SIGMAS = 5;
const KNOT_SPACING_SIGMAS = 0.5;
const COALESCE_CLICKS_MS = 1;

function zeroPhaseFilter(track: CursorTrack, tau: number): CursorTrack {
  const x = track.x.slice();
  const y = track.y.slice();
  const n = track.t.length;
  const gain = (i: number, j: number): number =>
    !isOnDisplay({ x: track.x[i], y: track.y[i] }) || !isOnDisplay({ x: track.x[j], y: track.y[j] })
      ? 1
      : 1 - Math.exp(-Math.abs(track.t[i] - track.t[j]) / tau);
  for (let i = 1; i < n; i++) {
    const k = gain(i, i - 1);
    x[i] = x[i - 1] + (x[i] - x[i - 1]) * k;
    y[i] = y[i - 1] + (y[i] - y[i - 1]) * k;
  }
  for (let i = n - 2; i >= 0; i--) {
    const k = gain(i, i + 1);
    x[i] = x[i + 1] + (x[i] - x[i + 1]) * k;
    y[i] = y[i + 1] + (y[i] - y[i + 1]) * k;
  }
  return { ...track, x, y };
}

function withKnots(track: CursorTrack, extra: number[]): CursorTrack {
  const fresh = [...new Set(extra)]
    .filter((ms) => {
      const i = lastIndexAtOrBefore(track.t, ms);
      return i < 0 || track.t[i] !== ms;
    })
    .sort((a, b) => a - b);
  if (fresh.length === 0) return track;
  const t: number[] = [];
  const x: number[] = [];
  const y: number[] = [];
  let i = 0;
  let j = 0;
  while (i < track.t.length || j < fresh.length) {
    if (j >= fresh.length || (i < track.t.length && track.t[i] <= fresh[j])) {
      t.push(track.t[i]);
      x.push(track.x[i]);
      y.push(track.y[i]);
      i++;
    } else {
      const p = sampleCursor(track, fresh[j])!;
      t.push(fresh[j]);
      x.push(p.x);
      y.push(p.y);
      j++;
    }
  }
  return { ...track, t, x, y };
}

function solve(matrix: number[][], rhs: number[][]): number[][] {
  const m = rhs.length;
  const a = matrix.map((row, i) => [...row, ...rhs[i]]);
  for (let col = 0; col < m; col++) {
    let pivot = col;
    for (let r = col + 1; r < m; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    for (let r = 0; r < m; r++) {
      if (r === col) continue;
      const f = a[r][col] / a[col][col];
      for (let c = col; c < a[r].length; c++) a[r][c] -= f * a[col][c];
    }
  }
  return a.map((row, i) => row.slice(m).map((v) => v / a[i][i]));
}

function pinnable(track: CursorTrack, click: CursorClick): boolean {
  if (!isOnDisplay(click)) return false;
  const i = lastIndexAtOrBefore(track.t, click.t);
  const near = [Math.max(0, i), Math.min(track.t.length - 1, i + 1)];
  return near.every((k) => isOnDisplay({ x: track.x[k], y: track.y[k] }));
}

/**
 * The pointer path the cursor overlay and the follow camera both read: a zero-phase
 * exponential filter, bent through every click so the smoothed pointer is exactly on the
 * click point at the click's instant. Pure; clicks are only pinned when they were captured.
 */
export function smoothCursorTrack(track: CursorTrack, smoothing: number): CursorTrack {
  const tau = smoothing * TAU_PER_SMOOTHING_MS;
  if (tau <= 0 || track.t.length === 0) return track;
  const filtered = zeroPhaseFilter(track, tau);
  if (!track.clicksAvailable || track.clicks.length === 0) return filtered;

  const sigma = Math.min(MAX_PIN_SIGMA_MS, tau);
  const reach = BELL_REACH_SIGMAS * sigma;
  const sorted = [...track.clicks].sort((a, b) => a.t - b.t);
  const clicks: CursorClick[] = [];
  for (const c of sorted) {
    if (clicks.length && c.t - clicks[clicks.length - 1].t < COALESCE_CLICKS_MS) continue;
    clicks.push(c);
  }
  const knotCount = Math.round(BELL_REACH_SIGMAS / KNOT_SPACING_SIGMAS);
  const knots: number[] = [];
  for (const c of clicks) {
    for (let k = -knotCount; k <= knotCount; k++) {
      const ms = c.t + k * KNOT_SPACING_SIGMAS * sigma;
      if (ms >= filtered.t[0] && ms <= filtered.t[filtered.t.length - 1]) knots.push(ms);
    }
  }
  const base = withKnots(filtered, knots);

  const pins = clicks.filter((c) => pinnable(base, c));
  const x = base.x.slice();
  const y = base.y.slice();
  const weight = (dt: number): number => Math.exp(-(dt * dt) / (2 * sigma * sigma));
  let from = 0;
  while (from < pins.length) {
    let to = from + 1;
    while (to < pins.length && pins[to].t - pins[to - 1].t <= 2 * reach) to++;
    const group = pins.slice(from, to);
    from = to;
    const gram = group.map((a) => group.map((b) => weight(a.t - b.t)));
    const residual = group.map((c) => {
      const p = sampleCursor(base, c.t)!;
      return [c.x - p.x, c.y - p.y];
    });
    const amplitude = solve(gram, residual);
    const lo = lastIndexAtOrBefore(base.t, group[0].t - reach) + 1;
    for (
      let i = Math.max(0, lo - 1);
      i < base.t.length && base.t[i] <= group[group.length - 1].t + reach;
      i++
    ) {
      if (!isOnDisplay({ x: base.x[i], y: base.y[i] })) continue;
      group.forEach((c, k) => {
        const w = weight(base.t[i] - c.t);
        x[i] += amplitude[k][0] * w;
        y[i] += amplitude[k][1] * w;
      });
      x[i] = Math.min(1, Math.max(0, x[i]));
      y[i] = Math.min(1, Math.max(0, y[i]));
    }
  }
  return { ...base, x, y };
}
