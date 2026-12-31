import { useFormatter, useLocale } from "@kaipu/i18n";

import { formatBytesForLocale } from "@/lib/format-bytes";
import { formatDuration } from "@/lib/format-duration";

export interface AssetFacts {
  createdAt: Date | string;
  sizeBytes: number | null;
  durationSeconds: number;
}

/** An asset's date, size and duration as copy. `null` when the server has nothing to say. */
export function useAssetFacts() {
  const format = useFormatter();
  const locale = useLocale();
  return (asset: AssetFacts) => ({
    date: format.dateTime(new Date(asset.createdAt), { dateStyle: "medium", timeStyle: "short" }),
    size: asset.sizeBytes === null ? null : formatBytesForLocale(asset.sizeBytes, locale),
    duration: asset.durationSeconds > 0 ? formatDuration(asset.durationSeconds) : null,
  });
}
