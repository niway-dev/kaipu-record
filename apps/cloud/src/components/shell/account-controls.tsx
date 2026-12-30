import * as stylex from "@stylexjs/stylex";
import { LogOut } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";

import { screen } from "../app/app.stylex";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useSignOut } from "@/hooks/use-sign-out";

import { LocaleToggle } from "./locale-toggle";
import { ThemeButton } from "./theme-button";

/**
 * The phone's stand-in for the foot of the sidebar: theme, language and Sign out, at the end of
 * the account page.
 */
export function AccountControls() {
  const t = useTranslations("dashboard");
  const { signOut, signingOut } = useSignOut();
  return (
    <div {...stylex.props(s.mobileOnly)}>
      <Card>
        <div {...stylex.props(s.row)}>
          <ThemeButton />
          <LocaleToggle />
          <span {...stylex.props(s.grow)} />
          <Button
            size="lg"
            icon={<LogOut size={15} aria-hidden />}
            onClick={signOut}
            disabled={signingOut}
          >
            {t("signOut")}
          </Button>
        </div>
      </Card>
    </div>
  );
}

const s = stylex.create({
  mobileOnly: { display: { default: "none", [screen.mobile]: "block" } },
  row: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" },
  grow: { flex: "1", minWidth: 0 },
});
