import { createFileRoute, redirect } from "@tanstack/react-router";

import { getSession } from "@/lib/get-session";
import { DEFAULT_SIGNED_IN_PATH } from "@/lib/post-sign-in";

/** The root has no page of its own: the video list when signed in, else sign-in. */
export const Route = createFileRoute("/")({
  beforeLoad: async () => {
    const session = await getSession();
    throw redirect({ href: session ? DEFAULT_SIGNED_IN_PATH : "/auth/login" });
  },
});
