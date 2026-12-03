import * as stylex from "@stylexjs/stylex";
import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { Toaster } from "sonner";

import type { LandingTheme } from "@/lib/landing-theme";

const spin = stylex.keyframes({ to: { transform: "rotate(360deg)" } });

const s = stylex.create({
  // The wrapper only carries `data-theme`; it must not take part in layout.
  host: { display: "contents" },
  spinner: {
    animationName: spin,
    animationDuration: "1s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
});

/** Icon size in pixels, the same 16px the Tailwind `size-4` class gave. */
const ICON_SIZE = 16;

/**
 * The app's toast host, mounted by `AuthShell` and the dashboard route only.
 *
 * It talks to `sonner` directly and colours the toast from the `--kaipu-*` tokens. Those tokens
 * are dark in `:root` and turn light under `[data-theme="light"]`, as on the legal pages. Sonner
 * renders inside a `[data-kl-theme]` wrapper, which sets no `data-theme`, so the host sits in a
 * `display: contents` wrapper that carries it: the theme is the landing cookie's, the one the
 * page around the toast already shows. Sonner's own palette (rich colors) still follows the
 * system scheme.
 */
export function AppToaster({ theme }: { theme: LandingTheme }) {
  return (
    <div data-theme={theme === "light" ? "light" : undefined} {...stylex.props(s.host)}>
      <Toaster
        richColors
        theme="system"
        icons={{
          success: <CircleCheckIcon size={ICON_SIZE} />,
          info: <InfoIcon size={ICON_SIZE} />,
          warning: <TriangleAlertIcon size={ICON_SIZE} />,
          error: <OctagonXIcon size={ICON_SIZE} />,
          loading: <Loader2Icon size={ICON_SIZE} {...stylex.props(s.spinner)} />,
        }}
        style={
          {
            "--normal-bg": "var(--kaipu-bg-modal)",
            "--normal-text": "var(--kaipu-text-primary)",
            "--normal-border": "var(--kaipu-border)",
            "--border-radius": "0.625rem",
          } as React.CSSProperties
        }
      />
    </div>
  );
}
