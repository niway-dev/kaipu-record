import type { ButtonHTMLAttributes, ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";

import { tone } from "../app/app.stylex";
import { kl } from "../auth/auth.stylex";

export type ButtonVariant = "pink" | "outline" | "danger" | "dangerOutline" | "google";

export interface ButtonLook {
  variant?: ButtonVariant;
  size?: "sm" | "md" | "lg";
  /** Let a long label wrap onto two lines (phone widths, Spanish). */
  wrap?: boolean;
  disabled?: boolean;
}

/** The button look as StyleX props, for elements that are not a <button>: an <a>, a <Link>. */
export function buttonProps({
  variant = "outline",
  size = "md",
  wrap = false,
  disabled = false,
}: ButtonLook = {}) {
  return stylex.props(
    s.btn,
    size === "sm" && s.sm,
    size === "lg" && s.lg,
    s[variant],
    wrap && s.wrap,
    disabled && s.disabled,
  );
}

export function Button({
  variant,
  size,
  wrap,
  icon,
  children,
  type = "button",
  disabled,
  ...rest
}: ButtonLook &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "style"> & { icon?: ReactNode }) {
  return (
    <button
      type={type}
      disabled={disabled}
      {...rest}
      {...buttonProps({ variant, size, wrap, disabled })}
    >
      {icon}
      {children}
    </button>
  );
}

const s = stylex.create({
  btn: {
    outline: "none",
    boxShadow: { default: null, ":focus-visible": "0 0 0 3px rgba(246, 5, 92, 0.18)" },
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "8px",
    boxSizing: "border-box",
    height: "40px",
    paddingInline: "16px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: { default: "transparent", ":focus-visible": kl.pink },
    borderRadius: "10px",
    fontFamily: "inherit",
    fontSize: "14px",
    fontWeight: 600,
    lineHeight: 1.2,
    textAlign: "center",
    textDecoration: "none",
    whiteSpace: "nowrap",
    cursor: "pointer",
    transitionProperty: "background-color, border-color, box-shadow",
    transitionDuration: "0.15s",
  },
  sm: { height: "36px", paddingInline: "14px" },
  lg: { height: "44px" },
  // Spanish runs 20-30% longer: a phone-width button wraps instead of truncating.
  wrap: { whiteSpace: "normal", height: "auto", minHeight: "44px", paddingBlock: "8px" },
  disabled: { opacity: 0.5, cursor: "not-allowed", boxShadow: "none" },
  pink: {
    backgroundColor: { default: kl.pink, ":hover": tone.pinkHover },
    color: "#ffffff",
    boxShadow: { default: tone.pinkGlow, ":focus-visible": "0 0 0 3px rgba(246, 5, 92, 0.18)" },
  },
  outline: {
    backgroundColor: { default: "transparent", ":hover": kl.card2 },
    borderColor: { default: kl.bd2, ":focus-visible": kl.pink },
    color: kl.tx,
  },
  danger: { backgroundColor: tone.red, color: "#ffffff" },
  dangerOutline: {
    backgroundColor: { default: "transparent", ":hover": tone.redSoft },
    borderColor: { default: "rgba(239, 68, 68, 0.45)", ":focus-visible": tone.red },
    color: tone.red,
  },
  google: { backgroundColor: kl.tx, color: kl.bg },
});
