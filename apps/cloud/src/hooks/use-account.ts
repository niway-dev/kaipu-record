import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { toCapacityView, type CapacityView } from "@kaipu/domain/capacity";

import { client } from "@/lib/api-client";
import { dataOf, retryTransient } from "@/lib/api-error";
import { authClient } from "@/lib/auth-client";
import { toStorageResult } from "@/lib/storage-usage";

export const accountKeys = {
  all: ["account"] as const,
  storage: () => [...accountKeys.all, "storage"] as const,
  entitlements: () => [...accountKeys.all, "entitlements"] as const,
  linked: () => [...accountKeys.all, "linked-accounts"] as const,
  deletion: () => [...accountKeys.all, "deletion"] as const,
};

export function useEntitlements() {
  return useQuery({
    queryKey: accountKeys.entitlements(),
    queryFn: async () => dataOf(await client.me.entitlements()),
    retry: retryTransient,
  });
}

/** Whether the account is waiting to be deleted. */
export function useDeletionStatus() {
  return useQuery({
    queryKey: accountKeys.deletion(),
    queryFn: async () => dataOf(await client.account.deletionStatus()),
    retry: retryTransient,
    refetchOnWindowFocus: true,
  });
}

export function useAccountStorage() {
  const storage = useQuery({
    queryKey: accountKeys.storage(),
    queryFn: async () => dataOf(await client.me.storage()),
    retry: retryTransient,
    refetchOnWindowFocus: true,
  });
  const entitlements = useEntitlements();

  const view: CapacityView = useMemo(
    () =>
      toCapacityView(
        toStorageResult({
          data: storage.data,
          error: storage.error,
          isError: storage.isError,
          dataUpdatedAt: storage.dataUpdatedAt,
        }),
      ),
    [storage.data, storage.error, storage.isError, storage.dataUpdatedAt],
  );

  return {
    view,
    plan: entitlements.data ?? null,
    refreshing: storage.isFetching,
    refresh: () => {
      void storage.refetch();
      void entitlements.refetch();
    },
  };
}

export interface LinkedAccount {
  id: string;
  providerId: string;
  createdAt: Date | string;
}

/** The sign-in methods Better Auth has for the signed-in user (`credential` = password). */
export function useLinkedAccounts() {
  return useQuery({
    queryKey: accountKeys.linked(),
    queryFn: async (): Promise<LinkedAccount[]> => {
      const result = await authClient.listAccounts();
      if (result.error || !result.data) throw new Error(result.error?.message ?? "No accounts");
      return result.data;
    },
  });
}

export const hasPassword = (accounts: LinkedAccount[] | undefined): boolean =>
  accounts === undefined ? true : accounts.some((a) => a.providerId === "credential");
