import { createRouter as createTanStackRouter } from "@tanstack/react-router";

import Loader from "./components/loader";
import { DEFAULT_LANDING_THEME } from "./lib/landing-theme";
import { routeTree } from "./routeTree.gen";

export const getRouter = () =>
  createTanStackRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreloadStaleTime: 0,
    context: {
      locale: "es",
      messages: {},
      messageSlices: [],
      // Placeholder until the root's beforeLoad reads the cookie; it must
      // match DEFAULT_LANDING_THEME or the first paint would be the wrong one.
      landingTheme: DEFAULT_LANDING_THEME,
      // Placeholder as well; the root's beforeLoad reads the real cookie presence.
      hasSessionCookie: false,
    },
    defaultPendingComponent: () => <Loader />,
    defaultNotFoundComponent: () => <div>Not Found</div>,
  });

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
