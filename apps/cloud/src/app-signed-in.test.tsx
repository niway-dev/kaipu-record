/**
 * The signed-in pages inside the whole app: real router, routes, auth client and API client. Only
 * the server is fake, at `fetch`.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryHistory } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerDiscovery } from "@kaipu/domain/schemas";

import { App } from "./app";
import { createAppRouter } from "./router";
import { DISCOVERY } from "./test/discovery";
import { ENTITLEMENTS_FREE, STORAGE } from "./test/fixtures/account";

const network = vi.hoisted(() => {
  const network = {
    answer: (_request: Request): Promise<Response> => Promise.reject(new Error("unset")),
    requests: [] as string[],
  };
  globalThis.fetch = async (input, init) => {
    const request =
      input instanceof Request ? input : new Request(new URL(String(input), location.href), init);
    network.requests.push(`${request.method} ${request.url.replace(location.origin, "")}`);
    return network.answer(request);
  };
  return network;
});

const user = { id: "u1", name: "Ada Lovelace", email: "ada@example.com", emailVerified: true };

const SIGNED = "https://bucket.example/object?X-Amz-Signature=secret-signature";

const asset = (n: number, kind: "recording" | "screenshot" = "recording") => ({
  assetId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  kind,
  title: `Demo ${n}`,
  currentRevisionId: "r1",
  contentType: kind === "recording" ? "video/mp4" : "image/png",
  sizeBytes: 120_000_000,
  contentSha256: null,
  durationSeconds: kind === "recording" ? 247 : 0,
  hasThumbnail: false,
  derivedFromAssetId: null,
  autoUploadExcluded: false,
  createdAt: "2026-10-09T15:00:00.000Z",
  updatedAt: "2026-10-09T15:00:00.000Z",
});

interface Server {
  signedIn: boolean;
  assets: ReturnType<typeof asset>[];
  pageSize: number;
  listStatus: number;
  user: typeof user;
  downloadStatus: number;
  signOut: "works" | "refused" | "unreachable";
  /** While set, the list does not answer. */
  holdList: Promise<void> | null;
}

let server: Server;

const data = (value: unknown) => Response.json({ data: value, error: null });
const failure = (status: number) =>
  Response.json({ defined: false, code: "ERROR", status, message: "no" }, { status });

async function answer(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/api/auth/get-session") {
    return Response.json(server.signedIn ? { user: server.user, session: { token: "t" } } : null);
  }
  if (path === "/api/auth/sign-out") {
    if (server.signOut === "unreachable") throw new TypeError("Failed to fetch");
    if (server.signOut === "refused") return Response.json({ message: "no" }, { status: 500 });
    server.signedIn = false;
    return Response.json({ success: true });
  }
  if (path === "/api/auth/list-accounts") {
    return Response.json([
      { id: "a1", providerId: "credential", createdAt: "2026-09-01T10:00:00.000Z" },
    ]);
  }
  if (path === "/api/v1/me/account-deletion") return data({ status: "active" });
  if (path === "/api/v1/me/entitlements") return data(ENTITLEMENTS_FREE);
  if (path === "/api/v1/me/storage") return data(STORAGE.noCap);
  if (path === "/api/v1/me/notices/take") return data({ credentialDropped: false });
  if (path === "/api/v1/assets") {
    if (server.holdList) await server.holdList;
    if (server.listStatus !== 200) return failure(server.listStatus);
    const from = Number(url.searchParams.get("cursor")?.replace("after-", "") ?? 0);
    const to = from + server.pageSize;
    return data({
      items: server.assets.slice(from, to),
      nextCursor: to < server.assets.length ? `after-${to}` : null,
    });
  }
  const match = /^\/api\/v1\/assets\/([^/]+)(\/download-url|\/cloud)?$/.exec(path);
  if (match) {
    const found = server.assets.find((a) => a.assetId === match[1]);
    if (!found) return failure(404);
    if (match[2] === "/download-url") {
      if (server.downloadStatus !== 200) return failure(server.downloadStatus);
      return data({
        asset: found,
        downloadUrl: SIGNED,
        attachmentUrl: `${SIGNED}&response-content-disposition=attachment`,
        expiresAt: "2026-10-09T15:10:00.000Z",
      });
    }
    if (match[2] === "/cloud") {
      server.assets = server.assets.filter((a) => a !== found);
      return data({ deleted: true });
    }
    return data(found);
  }
  throw new Error(`unexpected request: ${request.method} ${path}`);
}

function open(path: string, discovery: Partial<ServerDiscovery> = {}) {
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter(history);
  render(<App discovery={Promise.resolve({ ...DISCOVERY, ...discovery })} router={router} />);
  return { history, router };
}

