import { lstat } from "node:fs/promises";
import { sep } from "node:path";
import { isPlainItemId } from "./library-vault";

/**
 * The file "Download" reads for an item id: resolved through `mediaFilePath`, so an outside file
 * (`Photo.JPG`, `clip.MOV`) resolves too. Only a regular file (lstat: a symlink or a directory
 * named like an item is refused) that sits inside the vault folder.
 */
export async function resolveDownloadFile(
  vault: { mediaFilePath(id: string): Promise<string | null> },
  vaultDir: string,
  id: string,
): Promise<string | null> {
  if (!isPlainItemId(id)) return null;
  const file = await vault.mediaFilePath(id);
  if (!file || !file.startsWith(vaultDir + sep)) return null;
  return lstat(file).then(
    (info) => (info.isFile() ? file : null),
    () => null,
  );
}
