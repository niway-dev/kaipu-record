import "@tanstack/react-router";

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    /**
     * Which chrome the root document wraps this route in.
     *
     * `"marketing"` means the route renders its own public header and footer
     * (`LandingNav` + `Footer`), so the root must not add another around it — that is what
     * produced two headers on `/roadmap`.
     */
    shell?: "marketing";
  }
}
