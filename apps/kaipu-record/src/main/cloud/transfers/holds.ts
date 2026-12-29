// Rationale and contracts: features/cloud-transfers.md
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
