"""Measure how the camera moves in an exported screen recording.

The camera of a zoom is not stored in an MP4, so this recovers it from the pixels: for each
pair of consecutive frames it matches ORB features and fits a similarity transform
(scale + translation). Scale changes are zoom ramps; translations without a scale change
are pans (or the content scrolling, which this cannot tell apart).

Commands:
  measure VIDEO --csv OUT [--start S] [--duration S]   decode the video, write per-frame CSV, print the report
  report CSV                                           print the report again from a saved CSV

See apps/documentation/src/content/docs/testing/zoom-motion-measurement.md.
"""

import argparse
import csv
import math
import sys

import numpy as np

# Thresholds: see "Reading the report" in docs/testing/zoom-motion-measurement.md.
SCALE_NOISE = 0.0015
PAN_NOISE = 0.0015
MIN_EVENT_RATIO = 1.08
ANALYSIS_WIDTH = 640


def measure(video, start, duration):
    import cv2

    cap = cv2.VideoCapture(video)
    if not cap.isOpened():
        sys.exit(f"cannot open {video}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 60
    cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
    orb = cv2.ORB_create(1500)
    matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
    rows, prev = [], None
    limit = int(duration * fps) if duration else None
    while limit is None or len(rows) < limit:
        ok, frame = cap.read()
        if not ok:
            break
        t = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000
        h, w = frame.shape[:2]
        gray = cv2.cvtColor(
            cv2.resize(frame, (ANALYSIS_WIDTH, int(ANALYSIS_WIDTH * h / w))), cv2.COLOR_BGR2GRAY
        )
        kp, des = orb.detectAndCompute(gray, None)
        s, tx, ty = (1.0, 0.0, 0.0) if prev is None else (math.nan, math.nan, math.nan)
        if prev is not None and des is not None and prev[1] is not None and len(kp) > 20:
            matches = matcher.match(prev[1], des)
            if len(matches) > 20:
                a = np.float32([prev[0][m.queryIdx].pt for m in matches])
                b = np.float32([kp[m.trainIdx].pt for m in matches])
                M, inliers = cv2.estimateAffinePartial2D(
                    a, b, method=cv2.RANSAC, ransacReprojThreshold=2.0
                )
                if M is not None and inliers is not None and inliers.sum() > 15:
                    s = math.hypot(M[0, 0], M[1, 0])
                    tx, ty = M[0, 2] / ANALYSIS_WIDTH, M[1, 2] / ANALYSIS_WIDTH
        rows.append((t, math.log(s) if s == s else math.nan, tx, ty))
        prev = (kp, des)
    return rows


def runs(mask, min_len, bridge=0):
    """[i, j] index runs where mask is true; gaps up to `bridge` frames are joined."""
    out, i, n = [], 0, len(mask)
    while i < n:
        if not mask[i]:
            i += 1
            continue
        j, gap = i, 0
        while j + 1 < n and (mask[j + 1] or gap < bridge):
            gap = 0 if mask[j + 1] else gap + 1
            j += 1
        j -= gap
        if j - i + 1 >= min_len:
            out.append((i, j))
        i = j + 1
    return out


def report(rows, label):
    if len(rows) < 2:
        sys.exit(f"{label}: no frames decoded")
    t = np.array([r[0] for r in rows])
    raw_d = np.array([r[1] for r in rows])
    unmatched = int(np.isnan(raw_d).sum())
    d = np.nan_to_num(raw_d)
    pan = np.nan_to_num(np.hypot([r[2] for r in rows], [r[3] for r in rows]))

    events = []
    for i, j in runs(np.abs(d) > SCALE_NOISE, min_len=5, bridge=3):
        seg = d[i : j + 1]
        ratio = math.exp(seg.sum())
        if max(ratio, 1 / ratio) < MIN_EVENT_RATIO:
            continue
        peak = int(np.argmax(np.abs(seg))) / max(1, len(seg) - 1)
        events.append(dict(i=i, j=j, start=t[i], dur=t[j] - t[i], ratio=ratio, peak=peak))

    print(
        f"{label}: {t[-1] - t[0]:.0f} s, {len(rows)} frames, {len(events)} zoom events, "
        f"{unmatched} frames without a fit (counted as no motion)"
    )
    print("  start_s  dur_s  ratio  peak_at")
    for e in events:
        print(f"  {e['start']:7.2f} {e['dur']:6.2f} {e['ratio']:6.2f} {e['peak']:8.2f}")
    for name, grp in (
        ("zoom-in ", [e for e in events if e["ratio"] > 1]),
        ("zoom-out", [e for e in events if e["ratio"] < 1]),
    ):
        if grp:
            print(
                f"  {name}: n={len(grp)} median dur={np.median([g['dur'] for g in grp]):.2f}s "
                f"ratio={np.median([g['ratio'] for g in grp]):.2f} "
                f"peak_at={np.median([g['peak'] for g in grp]):.2f}"
            )

    holds = []
    zoom_in = None
    for event in events:
        if event["ratio"] > 1:
            if zoom_in is None:
                zoom_in = event
        elif event["ratio"] < 1 and zoom_in is not None:
            lo, hi = zoom_in["j"] + 1, event["i"]
            mask = (pan[lo:hi] > PAN_NOISE) & (np.abs(d[lo:hi]) < SCALE_NOISE)
            moves = runs(mask, min_len=4)
            holds.append(
                dict(
                    start=t[lo],
                    dur=t[hi] - t[lo],
                    moves=len(moves),
                    move_dur=[t[lo + y] - t[lo + x] for x, y in moves],
                    move_peak=[
                        int(np.argmax(pan[lo + x : lo + y + 1])) / max(1, y - x) for x, y in moves
                    ],
                )
            )
            zoom_in = None
    print("  holds (zoomed in, between a zoom-in and the next zoom-out):")
    for h in holds:
        print(f"    {h['start']:7.2f}  {h['dur']:5.2f}s  pan moves={h['moves']}")
    if holds:
        all_dur = [x for h in holds for x in h["move_dur"]]
        all_peak = [x for h in holds for x in h["move_peak"]]
        per_s = sum(h["moves"] for h in holds) / max(1e-9, sum(h["dur"] for h in holds))
        print(
            f"  hold summary: n={len(holds)} median hold={np.median([h['dur'] for h in holds]):.2f}s "
            f"pan moves/s={per_s:.2f}"
            + (
                f" median move dur={np.median(all_dur):.2f}s peak_at={np.median(all_peak):.2f}"
                if all_dur
                else ""
            )
        )


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    m = sub.add_parser("measure")
    m.add_argument("video")
    m.add_argument("--csv", required=True)
    m.add_argument("--start", type=float, default=0)
    m.add_argument("--duration", type=float, default=0, help="seconds; 0 = to the end")
    r = sub.add_parser("report")
    r.add_argument("csv")
    a = p.parse_args()

    if a.cmd == "measure":
        rows = measure(a.video, a.start, a.duration)
        with open(a.csv, "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["t", "dlog_s", "tx", "ty"])
            w.writerows((f"{x[0]:.4f}", f"{x[1]:.6f}", f"{x[2]:.6f}", f"{x[3]:.6f}") for x in rows)
        report(rows, a.video.split("/")[-1])
    else:
        with open(a.csv) as f:
            rows = [tuple(float(v) for v in row.values()) for row in csv.DictReader(f)]
        report(rows, a.csv.split("/")[-1])


if __name__ == "__main__":
    main()
