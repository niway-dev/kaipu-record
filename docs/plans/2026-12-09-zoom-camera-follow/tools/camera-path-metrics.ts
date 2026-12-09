// Usage and metric definitions: ../outcomes.md
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const USAGE =
  "usage: --repo <checkout> --track <cursor.json> --duration <s> [--sensitivity 50] [--cursor-smoothing 50]";
const KNOWN = new Set(["--repo", "--track", "--duration", "--sensitivity", "--cursor-smoothing"]);
const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i];
  const value = process.argv[i + 1];
  if (!KNOWN.has(key) || value === undefined || value.startsWith("--")) {
    console.error(`bad argument: ${key}\n${USAGE}`);
    process.exit(2);
  }
  args.set(key, value);
}
const repo = resolve(args.get("--repo") ?? ".");
const trackPath = args.get("--track");
const duration = Number(args.get("--duration"));
const sensitivity = Number(args.get("--sensitivity") ?? 50);
const cursorSmoothing = Number(args.get("--cursor-smoothing") ?? 50);
if (!trackPath || !(duration > 0)) {
  console.error(USAGE);
  process.exit(2);
}

const src = join(repo, "apps/kaipu-record/src");
const { parseCursorTrack, sampleCursor } = await import(join(src, "shared/cursor-track.ts"));
const zoomDir = join(src, "renderer/src/features/video-editor/zoom");
const { detectZoomSegments } = await import(join(zoomDir, "detect-zoom-segments.ts"));
const { buildCameraPath } = await import(join(zoomDir, "camera-path.ts"));
const { smoothCursorTrack } = await import(
  join(src, "renderer/src/features/video-editor/cursor/smooth-cursor-track.ts")
);

const track = parseCursorTrack(readFileSync(trackPath, "utf8"));
if (!track) {
  console.error(`cannot parse ${trackPath}`);
  process.exit(2);
}
const segments = detectZoomSegments(track, duration, sensitivity);
const cameraTrack = smoothCursorTrack(track, cursorSmoothing);
const path = buildCameraPath(segments, cameraTrack, duration);
const { fps, cx, cy, scale } = path;
const n = scale.length;

const ZOOMED = 1.02;
const FULL = 0.9;
const RAMP_END = 0.99;
const POINTER_MOVING = 0.05;
const CAMERA_MOVING = 0.01;
const PUMP_GAP = 3;

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (x: number | null, d = 3): number | null =>
  x === null ? null : Math.round(x * 10 ** d) / 10 ** d;

const pointer: { x: number; y: number }[] = [];
for (let i = 0; i < n; i++) {
  pointer.push(sampleCursor(cameraTrack, (i / fps) * 1000) ?? { x: 0.5, y: 0.5 });
}

const stretches: { i: number; j: number }[] = [];
for (let i = 0; i < n; i++) {
  if (scale[i] <= ZOOMED) continue;
  let j = i;
  while (j + 1 < n && scale[j + 1] > ZOOMED) j++;
  stretches.push({ i, j });
  i = j;
}

const peaks: number[] = [];
const holds: number[] = [];
const rampIn: number[] = [];
const rampOut: number[] = [];
const outPeakAt: number[] = [];
let fullFrames = 0;
let pointerVisible = 0;
let movingPointerFrames = 0;
let followingFrames = 0;

for (const { i, j } of stretches) {
  let peak = 0;
  for (let k = i; k <= j; k++) peak = Math.max(peak, scale[k]);
  peaks.push(peak);
  holds.push((j - i + 1) / fps);
  const lnFull = FULL * Math.log(peak);
  const lnRamp = RAMP_END * Math.log(peak);
  let a = i;
  while (a < j && Math.log(scale[a]) < lnFull) a++;
  let b = j;
  while (b > i && Math.log(scale[b]) < lnFull) b--;
  let ra = i;
  while (ra < j && Math.log(scale[ra]) < lnRamp) ra++;
  let rb = j;
  while (rb > i && Math.log(scale[rb]) < lnRamp) rb--;
  rampIn.push((ra - i) / fps);
  rampOut.push((j - rb) / fps);
  if (j - rb >= 3) {
    const speed = (k: number): number => Math.abs(Math.log(scale[k + 1]) - Math.log(scale[k]));
    let best = rb;
    for (let k = rb + 1; k < j; k++) if (speed(k) > speed(best)) best = k;
    outPeakAt.push((best - rb) / (j - rb));
  }
  for (let k = Math.max(a, 1); k <= b; k++) {
    fullFrames++;
    const half = 0.5 / scale[k];
    const p = pointer[k];
    if (Math.abs(p.x - cx[k]) <= half && Math.abs(p.y - cy[k]) <= half) pointerVisible++;
    const ph = 0.5 / peak;
    const c = (v: number): number => Math.min(1 - ph, Math.max(ph, v));
    const q = pointer[k - 1];
    const pv = Math.hypot(c(p.x) - c(q.x), c(p.y) - c(q.y)) * fps;
    if (pv > POINTER_MOVING) {
      movingPointerFrames++;
      const cv = Math.hypot(cx[k] - cx[k - 1], cy[k] - cy[k - 1]) * fps;
      if (cv > CAMERA_MOVING) followingFrames++;
    }
  }
}

let pumps = 0;
for (let s = 1; s < stretches.length; s++) {
  if ((stretches[s].i - stretches[s - 1].j) / fps < PUMP_GAP) pumps++;
}
const minutes = duration / 60;
const zoomedSeconds = holds.reduce((a, b) => a + b, 0);

const metrics = {
  segments: segments.length,
  fixedSegments: segments.filter((s: { mode: string }) => s.mode === "fixed").length,
  stretches: stretches.length,
  stretchesPerMinute: round(stretches.length / minutes, 2),
  pumpsPerMinute: round(pumps / minutes, 2),
  zoomedShare: round(zoomedSeconds / duration),
  medianPeakScale: round(median(peaks)),
  medianHoldSeconds: round(median(holds), 2),
  medianRampInSeconds: round(median(rampIn), 2),
  medianRampOutSeconds: round(median(rampOut), 2),
  medianRampOutPeakAt: round(median(outPeakAt), 2),
  pointerVisibleShare: round(fullFrames ? pointerVisible / fullFrames : null),
  followShare: round(movingPointerFrames ? followingFrames / movingPointerFrames : null),
};
console.log(JSON.stringify(metrics, null, 2));
