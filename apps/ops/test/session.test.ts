import { describe, expect, it } from "vitest";
import { accessJwt, call, OPERATOR, SECOND_OPERATOR, STRANGER } from "./helpers";

describe("GET /api/ops/session", () => {
  it("answers the verified Access email for an operator", async () => {
    const res = await call("/api/ops/session", { jwt: await accessJwt(OPERATOR) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ email: OPERATOR });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("matches the operator list case-insensitively and returns the JWT email", async () => {
    const res = await call("/api/ops/session", {
      jwt: await accessJwt("Operator@Example.COM"),
      env: { OPERATOR_EMAILS: " Other@x.com , OPERATOR@example.com " },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ email: "Operator@Example.COM" });
  });

  it("accepts every operator in the list", async () => {
    const res = await call("/api/ops/session", {
      jwt: await accessJwt(SECOND_OPERATOR),
      env: { OPERATOR_EMAILS: `${OPERATOR},${SECOND_OPERATOR}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ email: SECOND_OPERATOR });
  });

  it("refuses a valid JWT of someone who is not an operator and names their email", async () => {
    const res = await call("/api/ops/session", { jwt: await accessJwt(STRANGER) });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden", email: STRANGER });
  });

  it("treats an empty operator list as nobody", async () => {
    const res = await call("/api/ops/session", {
      jwt: await accessJwt(OPERATOR),
      env: { OPERATOR_EMAILS: " , " },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden", email: OPERATOR });
  });

  it("says plainly when the Access settings are not configured", async () => {
    for (const override of [{ ACCESS_TEAM_DOMAIN: "" }, { ACCESS_AUD: "" }, { ACCESS_AUD: "  " }]) {
      const res = await call("/api/ops/session", {
        jwt: await accessJwt(OPERATOR),
        env: override,
      });
      expect(res.status, JSON.stringify(override)).toBe(503);
      expect(await res.json()).toEqual({
        error: "access_not_configured",
        message: "Access is not configured",
      });
    }
  });

  it("answers 401, not 403, without a JWT", async () => {
    const res = await call("/api/ops/session");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "access_jwt_required" });
  });

  it("only answers GET", async () => {
    const res = await call("/api/ops/session", {
      method: "POST",
      jwt: await accessJwt(OPERATOR),
      headers: { origin: "http://localhost:8787" },
      body: {},
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("keeps the styled refusal flow: a stranger reaches the page but not the API", async () => {
    const ASSETS = {
      fetch: async () => new Response("<html>panel</html>"),
    } as unknown as Fetcher;
    const jwt = await accessJwt(STRANGER);
    const page = await call("/", { jwt, env: { ASSETS } });
    expect(page.status).toBe(200);
    const session = await call("/api/ops/session", { jwt, env: { ASSETS } });
    expect(session.status).toBe(403);
    expect(await session.json()).toEqual({ error: "forbidden", email: STRANGER });
  });
});
