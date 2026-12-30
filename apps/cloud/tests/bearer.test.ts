import { describe, expect, it } from "vitest";

import { withoutUnsignedBearer } from "../convex/lib/bearer";
import { bearerSession, browser, deployment, signUp, setupTestDeployment } from "./helpers";

setupTestDeployment();

/** Signs up and returns the bare session token and the signed one the bearer plugin hands out. */
async function tokens(t: ReturnType<typeof deployment>) {
  const response = await signUp(browser(t), "ada@example.com");
  const { token: bare } = (await response.json()) as { token: string };
  return { bare, signed: response.headers.get("set-auth-token")! };
}

describe("bearer tokens", () => {
  it("a signed token gets the session", async () => {
    const t = deployment();
    const { bare, signed } = await tokens(t);

    expect(signed.startsWith(`${bare}.`)).toBe(true);
    expect((await bearerSession(t, signed))?.user.email).toBe("ada@example.com");
  });

  it("a bare session id gets no session, however the header is written", async () => {
    const t = deployment();
    const { bare } = await tokens(t);

    expect(await bearerSession(t, bare)).toBeNull();
    for (const authorization of [`bearer ${bare}`, `BEARER   ${bare}`, `Bearer ${bare} `]) {
      const response = await browser(t).call("/get-session", { headers: { authorization } });
      expect(await response.json(), authorization).toBeNull();
    }
  });

  it("a bare session id cannot act on the account", async () => {
    const t = deployment();
    const { bare } = await tokens(t);

    const response = await browser(t).call("/list-sessions", {
      headers: { authorization: `Bearer ${bare}` },
    });
    expect(response.status).toBe(401);
  });

  it("a wrong signature gets no session", async () => {
    const t = deployment();
    const { bare } = await tokens(t);

    expect(await bearerSession(t, `${bare}.${btoa("x".repeat(32))}`)).toBeNull();
    expect(await bearerSession(t, `${bare}.`)).toBeNull();
  });
});

describe("withoutUnsignedBearer", () => {
  const authorization = (value: string) =>
    withoutUnsignedBearer(new Headers({ authorization: value, cookie: "a=1" }));

  it("removes only an unsigned bearer token, and leaves the other headers", () => {
    expect(authorization("Bearer abc").get("authorization")).toBeNull();
    expect(authorization("Bearer abc").get("cookie")).toBe("a=1");
    expect(authorization("Bearer abc.def").get("authorization")).toBe("Bearer abc.def");
    expect(authorization("Basic abc").get("authorization")).toBe("Basic abc");
  });
});
