import { nc } from "./not-capturable";
import { catalog } from "../types";

/**
 * "Open one of your workspaces" (Settings → Workspaces → Open one of my workspaces…). It needs a
 * signed-in account with a populated directory, which no catalog profile has, so every state is
 * declared not capturable until a profile can sign in.
 */
export const openDirectory = catalog(
  "openDirectory",
  {},
  {
    notCapturable: {
      "openDirectory.dialog:list": nc(
        "needsSetup",
        "Requires the workspace-directory flag, a signed-in account and a signed-in account whose directory lists at least one entry.",
      ),
      "openDirectory.dialog:empty": nc(
        "needsSetup",
        "Requires the workspace-directory flag, a signed-in account and a signed-in account with an empty directory.",
      ),
      "openDirectory.dialog:failed": nc(
        "needsSetup",
        "Requires the workspace-directory flag, a signed-in account and the directory request failing.",
      ),
      "openDirectory.row:open": nc(
        "needsSetup",
        "Requires the workspace-directory flag, a signed-in account and an entry whose folder is reachable on this machine.",
      ),
      "openDirectory.row:installDrive": nc(
        "needsSetup",
        "Requires the workspace-directory flag, a signed-in account and an entry in a cloud folder whose desktop app is not installed.",
      ),
      "openDirectory.row:waitingSync": nc(
        "needsSetup",
        "Requires the workspace-directory flag, a signed-in account and an entry whose cloud folder has not synced yet.",
      ),
      "openDirectory.row:unsupportedPlatform": nc(
        "needsSetup",
        "Requires the workspace-directory flag, a signed-in account and an entry from a provider this platform cannot read.",
      ),
      "openDirectory.row:chooseCopy": nc(
        "needsSetup",
        "Requires the workspace-directory flag, a signed-in account and an entry with no known place on this machine.",
      ),
      "openDirectory.row:invalid": nc(
        "needsSetup",
        "Requires the workspace-directory flag, a signed-in account and an entry the directory cannot interpret.",
      ),
      "openDirectory.row:alreadyHere": nc(
        "needsSetup",
        "Requires the workspace-directory flag, a signed-in account and an entry whose id is registered on this machine.",
      ),
    },
  },
);
