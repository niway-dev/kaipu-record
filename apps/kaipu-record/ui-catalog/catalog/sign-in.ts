import { catalog, type Step } from "../types";
import { nc } from "./not-capturable";

const page: Step = { navigate: "/sign-in" };
const start: Step = {
  click: { area: "signIn.card", part: { role: "button", name: "Continue with Google" } },
};
const cancel: Step = {
  click: { area: "signIn.card", part: { role: "button", name: "Cancel" } },
};
const email = { area: "signIn.emailForm", part: { role: "textbox", name: "Email" } } as const;
const password = { area: "signIn.emailForm", part: { css: "input[type=password]" } } as const;

/**
 * The sign-in screen (`#/sign-in`). "Continue with Google" hands off to the system browser, so
 * the waiting look is reached by pressing it. Errors come from the server's answer (a wrong
 * password, a refused code) or from the runner's connection, so none of them is shot.
 */
export const signIn = catalog(
  "signIn",
  {
    "sign-in": {
      profile: "default",
      steps: [page],
      demonstrates: [
        "signIn.page:signIn",
        "signIn.card:signIn",
        "signIn.emailForm:signIn",
        "signIn.server:kaipuCloud",
      ],
    },
    "custom-server": {
      profile: "custom-server",
      how: "Open the sign-in screen with another server active: it is named, and the Kaipu Cloud offer is not shown.",
      steps: [page],
      demonstrates: ["signIn.page:signIn", "signIn.card:signIn", "signIn.server:custom"],
    },
    "sign-up": {
      profile: "default",
      how: "Press Create account under the form: the card asks for a name too.",
      steps: [
        page,
        {
          click: {
            area: "signIn.card",
            part: { role: "button", name: "Create account", exact: true },
          },
        },
      ],
      demonstrates: ["signIn.page:signUp", "signIn.card:signUp", "signIn.emailForm:signUp"],
      after: [
        { click: { area: "signIn.card", part: { role: "button", name: "Sign in", exact: true } } },
      ],
    },
    "email-filled": {
      profile: "default",
      steps: [
        page,
        { fill: email, value: "ada@example.com" },
        { fill: password, value: "correct horse battery" },
      ],
      demonstrates: ["signIn.emailForm:filled"],
      after: [
        { fill: email, value: "" },
        { fill: password, value: "" },
      ],
    },
    waiting: {
      profile: "default",
      how: "Press Continue with Google: the card waits for the browser and offers a code field.",
      steps: [page, start, { waitFor: { area: "signIn.codeForm" } }],
      demonstrates: ["signIn.page:waiting", "signIn.card:waiting", "signIn.codeForm:empty"],
      ready: { area: "signIn.codeForm" },
      after: [cancel],
    },
    "code-filled": {
      profile: "default",
      steps: [
        page,
        start,
        { fill: { area: "signIn.codeForm", part: { role: "textbox" } }, value: "ABCD-1234" },
      ],
      demonstrates: ["signIn.codeForm:filled"],
      after: [cancel],
    },
  },
  {
    notCapturable: {
      "signIn.error:wrongCredentials": nc(
        "needsApi",
        "needs the API to refuse a password; the catalog runs offline",
      ),
      "signIn.error:invalidCode": nc(
        "needsApi",
        "needs the API to reject a code; the catalog runs offline (a runner with network gets this look, one without gets the network error)",
      ),
      "signIn.error:network": nc(
        "needsApi",
        "needs the API to be unreachable on purpose; the runner's network decides which error a pasted code gets",
      ),
    },
  },
);
