import { useEffect, useState } from "react";
import { RouterProvider } from "@tanstack/react-router";
import { I18nProvider, type Locale } from "@kaipu/i18n";
import { detectLocaleWeb, persistLocaleWeb } from "@kaipu/i18n/web";
import { auth as authEn, desktopAuth as desktopAuthEn } from "@kaipu/i18n/messages/en";
import { auth as authEs, desktopAuth as desktopAuthEs } from "@kaipu/i18n/messages/es";
import type { ServerDiscovery } from "@kaipu/domain/schemas";

import { DiscoveryContext } from "@/components/app/discovery-context";
import { ThemeProvider } from "@/components/app/theme-context";
import { Unreachable } from "@/components/app/unreachable";
import type { createAppRouter } from "@/router";

/** Only the namespaces these pages use: the catalog also holds the desktop app's copy. */
const MESSAGES = {
  en: { auth: authEn, desktopAuth: desktopAuthEn },
  es: { auth: authEs, desktopAuth: desktopAuthEs },
};

function changeLocale(locale: Locale): void {
  persistLocaleWeb(locale);
  document.documentElement.lang = locale;
}

/** Waits for the server's discovery document, then shows the pages it offers. */
export function App({
  discovery,
  router,
}: {
  discovery: Promise<ServerDiscovery>;
  router: ReturnType<typeof createAppRouter>;
}) {
  const [locale] = useState(detectLocaleWeb);
  const [server, setServer] = useState<ServerDiscovery | "unreachable" | null>(null);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    discovery.then(setServer, () => setServer("unreachable"));
  }, [discovery]);

  return (
    <I18nProvider initialLocale={locale} messagesByLocale={MESSAGES} onLocaleChange={changeLocale}>
      <ThemeProvider>
        {server === null ? null : server === "unreachable" ? (
          <Unreachable />
        ) : (
          <DiscoveryContext value={server}>
            <RouterProvider router={router} />
          </DiscoveryContext>
        )}
      </ThemeProvider>
    </I18nProvider>
  );
}
