import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";

import { accountKeys } from "@/hooks/use-account";

/**
 * Re-reads everything that came from the session: the name in the shell (route context), the
 * verification badge, and the storage numbers that depend on a verified email.
 */
export function useSessionChanged(): () => Promise<void> {
  const router = useRouter();
  const queryClient = useQueryClient();
  return useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: accountKeys.all });
    await router.invalidate();
  }, [queryClient, router]);
}
