import { createFileRoute } from "@tanstack/react-router";

import { VideoPage } from "@/components/videos/video-page";

export const Route = createFileRoute("/_app/videos/$assetId")({
  component: VideoRoute,
});

function VideoRoute() {
  const { assetId } = Route.useParams();
  // Keyed: a dialog or a download state from one file must not carry to the next.
  return <VideoPage key={assetId} assetId={assetId} />;
}
