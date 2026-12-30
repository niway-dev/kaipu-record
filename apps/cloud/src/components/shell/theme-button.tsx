import { Moon, Sun } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";

import { useTheme } from "@/components/app/theme-context";
import { IconButton } from "@/components/ui/icon-button";

/** Sun or moon: the icon shows the theme you would get, like the sign-in pages' switch. */
export function ThemeButton() {
  const t = useTranslations("dashboard");
  const { theme, setTheme } = useTheme();
  const next = theme === "dark" ? "light" : "dark";
  return (
    <IconButton
      label={next === "light" ? t("themeToLight") : t("themeToDark")}
      onClick={() => setTheme(next)}
    >
      {next === "light" ? <Sun size={15} aria-hidden /> : <Moon size={15} aria-hidden />}
    </IconButton>
  );
}
