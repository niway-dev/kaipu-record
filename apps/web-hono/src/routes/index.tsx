import { Crop, Scissors, Search, Send } from "lucide-react";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { LazyHydrate } from "@/components/lazy-hydrate";
import { HomeShell } from "@/components/home/home-shell";
import { Hero } from "@/components/home/hero";
import { Moments } from "@/components/home/moments";
import { Kai } from "@/components/home/kai";
import { Chapter } from "@/components/home/chapter";
import { CaptureWidgetMock } from "@/components/home/capture-widget-mock";
import { MockFind } from "@/components/home/mock-find";
import { OnTheWay } from "@/components/home/on-the-way";
import { DemoCard } from "@/components/demos";
import { Files } from "@/components/home/files";
import { Closing } from "@/components/home/closing";
import styles from "@/components/home/find-chapter.module.css";
import { pageHead, softwareJsonLd } from "@/lib/seo";
import { getHomeRedirect } from "@/server-functions/get-home-redirect";

export const Route = createFileRoute("/")({
  // The redesigned home brings its own chrome (top bar + rail), so the root
  // document must stand down exactly as it does for the marketing shell.
  staticData: { shell: "marketing" },
  // Server-side only, so it costs the public page nothing: a document request that carries a
  // Better Auth session cookie is checked once and bounced to the app when the session is
  // valid; a request without the cookie (crawlers, new visitors) renders the landing without asking
  // Kaipu Cloud. In-app navigation to `/` (the header logo, sign-out) is never redirected.
  beforeLoad: async () => {
    if (typeof window !== "undefined") return;
    const to = await getHomeRedirect();
    if (to) throw redirect({ href: to });
  },
  head: ({ match }) => {
    const { locale } = match.context;
    return {
      ...pageHead({ locale, path: "/" }),
      scripts: [{ type: "application/ld+json", children: softwareJsonLd(locale) }],
    };
  },
  component: HomePage,
});

function HomePage() {
  return (
    <HomeShell chapterNav={false}>
      <Hero />
      {/* Everything below the hero hydrates lazily: its HTML is server-rendered
          and stays in the document, but its client work waits until the section
          is near the viewport. See LazyHydrate. */}
      <LazyHydrate>
        <Moments />
      </LazyHydrate>
      <LazyHydrate>
        <Chapter id="capture" tint="c1" number="01" icon={Crop} keyPrefix="homeChapter2">
          <CaptureWidgetMock />
        </Chapter>
      </LazyHydrate>
      <LazyHydrate>
        <Chapter id="edit" tint="c3" number="02" icon={Scissors} keyPrefix="homeChapter3">
          <DemoCard id="editor" />
        </Chapter>
      </LazyHydrate>
      <LazyHydrate>
        <Chapter id="share" tint="c2" number="03" icon={Send} keyPrefix="homeChapter5">
          <DemoCard id="share" />
        </Chapter>
      </LazyHydrate>
      <LazyHydrate>
        <Chapter id="find" tint="c4" number="04" icon={Search} keyPrefix="homeChapter4">
          <div className={styles.find}>
            <DemoCard id="workspaces" />
            <MockFind />
          </div>
        </Chapter>
      </LazyHydrate>
      <LazyHydrate>
        <OnTheWay />
      </LazyHydrate>
      <LazyHydrate>
        <Files />
      </LazyHydrate>
      {/* The brand story comes after the features: first what Kaipu does, then who Kai is. */}
      <LazyHydrate>
        <Kai />
      </LazyHydrate>
      <LazyHydrate>
        <Closing />
      </LazyHydrate>
    </HomeShell>
  );
}
