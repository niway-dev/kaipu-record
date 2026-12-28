import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { TagColor } from "@kaipu/domain/constants";
import type {
  WorkspaceCreateResult,
  WorkspaceEditRequest,
  WorkspaceEditResult,
  WorkspaceRelocateResult,
  WorkspaceRemoveResult,
  WorkspacesState,
  DirectoryChangeResult,
} from "@shared/types/workspaces";
import { FREE_ENTITLEMENTS } from "@shared/entitlements";
import { WorkspacesProvider } from "@renderer/features/workspaces/workspaces-context";
import { WorkspacesSettingsPage } from "./settings-pages";

const syncedFlag = vi.hoisted(() => ({ on: false }));
const directoryFlagRef = vi.hoisted(() => ({ on: false }));
vi.mock("@renderer/features/analytics/use-flag", () => ({
  useFlag: (name: string) =>
    (name === "synced-workspaces" && syncedFlag.on) ||
    (name === "workspace-directory" && directoryFlagRef.on),
}));

const showToast = vi.hoisted(() => vi.fn());
vi.mock("@renderer/ui/toast-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@renderer/ui/toast-store")>()),
  showToast,
}));

const view = (id: string, name: string): WorkspacesState["workspaces"][number] => ({
  id,
  name,
  color: "rose",
  initials: name.slice(0, 1),
  path: `/Users/me/${name}`,
  volume: null,
  state: "available",
  itemCount: 1,
  device: "1",
  sync: null,
});
const STATE: WorkspacesState = {
  activeId: "ws-a",
  generation: 1,
  hintDismissed: true,
  busy: null,
  readOnly: false,
  workspaces: [view("ws-a", "Alpha"), view("ws-b", "Bravo")],
};

const realApi = window.electronAPI;
let remove: ReturnType<typeof vi.fn<(id: string) => Promise<WorkspaceRemoveResult>>>;

function renderPage(result: WorkspaceRemoveResult): void {
  remove = vi.fn(async () => result);
  window.electronAPI = {
    ...realApi,
    workspaces: { ...realApi.workspaces, list: async () => STATE, remove },
  };
  render(
    <WorkspacesProvider>
      <WorkspacesSettingsPage />
    </WorkspacesProvider>,
  );
}

const confirmRemoval = async (): Promise<void> => {
  fireEvent.click(await screen.findByRole("button", { name: "Remove from list" }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(
    // The dialog's own confirm button, not the row's.
    Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent === "Remove from list",
    )!,
  );
};

beforeEach(() => {
  showToast.mockClear();
  syncedFlag.on = false;
  directoryFlagRef.on = false;
});
afterEach(() => {
  window.electronAPI = realApi;
});

describe("Settings → Workspaces → Remove from list", () => {
  it("says why when main refuses (the workspace became active after the dialog opened)", async () => {
    renderPage({ ok: false, reason: "active" });
    await confirmRemoval();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledOnce());
    expect(showToast.mock.calls[0]?.[0].message).toBe(
      "Bravo is the active workspace. Switch to another one first.",
    );
  });

  it("says so when the workspace is already gone", async () => {
    renderPage({ ok: false, reason: "unknown" });
    await confirmRemoval();
    await vi.waitFor(() =>
      expect(showToast.mock.calls[0]?.[0].message).toBe("That workspace is no longer in the list."),
    );
  });

  it("explains the other refusals too", async () => {
    renderPage({ ok: false, reason: "last" });
    await confirmRemoval();
    await vi.waitFor(() =>
      expect(showToast.mock.calls[0]?.[0].message).toBe("Kaipu keeps at least one workspace."),
    );
  });

  it("stays quiet when the removal worked", async () => {
    renderPage({ ok: true });
    await confirmRemoval();
    await vi.waitFor(() => expect(remove).toHaveBeenCalledWith("ws-b"));
    expect(showToast).not.toHaveBeenCalled();
  });
});

