/**
 * The web app is served by the same HTTP router as the API, as its last route. These are the paths
 * it must not take over.
 */
/// <reference types="vite/client" />
import { register as registerStaticHosting } from "@convex-dev/static-hosting/test";
import { describe, expect, it } from "vitest";

import { deployment, setupTestDeployment, SITE } from "./helpers";

setupTestDeployment();

describe("the web app's catch-all", () => {
  const hosted = () => {
    const t = deployment();
    registerStaticHosting(t, "staticHosting");
    return t;
  };

  it.each(["/api/nope", "/api/v1/nope", "/ops/nope"])("leaves %s a JSON 404", async (path) => {
    const response = await hosted().fetch(path);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
  });

  it.each([
    ["GET", "/api"],
    ["POST", "/api"],
    ["GET", "/ops"],
    ["GET", "/ops/v1/users.findByEmail"],
    ["GET", "/.well-known/nope"],
    ["POST", "/.well-known/kaipu.json"],
  ])("answers %s %s with a JSON 404", async (method, path) => {
    const response = await hosted().fetch(path, { method });
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
  });

  it("leaves Better Auth its own well-known route", async () => {
    const response = await hosted().fetch("/.well-known/openid-configuration", {
      redirect: "manual",
    });
    expect(response.status).toBe(302);
  });

  it("leaves the auth routes to Better Auth", async () => {
    const response = await hosted().fetch("/api/auth/get-session");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("null");
  });

  it("leaves discovery to the server", async () => {
    const response = await hosted().fetch("/.well-known/kaipu.json");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ product: "kaipu", webUrl: SITE });
  });

  it("answers a page path with the static handler", async () => {
    // Nothing is uploaded here: the component's answer for that is its setup page.
    const response = await hosted().fetch("/");
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toContain("text/html");
  });
});
