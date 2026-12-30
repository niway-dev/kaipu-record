import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";

import { authClient } from "@/lib/auth-client";

export function useSignOut() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [signingOut, setSigningOut] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    setFailed(false);
    setSigningOut(true);
    const result = await authClient.signOut().catch((error: unknown) => ({ error }));
    if (result.error) {
      // Still signed in: the button comes back, and the page says so.
      setSigningOut(false);
      setFailed(true);
      return;
    }
    await router.navigate({ to: "/auth/login" });
    // Nothing of this account stays in memory for the next one.
    queryClient.clear();
  }

  return { signOut: () => void signOut(), signingOut, failed };
}