describe("Settings → Workspaces → Edit and New workspace", () => {
  let edit: ReturnType<typeof vi.fn<(input: WorkspaceEditRequest) => Promise<WorkspaceEditResult>>>;
  let create: ReturnType<
    typeof vi.fn<(input: { name: string; color: TagColor }) => Promise<WorkspaceCreateResult>>
  >;
  let emit: ((state: WorkspacesState) => void) | null;

  function renderEditable(
    editResult: WorkspaceEditResult,
    createResult?: WorkspaceCreateResult,
  ): void {
    emit = null;
    edit = vi.fn(async () => editResult);
    create = vi.fn(async () => createResult ?? { ok: false as const, reason: "exists" as const });
    window.electronAPI = {
      ...realApi,
      workspaces: {
        ...realApi.workspaces,
        list: async () => STATE,
        edit,
        create,
        checkLocation: async (name: string) => ({
          path: `/Users/me/Kaipu Record — ${name.trim()}`,
          state: "free" as const,
        }),
        onChanged: (callback) => {
          emit = callback;
          return () => (emit = null);
        },
      },
    };
    render(
      <WorkspacesProvider>
        <WorkspacesSettingsPage />
      </WorkspacesProvider>,
    );
  }

  it("edits a workspace from its row, prefilled, and sends only what changed", async () => {
    renderEditable({
      ok: true,
      workspace: { ...view("ws-b", "Bravo 2"), color: "rose" },
      savedToFolder: true,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Edit Bravo" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Edit workspace" });
    const input = dialog.querySelector("input")!;
    expect(input).toHaveValue("Bravo");

    fireEvent.change(input, { target: { value: "Bravo 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(edit).toHaveBeenCalledWith({ id: "ws-b", name: "Bravo 2" }));
    await vi.waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(showToast).not.toHaveBeenCalled();
  });

  it("the row shows the new name and initials once main broadcasts the change", async () => {
    renderEditable({ ok: true, workspace: view("ws-b", "Bravo"), savedToFolder: true });
    await screen.findByText("Bravo");

    act(() => {
      emit?.({
        ...STATE,
        workspaces: [view("ws-a", "Alpha"), { ...view("ws-b", "Studio B"), initials: "SB" }],
      });
    });

    expect(await screen.findByText("Studio B")).toBeInTheDocument();
    expect(screen.queryByText("Bravo")).toBeNull();
    expect(screen.getByText("SB")).toBeInTheDocument();
  });

  it("says where the change went when the workspace is not connected", async () => {
    renderEditable({ ok: true, workspace: view("ws-b", "Bravo 2"), savedToFolder: false });
    fireEvent.click(await screen.findByRole("button", { name: "Edit Bravo" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.change(dialog.querySelector("input")!, { target: { value: "Bravo 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(showToast).toHaveBeenCalledOnce());
    expect(showToast.mock.calls[0]?.[0].message).toBe(
      "Saved. Bravo 2 isn't connected, so the change reaches its folder when you reconnect it.",
    );
  });

  it("creating a workspace closes the dialog, and a refused switch is explained", async () => {
    renderEditable(
      { ok: true, workspace: view("ws-b", "Bravo"), savedToFolder: true },
      {
        ok: true,
        workspace: view("ws-c", "Charlie"),
        switchResult: { ok: false, reason: "recording" },
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: "New workspace" }));
    const dialog = await screen.findByRole("alertdialog", { name: "New workspace" });
    fireEvent.change(dialog.querySelector("input")!, { target: { value: "Charlie" } });
    const submit = screen.getByRole("button", { name: "Create workspace" });
    await vi.waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);

    await vi.waitFor(() =>
      expect(create).toHaveBeenCalledWith({ name: "Charlie", color: "coral" }),
    );
    await vi.waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(showToast.mock.calls[0]?.[0].message).toBe("Finish the recording or export first");
  });
});

describe("Settings → Workspaces → Change folder…", () => {
  const away: WorkspacesState["workspaces"][number] = {
    ...view("ws-b", "Bravo"),
    state: "unavailable",
    reason: "missing",
    path: "/Volumes/Old drive/Bravo",
  };
  let relocate: ReturnType<typeof vi.fn<(id: string) => Promise<WorkspaceRelocateResult>>>;

  function renderPageWith(result: WorkspaceRelocateResult, bravo = away): void {
    relocate = vi.fn(async () => result);
    window.electronAPI = {
      ...realApi,
      workspaces: {
        ...realApi.workspaces,
        list: async () => ({ ...STATE, workspaces: [view("ws-a", "Alpha"), bravo] }),
        relocate,
      },
    };
    render(
      <WorkspacesProvider>
        <WorkspacesSettingsPage />
      </WorkspacesProvider>,
    );
  }

  it("a disconnected workspace's row offers Change folder… as the fix", async () => {
    renderPageWith({ ok: false, reason: "cancelled" });
    fireEvent.click(await screen.findByRole("button", { name: "Change folder…" }));

    await vi.waitFor(() => expect(relocate).toHaveBeenCalledWith("ws-b"));
    // Closing the picker is the user's own answer: no toast.
    expect(showToast).not.toHaveBeenCalled();
  });

  it("a connected workspace's row does not (it is in its Edit dialog)", async () => {
    renderPageWith({ ok: false, reason: "cancelled" }, view("ws-b", "Bravo"));
    await screen.findByText("Bravo");
    expect(screen.queryByRole("button", { name: "Change folder…" })).toBeNull();
  });

  it("says when the workspace points at the new folder", async () => {
    renderPageWith({ ok: true, workspace: view("ws-b", "Bravo") });
    fireEvent.click(await screen.findByRole("button", { name: "Change folder…" }));

    await vi.waitFor(() => expect(showToast).toHaveBeenCalledOnce());
    expect(showToast.mock.calls[0]?.[0].message).toBe("Done. Bravo now points to the new folder.");
  });

  it("explains a refused folder in a toast, naming the other workspace", async () => {
    renderPageWith({ ok: false, reason: "different", workspaceName: "Personal" });
    fireEvent.click(await screen.findByRole("button", { name: "Change folder…" }));

    await vi.waitFor(() => expect(showToast).toHaveBeenCalledOnce());
    expect(showToast.mock.calls[0]?.[0].message).toContain("“Personal”");
  });

  it("says a changed folder in the Edit dialog the same way", async () => {
    renderPageWith({ ok: true, workspace: view("ws-b", "Bravo") }, view("ws-b", "Bravo"));
    fireEvent.click(await screen.findByRole("button", { name: "Edit Bravo" }));
    await screen.findByRole("alertdialog", { name: "Edit workspace" });
    fireEvent.click(screen.getByRole("button", { name: "Change folder…" }));

    await vi.waitFor(() => expect(relocate).toHaveBeenCalledWith("ws-b"));
    await vi.waitFor(() =>
      expect(showToast.mock.calls[0]?.[0].message).toBe(
        "Done. Bravo now points to the new folder.",
      ),
    );
    // The folder is already changed; the dialog stays for the name and color.
    expect(screen.getByRole("alertdialog", { name: "Edit workspace" })).toBeInTheDocument();
  });
});

describe("Settings → Workspaces: a synced folder (decisions 13 and 15)", () => {
  const renderSynced = (sync: string = "google-drive", enabled = true): void => {
    window.electronAPI = {
      ...realApi,
      workspaces: {
        ...realApi.workspaces,
        list: async () => ({
          ...STATE,
          workspaces: [
            view("ws-a", "Alpha"),
            {
              ...view("ws-b", "Bravo"),
              sync: sync as never,
              connection: {
                provider: sync as never,
                account: "me",
                folder: "assets",
                labelProvider: sync as never,
                cloudFolderFeatures: enabled,
              },
            },
          ],
        }),
      },
    };
    render(
      <WorkspacesProvider>
        <WorkspacesSettingsPage />
      </WorkspacesProvider>,
    );
  };

  it("with synced-workspaces on, labels a workspace inside Google Drive as synced by it", async () => {
    syncedFlag.on = true;
    renderSynced();
    expect(await screen.findByText(/\/Users\/me\/Bravo · Synced by Google Drive/)).toBeTruthy();
    expect(screen.queryByText(/\/Users\/me\/Alpha.*Synced/)).toBeNull();
  });

  it("an unknown provider reads as a synced folder, not as 'Synced by A cloud provider'", async () => {
    syncedFlag.on = true;
    renderSynced("cloud-provider");
    expect(await screen.findByText(/\/Users\/me\/Bravo · Synced folder$/)).toBeTruthy();
  });

  it("with the workspace switch off, hides the provider and offers the switch only for synced rows", async () => {
    syncedFlag.on = true;
    renderSynced("google-drive", false);
    expect(
      await screen.findByRole("switch", { name: "Cloud folder features — Bravo" }),
    ).not.toBeChecked();
    expect(screen.queryByRole("switch", { name: /Alpha/ })).toBeNull();
    expect(screen.queryByText(/Synced by|Google Drive/)).toBeNull();
  });

  it("with synced-workspaces off, names no provider anywhere", async () => {
    renderSynced();
    expect(await screen.findByText("/Users/me/Bravo")).toBeTruthy();
    expect(screen.queryByText(/Synced by|Google Drive/)).toBeNull();
  });

  it("hides the Connections section when no workspace is synced", async () => {
    syncedFlag.on = true;
    window.electronAPI = {
      ...realApi,
      workspaces: { ...realApi.workspaces, list: async () => STATE },
    };
    render(
      <WorkspacesProvider>
        <WorkspacesSettingsPage />
      </WorkspacesProvider>,
    );
    await screen.findByText("Alpha");
    expect(screen.queryByText("Connections")).toBeNull();
  });

  it("toggling Cloud folder features calls edit and shows a toast on refusal", async () => {
    syncedFlag.on = true;
    const edit = vi.fn(async () => ({ ok: false as const, reason: "not-writable" as const }));
    window.electronAPI = {
      ...realApi,
      workspaces: {
        ...realApi.workspaces,
        edit,
        list: async () => ({
          ...STATE,
          workspaces: [
            view("ws-a", "Alpha"),
            {
              ...view("ws-b", "Bravo"),
              sync: "google-drive",
              connection: {
                provider: "google-drive",
                account: "me",
                folder: "assets",
                labelProvider: "google-drive",
                cloudFolderFeatures: false,
              },
            },
          ],
        }),
      },
    };
    render(
      <WorkspacesProvider>
        <WorkspacesSettingsPage />
      </WorkspacesProvider>,
    );
    const toggle = await screen.findByRole("switch", { name: "Cloud folder features — Bravo" });
    fireEvent.click(toggle);
    await vi.waitFor(() =>
      expect(edit).toHaveBeenCalledWith({ id: "ws-b", cloudFolderFeatures: true }),
    );
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledOnce());
  });

  it("disables the toggle and explains when a synced workspace has no derived connection", async () => {
    syncedFlag.on = true;
    window.electronAPI = {
      ...realApi,
      workspaces: {
        ...realApi.workspaces,
        list: async () => ({
          ...STATE,
          workspaces: [
            view("ws-a", "Alpha"),
            { ...view("ws-b", "Bravo"), sync: "google-drive", connection: undefined },
          ],
        }),
      },
    };
    render(
      <WorkspacesProvider>
        <WorkspacesSettingsPage />
      </WorkspacesProvider>,
    );
    const toggle = await screen.findByRole("switch", { name: "Cloud folder features — Bravo" });
    expect(toggle).toBeDisabled();
    expect(
      screen.getByText(
        "Cloud folder features unavailable: the synced account root could not be identified.",
      ),
    ).toBeInTheDocument();
  });
});

describe("Settings → Workspaces → Show on my other machines", () => {
  const SWITCH = "Show on my other machines";
  let publish: ReturnType<typeof vi.fn<(id: string) => Promise<DirectoryChangeResult>>>;
  let unpublish: ReturnType<typeof vi.fn<(id: string) => Promise<DirectoryChangeResult>>>;
  let authAsked: ReturnType<typeof vi.fn<() => void>>;

  /** The list is loaded and the auth answer has been applied, so an absence is a real one. */
  async function listAndAuthSettled(): Promise<void> {
    await screen.findByText("Alpha");
    await vi.waitFor(() => expect(authAsked).toHaveBeenCalled());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  function renderDirectory(opts: {
    signedIn: boolean;
    published?: boolean;
    /** Who published it, as cached on this machine. */
    publishedBy?: string;
    /** The signed-in user. */
    userId?: string;
    authNeverResolves?: boolean;
    result?: DirectoryChangeResult;
  }): void {
    publish = vi.fn(async () => opts.result ?? { ok: true });
    unpublish = vi.fn(async () => opts.result ?? { ok: true });
    authAsked = vi.fn<() => void>();
    const first = {
      ...view("ws-a", "Alpha"),
      ...(opts.published ? { published: true as const, publishedBy: opts.publishedBy ?? "u" } : {}),
    };
    window.electronAPI = {
      ...realApi,
      getAuthStatus: async () => {
        authAsked();
        if (opts.authNeverResolves) return new Promise<never>(() => undefined);
        return opts.signedIn
          ? {
              kind: "signed-in",
              userId: opts.userId ?? "u",
              email: "a@b.c",
              name: "A",
              entitlements: FREE_ENTITLEMENTS,
            }
          : { kind: "signed-out" };
      },
      workspaceDirectory: { ...realApi.workspaceDirectory, publish, unpublish },
      workspaces: {
        ...realApi.workspaces,
        list: async () => ({ ...STATE, workspaces: [first] }),
      },
    };
    render(
      <WorkspacesProvider>
        <WorkspacesSettingsPage />
      </WorkspacesProvider>,
    );
  }

  beforeEach(() => {
    directoryFlagRef.on = true;
  });

  it("shows the switch on only for the account that published it", async () => {
    renderDirectory({ signedIn: true, published: true, publishedBy: "u1", userId: "u2" });
    expect(
      await screen.findByRole("switch", { name: /Show on my other machines/ }),
    ).not.toBeChecked();
  });

  it("shows the switch on for the account that published it", async () => {
    renderDirectory({ signedIn: true, published: true, publishedBy: "u1", userId: "u1" });
    expect(await screen.findByRole("switch", { name: /Show on my other machines/ })).toBeChecked();
  });

  it("labels each row with its workspace and explains the switch once for the section", async () => {
    renderDirectory({ signedIn: true });
    const toggle = await screen.findByRole("switch", { name: /Show on my other machines/ });
    expect(toggle.getAttribute("aria-label")).toMatch(/: \S/);
    expect(
      screen.getByText(
        "Lists the workspaces you turn on in your Kaipu account, so you can open them on another machine.",
      ),
    ).toBeTruthy();
  });

  it("hides the whole section when signed out and nothing is published", async () => {
    renderDirectory({ signedIn: false });
    await listAndAuthSettled();
    expect(screen.queryByText("Your other machines")).toBeNull();
  });

  it("renders nothing for the section until the sign-in state is known", async () => {
    renderDirectory({ signedIn: true, authNeverResolves: true });
    await screen.findByText("Alpha");
    expect(screen.queryByText("Your other machines")).toBeNull();
  });

  it("is hidden entirely with the flag off", async () => {
    directoryFlagRef.on = false;
    renderDirectory({ signedIn: true, published: true });
    await listAndAuthSettled();
    expect(screen.queryByText(SWITCH)).toBeNull();
    expect(screen.queryByLabelText("This machine's name on your other machines")).toBeNull();
  });

  it("is hidden when signed out and the workspace is not published", async () => {
    renderDirectory({ signedIn: false });
    await listAndAuthSettled();
    expect(screen.queryByText(SWITCH)).toBeNull();
  });

  it("is disabled with a helper when signed out and the workspace is published", async () => {
    renderDirectory({ signedIn: false, published: true });
    const toggle = await screen.findByRole("switch", { name: /Show on my other machines/ });
    expect(toggle).toBeDisabled();
    expect(screen.getByText("Sign in to remove it from your other machines")).toBeTruthy();
  });

  it("publishes through the main process", async () => {
    renderDirectory({ signedIn: true });
    const toggle = await screen.findByRole("switch", { name: /Show on my other machines/ });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith("ws-a"));
    expect(unpublish).not.toHaveBeenCalled();
  });

  it("unpublishes a published workspace", async () => {
    renderDirectory({ signedIn: true, published: true });
    const toggle = await screen.findByRole("switch", { name: /Show on my other machines/ });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    await vi.waitFor(() => expect(unpublish).toHaveBeenCalledWith("ws-a"));
  });

  it("reverts the switch and says so when the update fails", async () => {
    renderDirectory({ signedIn: true, result: { ok: false, reason: "failed" } });
    const toggle = await screen.findByRole("switch", { name: /Show on my other machines/ });
    fireEvent.click(toggle);
    expect(await screen.findByText("Couldn't update your other machines. Try again.")).toBeTruthy();
    expect(toggle).not.toBeChecked();
  });

  it("saves the machine name on blur and shows the label in use", async () => {
    renderDirectory({ signedIn: true });
    const setLabel = vi.fn(async (label: string) => (label === "" ? "Linux PC" : label.trim()));
    window.electronAPI.workspaceDirectory.setInstallationLabel = setLabel;
    const field = await screen.findByLabelText("This machine's name on your other machines");
    await vi.waitFor(() => expect(field).toHaveValue("Linux PC"));
    fireEvent.change(field, { target: { value: " Desk " } });
    fireEvent.blur(field);
    await vi.waitFor(() => expect(setLabel).toHaveBeenCalledWith(" Desk "));
    await vi.waitFor(() => expect(field).toHaveValue("Desk"));
  });

  it("does not save the machine name on a blur that changed nothing", async () => {
    renderDirectory({ signedIn: true });
    const setLabel = vi.fn(async (label: string) => label);
    window.electronAPI.workspaceDirectory.setInstallationLabel = setLabel;
    const field = await screen.findByLabelText("This machine's name on your other machines");
    await vi.waitFor(() => expect(field).toHaveValue("Linux PC"));
    fireEvent.blur(field);
    fireEvent.change(field, { target: { value: "Desk" } });
    fireEvent.blur(field);
    await vi.waitFor(() => expect(setLabel).toHaveBeenCalledTimes(1));
    fireEvent.blur(field);
    expect(setLabel).toHaveBeenCalledTimes(1);
  });

  it("a save answer does not overwrite text typed while it was pending", async () => {
    renderDirectory({ signedIn: true });
    let answer: (label: string) => void = () => undefined;
    const setLabel = vi.fn(() => new Promise<string>((resolve) => (answer = resolve)));
    window.electronAPI.workspaceDirectory.setInstallationLabel = setLabel;
    const field = await screen.findByLabelText("This machine's name on your other machines");
    await vi.waitFor(() => expect(field).toHaveValue("Linux PC"));
    fireEvent.change(field, { target: { value: "Desk" } });
    fireEvent.blur(field);
    fireEvent.change(field, { target: { value: "Studio" } });
    await act(async () => answer("Desk"));
    expect(field).toHaveValue("Studio");
  });

  it("puts the saved machine name back when a save fails", async () => {
    renderDirectory({ signedIn: true });
    const setLabel = vi.fn(() => Promise.reject(new Error("x")));
    window.electronAPI.workspaceDirectory.setInstallationLabel = setLabel;
    const field = await screen.findByLabelText("This machine's name on your other machines");
    await vi.waitFor(() => expect(field).toHaveValue("Linux PC"));
    fireEvent.change(field, { target: { value: "Desk" } });
    fireEvent.blur(field);
    await vi.waitFor(() => expect(field).toHaveValue("Linux PC"));
  });

  it("sends the saved name again when it is typed back while a save is pending", async () => {
    renderDirectory({ signedIn: true });
    const resolvers: ((label: string) => void)[] = [];
    const setLabel = vi.fn(
      (label: string) => new Promise<string>((resolve) => resolvers.push(() => resolve(label))),
    );
    window.electronAPI.workspaceDirectory.setInstallationLabel = setLabel;
    const field = await screen.findByLabelText("This machine's name on your other machines");
    await vi.waitFor(() => expect(field).toHaveValue("Linux PC"));
    fireEvent.change(field, { target: { value: "Desk" } });
    fireEvent.blur(field);
    fireEvent.change(field, { target: { value: "Linux PC" } });
    fireEvent.blur(field);
    expect(setLabel.mock.calls.map(([label]) => label)).toEqual(["Desk", "Linux PC"]);
    for (const resolve of resolvers) resolve("");
    await vi.waitFor(() => expect(field).toHaveValue("Linux PC"));
  });

  it("keeps the machine name disabled when it could not be loaded", async () => {
    window.electronAPI.workspaceDirectory.getInstallationLabel = () =>
      Promise.reject(new Error("x"));
    renderDirectory({ signedIn: true });
    const field = await screen.findByLabelText("This machine's name on your other machines");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(field).toBeDisabled();
  });

  it("does not save the machine name before it has loaded", async () => {
    renderDirectory({ signedIn: true });
    const setLabel = vi.fn(async (label: string) => label);
    window.electronAPI.workspaceDirectory.setInstallationLabel = setLabel;
    window.electronAPI.workspaceDirectory.getInstallationLabel = () =>
      Promise.reject(new Error("x"));
    const field = await screen.findByLabelText("This machine's name on your other machines");
    fireEvent.blur(field);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(setLabel).not.toHaveBeenCalled();
  });
});
