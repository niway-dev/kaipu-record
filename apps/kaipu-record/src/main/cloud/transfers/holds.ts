// Rationale and contracts: features/cloud-transfers.md
export interface UploadHoldQuery {
  isUploading(workspaceId: string, id: string, assetId: string): boolean;
  cancelUpload?(workspaceId: string, id: string, assetId: string): Promise<boolean>;
}

let source: UploadHoldQuery | null = null;

export function setUploadHoldSource(next: UploadHoldQuery | null): void {
  source = next;
}

export function isItemUploading(workspaceId: string, id: string, assetId: string): boolean {
  return source?.isUploading(workspaceId, id, assetId) ?? false;
}

export function cancelItemUpload(
  workspaceId: string,
  id: string,
  assetId: string,
): Promise<boolean> {
  return source?.cancelUpload?.(workspaceId, id, assetId) ?? Promise.resolve(false);
}
