/**
 * The item hold an upload places on its source: while an upload is queued or running, Trash,
 * move and rename refuse with `uploading`. The cloud transfer service installs the source; tests
 * of the vault, mover and rename inject their own predicate and never touch this module.
 */
export interface UploadHoldQuery {
  isUploading(workspaceId: string, id: string, assetId: string): boolean;
}

let source: UploadHoldQuery | null = null;

export function setUploadHoldSource(next: UploadHoldQuery | null): void {
  source = next;
}

export function isItemUploading(workspaceId: string, id: string, assetId: string): boolean {
  return source?.isUploading(workspaceId, id, assetId) ?? false;
}
