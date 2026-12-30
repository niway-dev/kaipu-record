import type { InputHTMLAttributes, ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";
import { TriangleAlert } from "lucide-react";

import { tone } from "../app/app.stylex";
import { kl } from "../auth/auth.stylex";

/** A labelled input with its error (role=alert, linked by aria-describedby). */
export function Field({
  id,
  label,
  error,
  ...input
}: {
  id: string;
  label: ReactNode;
  error?: string | null;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "className" | "style" | "id">) {
  const errorId = `${id}-error`;
  return (
    <div {...stylex.props(s.field)}>
      <label htmlFor={id} {...stylex.props(s.label)}>
        {label}
      </label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        {...input}
        {...stylex.props(s.input, Boolean(error) && s.inputError)}
      />
      {error ? (
        <p id={errorId} role="alert" {...stylex.props(s.error)}>
          <TriangleAlert size={13} aria-hidden />
          {error}
        </p>
      ) : null}
    </div>
  );
}

const s = stylex.create({
  field: { marginBottom: "14px" },
  label: {
    display: "block",
    marginBottom: "7px",
    fontSize: "13px",
    fontWeight: 600,
    color: kl.tx,
  },
  input: {
    boxSizing: "border-box",
    width: "100%",
    height: "44px",
    paddingInline: "13px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: { default: kl.bd2, ":focus": kl.pink },
    borderRadius: "10px",
    outline: "none",
    backgroundColor: kl.card,
    color: kl.tx,
    fontFamily: kl.fontSans,
    fontSize: "14.5px",
    boxShadow: { default: "none", ":focus": "0 0 0 3px rgba(246, 5, 92, 0.18)" },
    transitionProperty: "border-color, box-shadow",
    transitionDuration: "0.15s",
  },
  inputError: { borderColor: { default: tone.red, ":focus": tone.red } },
  error: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    margin: 0,
    marginTop: "7px",
    fontSize: "12.5px",
    color: tone.red,
  },
});
