import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { I18nProvider, type Locale } from "@kaipu/i18n";
import en from "@kaipu/i18n/messages/en";
import es from "@kaipu/i18n/messages/es";
import type { ServerDiscovery } from "@kaipu/domain/schemas";

import { DiscoveryContext } from "@/components/app/discovery-context";
import { DISCOVERY } from "./discovery";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Renders with the providers the app has: the catalogs, the query cache and the server's offer. */
export function renderWithProviders(
  ui: ReactElement,
  locale: Locale = "en",
  discovery: Partial<ServerDiscovery> = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  });
  // As a wrapper, so `rerender` keeps the providers and the component's state.
  const result = render(ui, {
    wrapper: ({ children }) => (
      <DiscoveryContext value={{ ...DISCOVERY, ...discovery }}>
        <I18nProvider initialLocale={locale} messagesByLocale={{ en, es }}>
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        </I18nProvider>
      </DiscoveryContext>
    ),
  });
  return { ...result, queryClient };
}
