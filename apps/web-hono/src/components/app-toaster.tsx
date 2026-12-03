import * as stylex from "@stylexjs/stylex";
import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { Toaster } from "sonner";

const spin = stylex.keyframes({ to: { transform: "rotate(360deg)" } });

const s = stylex.create({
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
 * It mirrors `Toaster` from `@kaipu/web-ui` (same icons and popover colors) but talks to `sonner`
 * directly: web-ui ships as one prebuilt bundle, so importing anything from it puts the whole
 * package in the chunk. The app has no `next-themes` provider, so the theme web-ui read was
 * always its "system" default, which is what is passed here.
 */
export function AppToaster() {
  return (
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
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
    />
  );
}
