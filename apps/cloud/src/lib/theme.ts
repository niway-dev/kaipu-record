/**
 * The dark or light choice of the pages (`data-kl-theme`). The cookie name is the one the Kaipu
 * site uses, so a visitor keeps their choice.
 */
export const THEME_COOKIE = "kaipu_landing_theme";

export type Theme = "dark" | "light";

export function readTheme(): Theme {
  const saved = document.cookie.split("; ").find((c) => c.startsWith(`${THEME_COOKIE}=`));
  return saved?.slice(THEME_COOKIE.length + 1) === "light" ? "light" : "dark";
}

export function persistTheme(theme: Theme): void {
  document.cookie = `${THEME_COOKIE}=${theme};path=/;max-age=${60 * 60 * 24 * 365};SameSite=Lax`;
}
