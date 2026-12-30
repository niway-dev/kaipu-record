import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";

import { client } from "@/lib/api-client";
import { dataOf, retryTransient } from "@/lib/api-error";

export const PAGE_SIZE = 24;

export const videoKeys = {
  list: ["videos"] as const,
  asset: (assetId: string) => ["asset", assetId] as const,
  source: (assetId: string) => ["asset-source", assetId] as const,
};

/** The signed-in person's cloud files, newest first, a page at a time. */
export function useVideoList() {
  return useInfiniteQuery({
    queryKey: videoKeys.list,
    queryFn: async ({ pageParam }) =>
      dataOf(
        await client.cloud.list({
          limit: PAGE_SIZE,
          ...(pageParam ? { cursor: pageParam } : {}),
        }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    retry: retryTransient,
  });
}

export function useAsset(assetId: string) {
  return useQuery({
    queryKey: videoKeys.asset(assetId),
    queryFn: async () => dataOf(await client.cloud.get({ assetId })),
    retry: retryTransient,
  });
}

/** A fresh pair of signed addresses. They expire, so nothing keeps them past this answer. */
export async function signAsset(assetId: string) {
  return dataOf(await client.cloud.downloadUrl({ assetId }));
}

/**
 * The address the player starts with. It is not asked for again behind the player's back: swapping
 * the source of a playing video would restart it. The player renews it when it fails.
 */
export function useAssetSource(assetId: string, enabled: boolean) {
  return useQuery({
    queryKey: videoKeys.source(assetId),
    queryFn: () => signAsset(assetId),
    enabled,
    retry: retryTransient,
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export function useDeleteCloudCopy() {
  return useMutation({
    mutationFn: async (assetId: string) => dataOf(await client.cloud.deleteCloudCopy({ assetId })),
  });
}
