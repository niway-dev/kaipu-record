import type { CloudControl } from "@kaipu/domain/repositories";

export const CLOUD_UPLOADS_USAGE = "Usage: bun run cloud:uploads <status|on|off>";

export interface CloudControlStore {
  getControl(): Promise<CloudControl>;
  setUploadsEnabled(enabled: boolean): Promise<CloudControl>;
}

/** Pure global-upload-switch command; see docs/features/cloud-server-cleanup.md. */
export async function runCloudUploadsCommand(
  command: string | undefined,
  store: CloudControlStore,
  out: (line: string) => void,
): Promise<number> {
  if (command !== "status" && command !== "on" && command !== "off") {
    out(CLOUD_UPLOADS_USAGE);
    return 2;
  }
  const control =
    command === "status"
      ? await store.getControl()
      : await store.setUploadsEnabled(command === "on");
  out(`cloud uploads: ${control.uploadsEnabled ? "enabled" : "PAUSED"}`);
  if (command === "off") {
    out("New uploads are refused. Transfers already running and URLs already issued are not cut.");
  }
  return 0;
}
