import { catalog, type Step } from "../types";
import { nc } from "./not-capturable";

const page: Step = { navigate: "/cloud" };
const mode = (value: string): Step => ({ call: "updateSettings", args: [{ uploadMode: value }] });
const OFFLINE = "needs the API; the catalog runs offline";

/**
 * The Cloud page (`#/cloud`): the save mode and the account. The catalog runs offline and
 * signed out, so only the signed-out account and both save modes can be shot.
 */
export const cloud = catalog(
  "cloud",
  {
    "local-only": {
      profile: "default",
      how: "Open the page signed out, with the save mode on Local only.",
      steps: [page],
      demonstrates: ["cloud.page:signedOut", "cloud.saveMode:localOnly", "cloud.account:signedOut"],
      gates: [
        { setting: "uploadMode", side: "local-only" },
        { account: "signed-out", side: "signed-out" },
        { flag: "cloud-uploads", side: "off" },
      ],
    },
    "save-mode-cloud": {
      profile: "default",
      how: "Set the save mode to Automatic (`updateSettings`) while signed out: the cloud mode is the selected one.",
      steps: [mode("automatic"), page],
      demonstrates: ["cloud.saveMode:cloud"],
      gates: [
        { setting: "uploadMode", side: "automatic" },
        { flag: "cloud-uploads", side: "off" },
      ],
      after: [mode("local-only")],
    },
    "automatic-coming-soon": {
      profile: "cloud-uploads",
      how: "With cloud-uploads on and signed out, open the Cloud page: Automatic stays visible but is disabled, labelled Coming soon.",
      steps: [page],
      demonstrates: ["cloud.saveMode:localOnly", "cloud.saveMode:automaticDisabled"],
      gates: [
        { flag: "cloud-uploads", side: "on" },
        { setting: "uploadMode", side: "local-only" },
      ],
    },
    "legacy-automatic": {
      profile: "cloud-uploads",
      how: "With cloud-uploads on, save Automatic before the page opens (`updateSettings`): the picker shows Manual selected and says this device uses Manual without rewriting the saved value.",
      steps: [mode("automatic"), page],
      demonstrates: ["cloud.saveMode:legacyAutomatic"],
      gates: [
        { flag: "cloud-uploads", side: "on" },
        { setting: "uploadMode", side: "automatic" },
      ],
      after: [mode("local-only")],
    },
  },
  {
    notCapturable: {
      "cloud.page:signedIn": nc("needsApi", OFFLINE),
      "cloud.page:loading": nc(
        "transient",
        "a transient state until the first account status arrives",
      ),
      "cloud.account:unknown": nc(
        "needsApi",
        `${OFFLINE}: a stored session with the API unreachable needs a real sign-in first`,
      ),
      "cloud.account:signedIn": nc("needsApi", OFFLINE),
      "cloud.usage:shown": nc("needsApi", OFFLINE),
      "cloud.usage:stale": nc("needsApi", OFFLINE),
      "cloud.usage:unavailable": nc("needsApi", OFFLINE),
      "cloud.usage:noCap": nc(
        "needsApi",
        `${OFFLINE}: the card shows it only for a server that answers with no capacity cap`,
      ),
    },
    oneSided: {
      "cloud.account": "the signed-in side needs the API; the catalog runs offline",
    },
  },
);
