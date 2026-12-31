import * as stylex from "@stylexjs/stylex";

import { tone } from "../app/app.stylex";
import { kl } from "../auth/auth.stylex";

/** The two-segment bar: used in solid pink (red over quota), reserved in pink at 40%. */
export function UsageBar({
  segments,
  label,
  over,
  compact = false,
}: {
  segments: { used: number; reserved: number };
  label: string;
  over: boolean;
  compact?: boolean;
}) {
  return (
    <div
      role="img"
      aria-label={label}
      data-over-quota={over || undefined}
      {...stylex.props(s.bar, compact && s.barCompact)}
    >
      <span
        data-segment="used"
        {...stylex.props(over ? s.usedOver : s.used)}
        style={{ width: `${segments.used}%` }}
      />
      <span
        data-segment="reserved"
        {...stylex.props(s.reserved)}
        style={{ width: `${segments.reserved}%` }}
      />
    </div>
  );
}

const s = stylex.create({
  bar: {
    display: "flex",
    overflow: "hidden",
    height: "14px",
    borderRadius: "14px",
    backgroundColor: kl.card2,
  },
  barCompact: { height: "9px" },
  used: { backgroundColor: kl.pink },
  usedOver: { backgroundColor: tone.red },
  reserved: { backgroundColor: tone.pinkReserved },
});
