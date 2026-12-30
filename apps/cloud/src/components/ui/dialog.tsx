import { useEffect, useId, useRef, type ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";

import { screen } from "../app/app.stylex";
import { kl } from "../auth/auth.stylex";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * A modal dialog: centred card on desktop, bottom sheet on a phone. Focus moves into it on open,
 * Tab stays inside, Escape and a backdrop click call `onClose`, and focus returns to whatever
 * opened it. It renders in place, so it keeps the shell's `[data-kl]` theme.
 */
export function Dialog({
  open,
  title,
  onClose,
  children,
  actions,
}: {
  open: boolean;
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? ref.current)?.focus();
    return () => opener?.focus?.();
  }, [open]);

  if (!open) return null;

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !ref.current) return;
    const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const firstItem = items[0];
    const lastItem = items[items.length - 1];
    if (event.shiftKey && document.activeElement === firstItem) {
      event.preventDefault();
      lastItem?.focus();
    } else if (!event.shiftKey && document.activeElement === lastItem) {
      event.preventDefault();
      firstItem?.focus();
    }
  };

  return (
    <div {...stylex.props(s.overlay)} onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        // A click inside the card must not reach the backdrop's dismiss.
        onClick={(e) => e.stopPropagation()}
        {...stylex.props(s.dialog)}
      >
        <h2 id={titleId} {...stylex.props(s.title)}>
          {title}
        </h2>
        {children}
        {actions ? <div {...stylex.props(s.actions)}>{actions}</div> : null}
      </div>
    </div>
  );
}

const pop = stylex.keyframes({
  "0%": { transform: "translateY(6px) scale(0.98)", opacity: 0 },
  "100%": { transform: "none", opacity: 1 },
});

const s = stylex.create({
  overlay: {
    position: "fixed",
    inset: 0,
    zIndex: 50,
    display: "flex",
    alignItems: { default: "center", [screen.mobile]: "flex-end" },
    justifyContent: "center",
    padding: { default: "24px", [screen.mobile]: 0 },
    backgroundColor: "rgba(6, 6, 8, 0.55)",
  },
  dialog: {
    boxSizing: "border-box",
    width: { default: "480px", [screen.mobile]: "100%" },
    maxWidth: "100%",
    maxHeight: "92svh",
    overflowY: "auto",
    padding: { default: "24px", [screen.mobile]: "20px" },
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: kl.bd2,
    borderRadius: { default: "16px", [screen.mobile]: "20px 20px 0 0" },
    backgroundColor: kl.card,
    color: kl.tx,
    fontFamily: kl.fontSans,
    boxShadow: "0 40px 100px -30px rgba(0, 0, 0, 0.9)",
    outline: "none",
    animationName: { default: pop, [screen.reducedMotion]: "none" },
    animationDuration: "0.2s",
    animationTimingFunction: "ease",
  },
  title: { margin: 0, fontSize: "19px", fontWeight: 700, letterSpacing: "-0.02em" },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: "8px",
    marginTop: "20px",
  },
});
