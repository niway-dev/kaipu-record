import { catalog, type Step } from "../types";
import { nc } from "./not-capturable";

const page: Step = { navigate: "/settings/app" };
const dock = (on: boolean): Step => ({ call: "updateSettings", args: [{ showInDock: on }] });
const press = (name: string, nth = 0): Step => ({
  click: { area: "settingsApp.server", part: { role: "button", name, exact: true }, nth },
});
const closeDialog: Step = { press: "Escape", on: "main" };
const openAdd = press("Add a server");
const address = { area: "settingsApp.serverAdd", part: { role: "textbox" } } as const;
const check: Step = {
  click: { area: "settingsApp.serverAdd", part: { role: "button", name: "Check" } },
};
const refused: Step = { waitFor: { area: "settingsApp.serverAdd", part: { role: "alert" } } };

/** Settings → App (`#/settings/app`): the Dock, the first-run replay, diagnostics and updates. */
export const settingsApp = catalog(
  "settingsApp",
  {
    default: {
      profile: "default",
      how: "Open the page: Kaipu shows in the Dock, and no update is waiting.",
      steps: [page],
      demonstrates: [
        "settingsApp.page:default",
        "settingsApp.app:default",
        "settingsApp.privacy:default",
        "settingsApp.updates:idle",
        "settingsApp.server:cloudOnly",
      ],
      gates: [{ setting: "showInDock", side: "on" }],
    },
    "dock-off": {
      profile: "default",
      steps: [dock(false), page],
      demonstrates: ["settingsApp.app:default"],
      gates: [{ setting: "showInDock", side: "off" }],
      after: [dock(true)],
    },
    "server-add": {
      profile: "default",
      how: "Press Add a server: the dialog asks for an address.",
      steps: [page, openAdd],
      demonstrates: ["settingsApp.serverAdd:empty"],
      ready: { area: "settingsApp.serverAdd" },
      after: [closeDialog],
    },
    "server-add-invalid": {
      profile: "default",
      how: "Type an ftp address and press Check: it is refused before any request.",
      steps: [page, openAdd, { fill: address, value: "ftp://example.com" }, check, refused],
      demonstrates: ["settingsApp.serverAdd:invalidAddress"],
      ready: { area: "settingsApp.serverAdd" },
      after: [closeDialog],
    },
    "server-add-no-connection": {
      profile: "default",
      how: "Type an address that does not resolve and press Check.",
      steps: [page, openAdd, { fill: address, value: "kaipu.invalid" }, check, refused],
      demonstrates: ["settingsApp.serverAdd:noConnection"],
      ready: { area: "settingsApp.serverAdd" },
      after: [closeDialog],
    },
    servers: {
      profile: "servers",
      how: "Open the page with two more servers saved.",
      steps: [page],
      demonstrates: ["settingsApp.server:several"],
    },
    "server-already-added": {
      profile: "servers",
      how: "Add the address of a server that is already listed.",
      steps: [page, openAdd, { fill: address, value: "studio.kaipu.invalid" }, check, refused],
      demonstrates: ["settingsApp.serverAdd:alreadyAdded"],
      ready: { area: "settingsApp.serverAdd" },
      after: [closeDialog],
    },
    "server-switch": {
      profile: "servers",
      how: "Press Switch on another server: the dialog says Kaipu restarts.",
      steps: [page, press("Switch")],
      demonstrates: ["settingsApp.serverSwitch:confirm"],
      ready: { area: "settingsApp.serverSwitch" },
      after: [closeDialog],
    },
    "server-remove-queued": {
      profile: "servers",
      how: "Press Remove on the server with two waiting uploads: the dialog says they are dropped.",
      steps: [page, press("Remove", 0)],
      demonstrates: ["settingsApp.serverRemove:queuedUploads"],
      ready: { area: "settingsApp.serverRemove" },
      after: [closeDialog],
    },
    "server-remove": {
      profile: "servers",
      how: "Press Remove on a server with nothing queued.",
      steps: [page, press("Remove", 1)],
      demonstrates: ["settingsApp.serverRemove:confirm"],
      ready: { area: "settingsApp.serverRemove" },
      after: [closeDialog],
    },
    "server-unreachable": {
      profile: "custom-server",
      how: "Open the page while the active server does not answer.",
      steps: [page, { waitFor: { area: "settingsApp.server", part: { role: "status" } } }],
      demonstrates: ["settingsApp.server:unreachable"],
    },
  },
  {
    notCapturable: {
      "settingsApp.adminMode:on": nc(
        "needsApi",
        "needs an account with the admin permission; the catalog runs signed out against no API",
      ),
      "settingsApp.adminMode:restartPending": nc(
        "needsApi",
        "needs an account with the admin permission, and a preference that differs from the launch mode",
      ),
      "settingsApp.updates:available": nc(
        "needsApi",
        "needs an update feed; an unpackaged build has none (the Developer page that forces it is not in a production build)",
      ),
      "settingsApp.updates:ready": nc(
        "needsApi",
        "needs a downloaded update; an unpackaged build has no update feed",
      ),
      "settingsApp.serverAdd:checking": nc(
        "needsApi",
        "needs a server that accepts the connection and does not answer; the catalog runs offline",
      ),
      "settingsApp.serverAdd:found": nc(
        "needsApi",
        "needs a Kaipu server's discovery document; the catalog runs offline",
      ),
      "settingsApp.serverAdd:added": nc(
        "needsApi",
        "needs a Kaipu server's discovery document; the catalog runs offline",
      ),
      "settingsApp.serverAdd:notKaipu": nc(
        "needsApi",
        "needs a server that answers without a discovery document; the catalog runs offline",
      ),
      "settingsApp.serverAdd:newerProtocol": nc(
        "needsApi",
        "needs a server with a newer protocol version; the catalog runs offline",
      ),
      "settingsApp.serverAdd:redirected": nc(
        "needsApi",
        "needs a server that redirects to another origin; the catalog runs offline",
      ),
    },
  },
);
