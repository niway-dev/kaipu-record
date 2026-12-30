import { createFileRoute, getRouteApi } from "@tanstack/react-router";

import { VideoListPage } from "@/components/videos/video-list-page";

export const Route = createFileRoute("/_app/videos/")({
  component: VideosRoute,
});

/** The layout owns the session: this match's own copy of it can arrive after the first render. */
const layout = getRouteApi("/_app");

function VideosRoute() {
  const { session } = layout.useRouteContext();
  return <VideoListPage user={session.user} />;
}
