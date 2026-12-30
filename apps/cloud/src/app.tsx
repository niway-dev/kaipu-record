import { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { I18nProvider, type Locale } from "@kaipu/i18n";
import { detectLocaleWeb, persistLocaleWeb } from "@kaipu/i18n/web";
import {
  account as accountEn,
  auth as authEn,
  dashboard as dashboardEn,
  desktopAuth as desktopAuthEn,
  recordings as recordingsEn,
  storageCloud as storageCloudEn,
  videos as videosEn,
} from "@kaipu/i18n/messages/en";
import {
  account as accountEs,
  auth as authEs,
  dashboard as dashboardEs,
  desktopAuth as desktopAuthEs,
  recordings as recordingsEs,
  storageCloud as storageCloudEs,
  videos as videosEs,
} from "@kaipu/i18n/messages/es";
import type { ServerDiscovery } from "@kaipu/domain/schemas";

import { DiscoveryContext } from "@/components/app/discovery-context";
import { ThemeProvider } from "@/components/app/theme-context";
import { Unreachable } from "@/components/app/unreachable";
import type { createAppRouter } from "@/router";

/** Only the namespaces these pages use: the catalog also holds the desktop app's copy. */
const MESSAGES = {
  en: {
    account: accountEn,
    auth: authEn,
    dashboard: dashboardEn,
    desktopAuth: desktopAuthEn,
    recordings: recordingsEn,
    storageCloud: storageCloudEn,
    videos: videosEn,
  },
  es: {
    account: accountEs,
    auth: authEs,
    dashboard: dashboardEs,
    desktopAuth: desktopAuthEs,
    recordings: recordingsEs,
    storageCloud: storageCloudEs,
    videos: videosEs,
  },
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
  const [queryClient] = useState(() => new QueryClient());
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
            <QueryClientProvider client={queryClient}>
              <RouterProvider router={router} />
            </QueryClientProvider>
          </DiscoveryContext>
        )}
      </ThemeProvider>
    </I18nProvider>
  );
}
