import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type {
  DirectoryOpenList,
  DirectoryOpenRow,
  WorkspacesState,
} from "@shared/types/workspaces";
import type { AuthStatus } from "@shared/types/auth";
import { FREE_ENTITLEMENTS } from "@shared/entitlements";
import { WorkspacesProvider } from "@renderer/features/workspaces/workspaces-context";
import { WorkspacesSettingsPage } from "./settings-pages";

const flags = vi.hoisted(() => ({ directory: true }));
vi.mock("@renderer/features/analytics/use-flag", () => ({
  useFlag: (name: string) => name === "workspace-directory" && flags.directory,
}));

const STATE: WorkspacesState = {
  activeId: "ws-a",
  generation: 1,
  hintDismissed: true,
  busy: null,
  readOnly: false,
  workspaces: [
    {
      id: "ws-a",
      name: "Alpha",
      color: "rose",
      initials: "A",
      path: "/Users/me/Alpha",
      volume: null,
      state: "available",
      itemCount: 1,
      device: "1",
      sync: null,
    },
  ],
};

const row = (over: Partial<DirectoryOpenRow>): DirectoryOpenRow => ({
  workspaceId: "ws-x",
  name: "Remote",
  color: "sky",
  initials: "R",
  connection: { kind: "local" },
  seenOn: ["Mac mini"],
  alreadyHere: false,
  verdict: "open",
  ...over,
});

const realApi = window.electronAPI;
let list: ReturnType<typeof vi.fn<() => Promise<DirectoryOpenList>>>;
let open: ReturnType<typeof vi.fn>;
let removeFromAccount: ReturnType<typeof vi.fn>;
let emitAuth: (status: AuthStatus) => void = () => {};

function renderPage(opts: {
  signedIn?: boolean;
  rows?: DirectoryOpenRow[];
  openResult?: unknown;
}): void {
  list = vi.fn(async () => ({ ok: true as const, rows: opts.rows ?? [] }));
  open = vi.fn(async () => opts.openResult ?? { ok: true });
  removeFromAccount = vi.fn(async () => ({ ok: true }));
  window.electronAPI = {
    ...realApi,
    getAuthStatus: async () =>
      opts.signedIn === false
        ? { kind: "signed-out" }
        : {
            kind: "signed-in",
            userId: "u",
            email: "a@b.c",
            name: "A",
            entitlements: FREE_ENTITLEMENTS,
          },
    onAuthStatusChanged: (cb: (status: AuthStatus) => void) => {
      emitAuth = cb;
      return () => {};
    },
    workspaceDirectory: {
      ...realApi.workspaceDirectory,
      listForOpening: list,
      openFromDirectory: open,
      removeFromAccount,
    },
    workspaces: { ...realApi.workspaces, list: async () => STATE },
  } as typeof realApi;
  render(
    <WorkspacesProvider>
      <WorkspacesSettingsPage />
    </WorkspacesProvider>,
  );
}

const MENU = "Open one of my workspaces…";
const openDialog = async (): Promise<HTMLElement> => {
  fireEvent.click(await screen.findByRole("button", { name: MENU }));
  return screen.findByRole("alertdialog", {
    name: "Open one of your workspaces",
  });
};

beforeEach(() => {
  flags.directory = true;
});
afterEach(() => {
  window.electronAPI = realApi;
});

describe("Open one of my workspaces… entry", () => {
  it("is offered when a listed workspace is not on this machine", async () => {
    renderPage({ rows: [row({})] });
    expect(await screen.findByRole("button", { name: MENU })).toBeTruthy();
  });

  it("is hidden with the flag off", async () => {
    flags.directory = false;
    renderPage({ rows: [row({})] });
    await screen.findByText("Alpha");
    expect(screen.queryByRole("button", { name: MENU })).toBeNull();
  });

  it("is hidden when signed out", async () => {
    renderPage({ signedIn: false, rows: [row({})] });
    await screen.findByText("Alpha");
    expect(screen.queryByRole("button", { name: MENU })).toBeNull();
  });

  it("is hidden when every row is already here", async () => {
    renderPage({ rows: [row({ alreadyHere: true })] });
    // Alpha is listed twice: its workspace row and its "Show on my other machines" row.
    await screen.findAllByText("Alpha");
    await vi.waitFor(() => expect(list).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: MENU })).toBeNull();
  });
});

