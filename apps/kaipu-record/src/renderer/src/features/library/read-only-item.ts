import type { LibraryVideo } from "./types";

/**
 * A shared library's item that no action may touch: a file with no record yet is listed
 * read-only, and a file the provider may still be delivering is not whole. Only a synced
 * workspace sets either marker, so a plain folder never takes this branch.
 */
export function isReadOnlyItem(
  video: Pick<LibraryVideo, "notInLibrary" | "stillCopying">,
): boolean {
  return Boolean(video.notInLibrary || video.stillCopying);
}
