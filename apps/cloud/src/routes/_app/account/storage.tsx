import { createFileRoute } from "@tanstack/react-router";

import { StoragePage } from "@/components/storage/storage-page";

export const Route = createFileRoute("/_app/account/storage")({
  component: StoragePage,
});