describe("Open one of your workspaces dialog", () => {
  it("shows each verdict with its text and button", async () => {
    renderPage({
      rows: [
        row({
          workspaceId: "1",
          name: "One",
          verdict: "open",
          connection: {
            kind: "cloud-folder",
            provider: "google-drive",
            account: "you@company.com",
            folder: "folder1/kaipu-assets",
          },
        }),
        row({
          workspaceId: "2",
          name: "Two",
          verdict: "install-drive",
          connection: {
            kind: "cloud-folder",
            provider: "google-drive",
            account: "you@company.com",
            folder: "f",
          },
        }),
        row({
          workspaceId: "3",
          name: "Three",
          verdict: "waiting-sync",
          connection: {
            kind: "cloud-folder",
            provider: "google-drive",
            account: "you@company.com",
            folder: "f",
          },
        }),
        row({
          workspaceId: "4",
          name: "Four",
          verdict: "unsupported-platform",
          platform: "linux",
        }),
        row({
          workspaceId: "5",
          name: "Five",
          verdict: "choose-copy",
          seenOn: ["A", "B"],
        }),
        row({
          workspaceId: "6",
          name: "Six",
          verdict: "choose-copy",
          seenOn: [],
        }),
        row({ workspaceId: "7", name: "Seven", verdict: "invalid" }),
        row({ workspaceId: "8", name: "Eight", alreadyHere: true }),
        row({
          workspaceId: "9",
          name: "Nine",
          verdict: "choose-copy",
          seenOn: ["C", "D"],
          connection: {
            kind: "cloud-folder",
            provider: "onedrive",
            account: "you@company.com",
            folder: "f9",
          },
        }),
      ],
    });
    const dialog = await openDialog();
    const d = within(dialog);
    expect(
      await d.findByText("Google Drive · you@company.com · folder1/kaipu-assets"),
    ).toBeTruthy();
    expect(d.getAllByRole("button", { name: /^Open / })).toHaveLength(1);
    expect(
      d.getByText("Install Google Drive for desktop and sign in as you@company.com"),
    ).toBeTruthy();
    expect(d.getByText("Waiting for Google Drive to sync this folder")).toBeTruthy();
    expect(d.getByText("Not available on Linux yet")).toBeTruthy();
    expect(d.getByText("Not seen on any machine yet")).toBeTruthy();
    // A local choose-copy row names its machines in the meta line, once.
    expect(d.getAllByText("On A, B")).toHaveLength(1);
    // A cloud choose-copy row keeps them too, on its location line, once.
    expect(d.getByText("OneDrive · you@company.com · f9 · On C, D")).toBeTruthy();
    expect(d.getAllByText(/C, D/)).toHaveLength(1);
    expect(d.getAllByText("Pick where this workspace's folder is on this machine")).toHaveLength(2);
    expect(d.getAllByRole("button", { name: /^Choose a copy of / })).toHaveLength(3);
    expect(d.getByText("This entry cannot be opened")).toBeTruthy();
    expect(d.getByText("Already on this machine")).toBeTruthy();
    expect(d.getAllByRole("button", { name: /^Remove .* from my account$/ })).toHaveLength(9);
  });

  it("opens and closes the dialog on success", async () => {
    renderPage({ rows: [row({ workspaceId: "ws-x" })] });
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Open Remote" }));
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith("ws-x"));
    await vi.waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("says why a folder was refused", async () => {
    renderPage({
      rows: [row({})],
      openResult: { ok: false, reason: "different" },
    });
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Open Remote" }));
    expect(await screen.findByText("This folder holds a different workspace")).toBeTruthy();
  });

  it.each(["cancelled", "busy"])("a %s open shows no message", async (reason) => {
    renderPage({
      rows: [row({})],
      openResult: { ok: false, reason: "different" },
    });
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Open Remote" }));
    expect(await within(dialog).findByRole("alert")).toBeTruthy();
    open.mockResolvedValueOnce({ ok: false, reason });
    const button = within(dialog).getByRole("button", { name: "Open Remote" });
    fireEvent.click(button);
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it.each(["unknown", "not-openable"])("a %s open lists again", async (reason) => {
    renderPage({ rows: [row({})], openResult: { ok: false, reason } });
    const dialog = await openDialog();
    const before = list.mock.calls.length;
    fireEvent.click(await within(dialog).findByRole("button", { name: "Open Remote" }));
    await vi.waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before));
  });

  it("closes when the account signs out", async () => {
    renderPage({ rows: [row({})] });
    await openDialog();
    await act(async () => {
      emitAuth({ kind: "signed-out" });
    });
    await vi.waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("sends one removal for a double click", async () => {
    renderPage({ rows: [row({ workspaceId: "ws-x" })] });
    const dialog = await openDialog();
    removeFromAccount.mockImplementation(() => new Promise(() => undefined));
    const button = await within(dialog).findByRole("button", {
      name: "Remove Remote from my account",
    });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(removeFromAccount).toHaveBeenCalledTimes(1);
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("falls back to a generic message for other refusals", async () => {
    renderPage({
      rows: [row({})],
      openResult: { ok: false, reason: "unreadable" },
    });
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Open Remote" }));
    expect(await screen.findByText("Couldn't open this workspace. Try again.")).toBeTruthy();
  });

  it("removes from the account and lists again", async () => {
    renderPage({ rows: [row({ workspaceId: "ws-x" })] });
    const dialog = await openDialog();
    const before = list.mock.calls.length;
    fireEvent.click(
      await within(dialog).findByRole("button", {
        name: "Remove Remote from my account",
      }),
    );
    await vi.waitFor(() => expect(removeFromAccount).toHaveBeenCalledWith("ws-x"));
    await vi.waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before));
  });

  it("refreshes the list on window focus with the dialog closed, so the entry point can appear", async () => {
    renderPage({ rows: [] });
    await vi.waitFor(() => expect(list).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: MENU })).toBeNull();
    list.mockResolvedValue({ ok: true, rows: [row({})] });
    fireEvent.focus(window);
    expect(await screen.findByRole("button", { name: MENU })).toBeTruthy();
  });

  it("says so when the list cannot load", async () => {
    renderPage({ rows: [row({})] });
    const dialog = await openDialog();
    list.mockResolvedValue({ ok: false, reason: "failed" });
    fireEvent.focus(window);
    expect(
      await within(dialog).findByText("Couldn't load your workspaces. Try again."),
    ).toBeTruthy();
  });

  it("says the account is empty for an ok list with zero rows, not a load failure", async () => {
    renderPage({ rows: [row({})] });
    const dialog = await openDialog();
    list.mockResolvedValue({ ok: true, rows: [] });
    fireEvent.focus(window);
    expect(await within(dialog).findByText("No workspaces in your account yet.")).toBeTruthy();
    expect(within(dialog).queryByText("Couldn't load your workspaces. Try again.")).toBeNull();
  });

  it("shows an inline error when removing fails", async () => {
    renderPage({ rows: [row({})] });
    const dialog = await openDialog();
    removeFromAccount.mockResolvedValueOnce({ ok: false });
    fireEvent.click(
      await within(dialog).findByRole("button", { name: "Remove Remote from my account" }),
    );
    expect(await within(dialog).findByText("Couldn't remove it. Try again.")).toBeTruthy();
  });

  it("labels the row buttons with the workspace name", async () => {
    renderPage({
      rows: [
        row({ workspaceId: "1", name: "One", verdict: "open" }),
        row({ workspaceId: "2", name: "Two", verdict: "choose-copy" }),
      ],
    });
    const d = within(await openDialog());
    expect(d.getByRole("button", { name: "Open One" })).toBeTruthy();
    expect(d.getByRole("button", { name: "Choose a copy of Two" })).toBeTruthy();
    expect(d.getByRole("button", { name: "Remove One from my account" })).toBeTruthy();
    expect(d.getByRole("button", { name: "Remove Two from my account" })).toBeTruthy();
  });

  it("words the waiting refusal without naming a provider", async () => {
    renderPage({ rows: [row({})], openResult: { ok: false, reason: "waiting" } });
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Open Remote" }));
    expect(
      await screen.findByText(
        "Your cloud drive is still downloading this workspace. Try again in a moment.",
      ),
    ).toBeTruthy();
  });

  it("a refused switch after registering says so and re-lists the row as on this machine", async () => {
    renderPage({ rows: [row({})], openResult: { ok: false, reason: "switch-refused" } });
    const dialog = await openDialog();
    list.mockResolvedValue({ ok: true, rows: [row({ alreadyHere: true })] });
    fireEvent.click(await within(dialog).findByRole("button", { name: "Open Remote" }));
    expect(
      await screen.findByText(
        "Added to this machine, but Kaipu couldn't switch to it. Pick it from your workspaces.",
      ),
    ).toBeTruthy();
    expect(await within(dialog).findByText("Already on this machine")).toBeTruthy();
  });

  it("lists again when the dialog closes", async () => {
    renderPage({ rows: [row({})] });
    const dialog = await openDialog();
    const before = list.mock.calls.length;
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await vi.waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before));
  });

  it("ignores a refresh that was overtaken by a newer one", async () => {
    renderPage({ rows: [row({ name: "First" })] });
    const dialog = await openDialog();
    let releaseSlow: (v: DirectoryOpenList) => void = () => {};
    list.mockImplementationOnce(() => new Promise((resolve) => (releaseSlow = resolve)));
    list.mockResolvedValueOnce({ ok: true, rows: [row({ name: "Newest" })] });
    fireEvent.focus(window);
    fireEvent.focus(window);
    expect(await within(dialog).findByText("Newest")).toBeTruthy();
    await act(async () => {
      releaseSlow({ ok: true, rows: [row({ name: "Stale" })] });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(within(dialog).queryByText("Stale")).toBeNull();
    expect(within(dialog).getByText("Newest")).toBeTruthy();
  });

  it("drops the previous account's list when the user id changes without signing out", async () => {
    renderPage({ rows: [row({ name: "Account A workspace" })] });
    const dialog = within(await openDialog());
    expect(await dialog.findByText("Account A workspace")).toBeTruthy();
    let releaseA: (v: DirectoryOpenList) => void = () => {};
    // A focus refresh for account A (the dialog is open, so its listener is live) stays in flight.
    list.mockImplementationOnce(() => new Promise((resolve) => (releaseA = resolve)));
    list.mockResolvedValue({ ok: true, rows: [row({ name: "Account B workspace" })] });
    fireEvent.focus(window);
    const callsBeforeSwitch = list.mock.calls.length;
    await act(async () => {
      emitAuth({
        kind: "signed-in",
        userId: "other",
        email: "b@b.c",
        name: "B",
        entitlements: FREE_ENTITLEMENTS,
      });
    });
    // The switch itself must list again for account B.
    await vi.waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(callsBeforeSwitch));
    expect(await dialog.findByText("Account B workspace")).toBeTruthy();
    await act(async () => {
      releaseA({ ok: true, rows: [row({ name: "Account A workspace" })] });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(dialog.getByText("Account B workspace")).toBeTruthy();
    expect(dialog.queryByText("Account A workspace")).toBeNull();
  });
});