const requested = (fragment: string) =>
  network.requests.filter((request) => request.includes(fragment));

beforeEach(() => {
  server = {
    signedIn: true,
    assets: [asset(1)],
    pageSize: 24,
    listStatus: 200,
    user,
    downloadStatus: 200,
    signOut: "works",
    holdList: null,
  };
  network.answer = answer;
  network.requests = [];
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("the signed-in pages", () => {
  it.each(["/videos", "/account", "/account/storage", `/videos/${asset(1).assetId}`])(
    "sends a signed-out visitor from %s to sign-in and back",
    async (path) => {
      server.signedIn = false;
      const { history } = open(path);
      expect(await screen.findByRole("heading", { name: "Welcome back" })).toBeTruthy();
      expect(history.location.pathname).toBe("/auth/login");
      expect(new URLSearchParams(history.location.search).get("redirect")).toBe(path);
      expect(requested("/api/v1/")).toEqual([]);
    },
  );

  it("names the server and lists the files with their facts", async () => {
    server.assets = [asset(1), asset(2, "screenshot")];
    open("/videos");
    expect(await screen.findByText("Demo 1")).toBeTruthy();
    expect(screen.getAllByText("Ana's Kaipu").length).toBeGreaterThan(0);
    expect(screen.getByText(/120 MB · 4:07/)).toBeTruthy();
    expect(screen.getByText("Screenshot")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(screen.queryByText("Uploads aren't set up on this server")).toBeNull();
  });

  it("loads the next page from the server's cursor", async () => {
    server.assets = [asset(1), asset(2), asset(3)];
    server.pageSize = 2;
    open("/videos");
    await screen.findByText("Demo 2");
    expect(screen.queryByText("Demo 3")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Demo 3")).toBeTruthy();
    expect(screen.getByText("Demo 1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(requested("cursor=after-2")).toHaveLength(1);
  });

  it("says how to upload when there is nothing yet", async () => {
    server.assets = [];
    open("/videos");
    expect(await screen.findByText("Nothing here yet")).toBeTruthy();
  });

  it("shows a failed list with Retry, not an empty one", async () => {
    server.listStatus = 400;
    open("/videos");
    expect(await screen.findByText("We couldn't load your videos.")).toBeTruthy();
    expect(screen.queryByText("Nothing here yet")).toBeNull();
    server.listStatus = 200;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Demo 1")).toBeTruthy();
  });

  it("opens a video without putting its signed address anywhere but the player", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { history, router } = open("/videos");
    fireEvent.click(await screen.findByText("Demo 1"));
    const video = await screen.findByLabelText<HTMLVideoElement>("Demo 1");
    expect(video.getAttribute("src")).toBe(SIGNED);
    expect(history.location.pathname).toBe(`/videos/${asset(1).assetId}`);
    expect(JSON.stringify(router.state.location)).not.toContain("secret-signature");
    expect(history.location.href).not.toContain("secret-signature");
    expect(JSON.stringify(setItem.mock.calls)).not.toContain("secret-signature");
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("Signature");
  });

  it("downloads through the address that saves the file", async () => {
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this.href);
    });
    open(`/videos/${asset(1).assetId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Download" }));
    await waitFor(() =>
      expect(clicked).toEqual([`${SIGNED}&response-content-disposition=attachment`]),
    );
    expect(document.querySelector("a[href*='secret-signature']")).toBeNull();
  });

  it("confirms a delete, says the local file stays, and goes back to the list", async () => {
    server.assets = [asset(1), asset(2)];
    const { history } = open(`/videos/${asset(1).assetId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Delete cloud copy" }));
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByText(
        "“Demo 1” is removed from Ana's Kaipu. The file on your computer stays.",
      ),
    ).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(requested("DELETE ")).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Delete cloud copy" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Delete cloud copy" }),
    );
    expect(await screen.findByText("Demo 2")).toBeTruthy();
    expect(history.location.pathname).toBe("/videos");
    expect(screen.queryByText("Demo 1")).toBeNull();
    expect(requested(`DELETE /api/v1/assets/${asset(1).assetId}/cloud`)).toHaveLength(1);
  });

  it("says a file that is not there was not found", async () => {
    open(`/videos/${asset(9).assetId}`);
    expect(await screen.findByText("We couldn't find that file")).toBeTruthy();
    expect(requested("/download-url")).toEqual([]);
  });

  it("does not show the deleted file while the list loads again", async () => {
    server.assets = [asset(1), asset(2)];
    const { history } = open("/videos");
    fireEvent.click(await screen.findByText("Demo 1"));
    fireEvent.click(await screen.findByRole("button", { name: "Delete cloud copy" }));
    let answerList = () => {};
    server.holdList = new Promise<void>((resolve) => (answerList = resolve));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Delete cloud copy" }),
    );

    await waitFor(() => expect(history.location.pathname).toBe("/videos"));
    expect(await screen.findByText("Loading your videos…")).toBeTruthy();
    expect(screen.queryByText("Demo 1")).toBeNull();
    answerList();
    expect(await screen.findByText("Demo 2")).toBeTruthy();
    expect(screen.queryByText("Demo 1")).toBeNull();
  });

  it("asks to sign in again when the address of a file is refused with 401", async () => {
    server.downloadStatus = 401;
    open(`/videos/${asset(1).assetId}`);
    const link = await screen.findByRole("link", { name: "Sign in again" });
    expect(link.getAttribute("href")).toBe(
      `/auth/login?redirect=${encodeURIComponent(`/videos/${asset(1).assetId}`)}`,
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete cloud copy" })).toBeNull();
  });

  it("asks to sign in again when the session ends before a download", async () => {
    open(`/videos/${asset(1).assetId}`);
    await screen.findByLabelText("Demo 1");
    server.downloadStatus = 401;
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(await screen.findByRole("link", { name: "Sign in again" })).toBeTruthy();
    expect(screen.queryByText("We couldn't prepare the download. Try again.")).toBeNull();
  });

  it.each([
    ["the session ends and another account signs in", true],
    ["the session changes to another account under the page", false],
  ])("shows nothing of the first account when %s", async (_name, signsOutFirst) => {
    const { router, history } = open("/videos");
    await screen.findByText("Demo 1");
    if (signsOutFirst) {
      // Not through the Sign out button: the session just stops being there.
      server.signedIn = false;
      await router.navigate({ to: "/account" });
      await screen.findByRole("heading", { name: "Welcome back" });
      server.signedIn = true;
    }
    server.user = { ...user, id: "u2", name: "Grace Hopper", email: "grace@example.com" };
    server.assets = [asset(2)];
    let answerList = () => {};
    server.holdList = new Promise<void>((resolve) => (answerList = resolve));
    if (signsOutFirst) await router.navigate({ to: "/videos" });
    else await router.invalidate();

    await waitFor(() => expect(screen.getAllByText("grace@example.com").length).toBe(1));
    expect(history.location.pathname).toBe("/videos");
    expect(screen.queryByText("Demo 1")).toBeNull();
    answerList();
    expect(await screen.findByText("Demo 2")).toBeTruthy();
    expect(screen.queryByText("Demo 1")).toBeNull();
  });

  it("asks for no signed address on a server with no bucket", async () => {
    open(`/videos/${asset(1).assetId}`, {
      capabilities: { cloudUploads: false, workspaceDirectory: true },
    });
    expect(await screen.findByRole("heading", { name: "Demo 1" })).toBeTruthy();
    expect(screen.getByText("Uploads aren't set up on this server")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete cloud copy" })).toBeNull();
    expect(requested("/download-url")).toEqual([]);
  });

  it("shows the account page, with used space and no limit where there is no cap", async () => {
    open("/account");
    expect(await screen.findByRole("heading", { name: "Profile" })).toBeTruthy();
    expect(await screen.findByText("Email and password")).toBeTruthy();
    expect(await screen.findByText("610 MB used")).toBeTruthy();
  });

  it("shows why connecting Google failed", async () => {
    open("/account?error=account_already_linked_to_different_user");
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it.each(["refused", "unreachable"] as const)(
    "says you are still signed in when sign-out is %s",
    async (signOut) => {
      server.signOut = signOut;
      const { history } = open("/videos");
      await screen.findByText("Demo 1");
      const button = screen.getAllByRole<HTMLButtonElement>("button", { name: "Sign out" })[0]!;
      fireEvent.click(button);
      expect((await screen.findByRole("alert")).textContent).toBe(
        "We couldn't sign you out. You're still signed in.",
      );
      expect(button.disabled).toBe(false);
      expect(history.location.pathname).toBe("/videos");

      server.signOut = "works";
      fireEvent.click(button);
      expect(await screen.findByRole("heading", { name: "Welcome back" })).toBeTruthy();
    },
  );

  it("signs out to the sign-in page", async () => {
    const { history } = open("/videos");
    await screen.findByText("Demo 1");
    fireEvent.click(screen.getAllByRole("button", { name: "Sign out" })[0]!);
    expect(await screen.findByRole("heading", { name: "Welcome back" })).toBeTruthy();
    expect(history.location.pathname).toBe("/auth/login");
  });
});
