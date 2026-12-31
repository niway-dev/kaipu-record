import * as stylex from "@stylexjs/stylex";
import { Loader2 } from "lucide-react";

const spin = stylex.keyframes({ to: { transform: "rotate(360deg)" } });

const s = stylex.create({
  wrapper: {
    display: "flex",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    paddingTop: "2rem",
  },
  spinner: {
    animationName: spin,
    animationDuration: "1s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
});

export default function Loader() {
  return (
    <div {...stylex.props(s.wrapper)}>
      <Loader2 {...stylex.props(s.spinner)} />
    </div>
  );
}
