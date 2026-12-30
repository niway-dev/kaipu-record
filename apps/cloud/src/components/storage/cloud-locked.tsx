import * as stylex from "@stylexjs/stylex";
import { Lock } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";

import { kl } from "../auth/auth.stylex";

/** The dashed "Verify your email to use cloud" line, in place of a bar. */
export function CloudLocked() {
  const ts = useTranslations("storageCloud");
  return (
    <div {...stylex.props(s.locked)}>
      <Lock size={16} aria-hidden />
      {ts("betaTitle")}
    </div>
  );
}

const s = stylex.create({
  locked: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    paddingBlock: "12px",
    paddingInline: "14px",
    borderWidth: "1px",
    borderStyle: "dashed",
    borderColor: kl.bd2,
    borderRadius: "12px",
    color: kl.dim,
    fontSize: "14px",
  },
});
