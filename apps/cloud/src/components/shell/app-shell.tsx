/**
 * The signed-in pages' frame (design: "Kaipu Dashboard.dc.html"): a 240px sidebar on desktop; on
 * a phone a compact top bar and a bottom tab bar with 44px targets. It names the server, because
 * the same app can talk to several.
 */
import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouterState } from "@tanstack/react-router";
import { LibraryBig, LogOut, UserRound } from "lucide-react";
import { KaipuLogo } from "@kaipu/brand";
import { useTranslations } from "@kaipu/i18n";

import { screen } from "../app/app.stylex";
import { useDiscovery } from "@/components/app/discovery-context";
import { useTheme } from "@/components/app/theme-context";
import { kl } from "../auth/auth.stylex";
import { FormMessage } from "@/components/ui/form-message";
import { IconButton } from "@/components/ui/icon-button";
import { useSignOut } from "@/hooks/use-sign-out";

import { LocaleToggle } from "./locale-toggle";
import { ThemeButton } from "./theme-button";

const NAV = [
  { to: "/videos", key: "navVideos", icon: LibraryBig },
  { to: "/account", key: "navAccount", icon: UserRound },
] as const;

export function AppShell({
  user,
  children,
}: {
  user: { name: string; email: string };
  children: ReactNode;
}) {
  const t = useTranslations("dashboard");
  const { theme } = useTheme();
  const { name: serverName } = useDiscovery();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const { signOut, signingOut, failed: signOutFailed } = useSignOut();
  const displayName = user.name.trim() || (user.email.split("@")[0] ?? user.email);
  const initial = displayName.charAt(0).toUpperCase();
  const isActive = (to: string) => pathname === to || pathname.startsWith(`${to}/`);

  const brand = (
    <>
      <KaipuLogo use="product" size={30} />
      <span {...stylex.props(s.brandText)}>
        Kaipu
        <span {...stylex.props(s.serverName)}>{serverName}</span>
      </span>
    </>
  );

  return (
    <div data-kl data-kl-theme={theme} {...stylex.props(s.page)}>
      <nav aria-label={t("navLabel")} {...stylex.props(s.sidebar)}>
        <Link to="/videos" {...stylex.props(s.brand)}>
          {brand}
        </Link>
        <ul {...stylex.props(s.list)}>
          {NAV.map((item) => {
            const active = isActive(item.to);
            const Icon = item.icon;
            return (
              <li key={item.to}>
                <Link
                  to={item.to}
                  aria-current={active ? "page" : undefined}
                  {...stylex.props(s.item, active && s.itemActive)}
                >
                  {active ? <span aria-hidden {...stylex.props(s.marker)} /> : null}
                  <span {...stylex.props(s.itemIcon, active && s.itemIconActive)}>
                    <Icon size={17} strokeWidth={1.8} aria-hidden />
                  </span>
                  {t(item.key)}
                </Link>
              </li>
            );
          })}
        </ul>
        <div {...stylex.props(s.grow)} />
        <div {...stylex.props(s.userRow)}>
          <span aria-hidden {...stylex.props(s.avatar)}>
            {initial}
          </span>
          <div {...stylex.props(s.userText)}>
            <p {...stylex.props(s.userName)}>{displayName}</p>
            <p {...stylex.props(s.userEmail)}>{user.email}</p>
          </div>
        </div>
        {signOutFailed && <FormMessage tone="error">{t("signOutFailed")}</FormMessage>}
        <div {...stylex.props(s.controls)}>
          <ThemeButton />
          <LocaleToggle />
          <span {...stylex.props(s.grow)} />
          <IconButton label={t("signOut")} onClick={signOut} disabled={signingOut}>
            <LogOut size={15} aria-hidden />
          </IconButton>
        </div>
      </nav>

      <div {...stylex.props(s.column)}>
        <header {...stylex.props(s.mobileTop)}>
          <Link to="/videos" {...stylex.props(s.mobileBrand)}>
            {brand}
          </Link>
          <span aria-hidden {...stylex.props(s.avatar, s.avatarSmall)}>
            {initial}
          </span>
        </header>
        <main {...stylex.props(s.main)}>
          <div {...stylex.props(s.content)}>{children}</div>
        </main>
      </div>

      <nav aria-label={t("navLabel")} {...stylex.props(s.bottomBar)}>
        {NAV.map((item) => {
          const active = isActive(item.to);
          const Icon = item.icon;
          return (
            <Link
              key={item.to}
              to={item.to}
              aria-current={active ? "page" : undefined}
              {...stylex.props(s.tab, active && s.tabActive)}
            >
              <Icon size={19} strokeWidth={1.8} aria-hidden />
              <span {...stylex.props(s.tabLabel)}>{t(item.key)}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

const focusRing = {
  outline: { default: "none", ":focus-visible": "2px solid #f6055c" },
  outlineOffset: "2px",
} as const;

const s = stylex.create({
  page: {
    display: "flex",
    minHeight: "100svh",
    backgroundColor: kl.bg,
    color: kl.tx,
    fontFamily: kl.fontSans,
    WebkitFontSmoothing: "antialiased",
  },
  sidebar: {
    position: "sticky",
    top: 0,
    display: { default: "flex", [screen.mobile]: "none" },
    flexDirection: "column",
    flexShrink: 0,
    boxSizing: "border-box",
    width: "240px",
    height: "100svh",
    paddingBlock: "20px 16px",
    paddingInline: "24px 14px",
    overflowY: "auto",
    backgroundColor: kl.bg2,
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: kl.bd,
  },
  brand: {
    ...focusRing,
    display: "flex",
    alignItems: "center",
    gap: "10px",
    marginBottom: "26px",
    paddingLeft: "2px",
    borderRadius: "8px",
    color: kl.tx,
    textDecoration: "none",
    minWidth: 0,
  },
  brandText: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    fontSize: "17px",
    fontWeight: 700,
    letterSpacing: "-0.03em",
    lineHeight: 1.15,
  },
  serverName: {
    overflow: "hidden",
    color: kl.faint,
    fontFamily: kl.fontMono,
    fontSize: "10.5px",
    fontWeight: 500,
    letterSpacing: 0,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "3px",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  item: {
    ...focusRing,
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: "11px",
    minHeight: "40px",
    paddingInline: "12px",
    borderRadius: "10px",
    backgroundColor: { default: "transparent", ":hover": kl.card2 },
    color: kl.dim,
    fontSize: "14px",
    fontWeight: 600,
    textDecoration: "none",
  },
  itemActive: { backgroundColor: kl.card2, color: kl.tx },
  marker: {
    position: "absolute",
    left: "-12px",
    top: "10px",
    bottom: "10px",
    width: "3px",
    borderRadius: "2px",
    backgroundColor: kl.pink,
  },
  itemIcon: { display: "flex", color: kl.faint },
  itemIconActive: { color: kl.pinkTx },
  grow: { flex: "1", minWidth: 0 },
  userRow: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    paddingBlock: "12px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: kl.bd,
  },
  avatar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: "32px",
    height: "32px",
    borderRadius: "50%",
    backgroundColor: "#7c4dff",
    color: "#ffffff",
    fontSize: "13px",
    fontWeight: 600,
  },
  avatarSmall: { width: "30px", height: "30px", fontSize: "12px" },
  userText: { minWidth: 0 },
  userName: {
    margin: 0,
    overflow: "hidden",
    color: kl.tx,
    fontSize: "13.5px",
    fontWeight: 600,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  userEmail: {
    margin: 0,
    overflow: "hidden",
    color: kl.faint,
    fontFamily: kl.fontMono,
    fontSize: "10.5px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  controls: { display: "flex", alignItems: "center", gap: "8px" },
  column: { display: "flex", flexDirection: "column", flex: "1", minWidth: 0 },
  mobileTop: {
    display: { default: "none", [screen.mobile]: "flex" },
    alignItems: "center",
    gap: "9px",
    paddingBlock: "14px",
    paddingInline: "16px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: kl.bd,
  },
  mobileBrand: {
    ...focusRing,
    display: "flex",
    alignItems: "center",
    gap: "9px",
    flex: "1",
    minWidth: 0,
    borderRadius: "8px",
    color: kl.tx,
    textDecoration: "none",
  },
  main: { flex: "1", minWidth: 0 },
  content: {
    boxSizing: "border-box",
    maxWidth: "880px",
    marginInline: "auto",
    paddingBlock: { default: "40px 56px", [screen.mobile]: "22px 104px" },
    paddingInline: { default: "48px", [screen.mobile]: "16px" },
  },
  bottomBar: {
    position: "fixed",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 40,
    display: { default: "none", [screen.mobile]: "flex" },
    paddingTop: "6px",
    paddingInline: "6px",
    paddingBottom: "max(10px, env(safe-area-inset-bottom))",
    backgroundColor: kl.bg2,
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: kl.bd,
  },
  tab: {
    ...focusRing,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "4px",
    flex: "1",
    minWidth: 0,
    minHeight: "52px",
    borderRadius: "10px",
    color: kl.faint,
    textDecoration: "none",
  },
  tabActive: { color: kl.pinkTx },
  tabLabel: {
    maxWidth: "100%",
    fontSize: "11px",
    fontWeight: 600,
    lineHeight: 1.2,
    textAlign: "center",
    overflowWrap: "anywhere",
  },
});
