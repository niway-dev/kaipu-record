import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import type { TranscriptionModelInfo, TranscriptionStatus } from "@shared/types/transcription";
import { resetSettingsStoreForTests } from "@renderer/features/settings/settings-store";
import { STUB_SETTINGS } from "@renderer/test/stub-settings";
import { TranscriptionSettingsPage } from "./settings-pages";

const DEFAULT_ID = "parakeet-tdt-0.6b-v3-int8";
const V2_ID = "parakeet-tdt-0.6b-v2-int8";

function model(
  id: string,
  label: string,
  status: TranscriptionModelInfo["status"],
): TranscriptionModelInfo {
  return {
    id,
    label,
    languages: ["en"],
    sizeBytes: 640_000_000,
    location: `/models/${id}`,
    license: { name: "CC-BY-4.0", attribution: "Credit", url: "https://example.test/license" },
    status,
  };
}

function statusOf(models: TranscriptionModelInfo[]): TranscriptionStatus {
  return {
    availability: { status: "available" },
    defaultModelId: DEFAULT_ID,
    models,
    job: null,
  };
}

const realApi = window.electronAPI;

function renderPage(status: TranscriptionStatus, api: Partial<typeof window.electronAPI> = {}) {
  window.electronAPI = { ...realApi, getTranscriptionStatus: async () => status, ...api };
  const router = createMemoryRouter(
    [{ path: "/settings/transcription", element: <TranscriptionSettingsPage /> }],
    { initialEntries: ["/settings/transcription"] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  resetSettingsStoreForTests();
});

afterEach(() => {
  window.electronAPI = realApi;
});

describe("Transcription settings page", () => {
  it("offers the default model's download with its size and location", async () => {
    const download = vi.fn(async () => ({ status: "cancelled" as const }));
    renderPage(statusOf([model(DEFAULT_ID, "Parakeet v3", { state: "missing" })]), {
      downloadTranscriptionModel: download,
    });

    expect(await screen.findByRole("heading", { level: 1, name: /Transcription/ })).toBeVisible();
    const offer = await screen.findByTestId("model-offer");
    expect(within(offer).getByText("Parakeet v3")).toBeInTheDocument();
    expect(within(offer).getByText("640 MB")).toBeInTheDocument();

    fireEvent.click(within(offer).getByRole("button", { name: "Download" }));

    expect(download).toHaveBeenCalledWith(DEFAULT_ID);
  });

  it("puts the default model first and shows every other catalog model as its own row", async () => {
    renderPage(
      statusOf([
        model("other", "Other model", { state: "missing" }),
        model(DEFAULT_ID, "Parakeet v3", { state: "ready" }),
      ]),
    );

    const offers = await screen.findAllByTestId("model-offer");
    expect(offers.map((offer) => within(offer).getByRole("heading").textContent)).toEqual([
      "Parakeet v3",
      "Other model",
    ]);
  });

  it("cancels a running download", async () => {
    const cancel = vi.fn(async () => {});
    renderPage(
      statusOf([
        model(DEFAULT_ID, "Parakeet v3", {
          state: "downloading",
          receivedBytes: 64_000_000,
          totalBytes: 640_000_000,
        }),
      ]),
      { cancelTranscriptionModelDownload: cancel },
    );

    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    expect(cancel).toHaveBeenCalledWith(DEFAULT_ID);
  });

  it("removes an installed model only after the confirm", async () => {
    const remove = vi.fn(async () => {});
    renderPage(statusOf([model(DEFAULT_ID, "Parakeet v3", { state: "ready" })]), {
      removeTranscriptionModel: remove,
    });

    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove model" }));

    await waitFor(() => expect(remove).toHaveBeenCalledWith(DEFAULT_ID));
  });

  it("says why when the engine cannot run, even with no model listed", async () => {
    renderPage({
      availability: { status: "unavailable", reason: "unsupported-platform" },
      defaultModelId: DEFAULT_ID,
      models: [],
      job: null,
    });

    const offer = await screen.findByTestId("model-offer");
    expect(offer).toHaveAttribute("data-state", "unavailable");
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
  });

  describe("automatic transcription", () => {
    const AUTO = "Transcribe recordings automatically";

    it("shows the switch on by default when the engine is available", async () => {
      renderPage(statusOf([model(DEFAULT_ID, "Parakeet v3", { state: "ready" })]));

      expect(await screen.findByRole("switch", { name: AUTO })).toBeChecked();
    });

    it("is shown even before a model is installed, since turning it off is still the user's call", async () => {
      renderPage(statusOf([model(DEFAULT_ID, "Parakeet v3", { state: "missing" })]));

      expect(await screen.findByRole("switch", { name: AUTO })).toBeChecked();
    });

    it("saves the choice when the user turns it off", async () => {
      const updateSettings = vi.fn(async (patch: object) => ({ ...STUB_SETTINGS, ...patch }));
      renderPage(statusOf([model(DEFAULT_ID, "Parakeet v3", { state: "ready" })]), {
        updateSettings: updateSettings as never,
      });

      fireEvent.click(await screen.findByRole("switch", { name: AUTO }));

      await waitFor(() =>
        expect(updateSettings).toHaveBeenCalledWith({ autoTranscribeRecordings: false }),
      );
    });

    it("shows the saved choice", async () => {
      renderPage(statusOf([model(DEFAULT_ID, "Parakeet v3", { state: "ready" })]), {
        getSettings: async () => ({ ...STUB_SETTINGS, autoTranscribeRecordings: false }),
      });

      await waitFor(async () =>
        expect(await screen.findByRole("switch", { name: AUTO })).not.toBeChecked(),
      );
    });

    it("is left out when the engine cannot run here", async () => {
      renderPage({
        availability: { status: "unavailable", reason: "unsupported-platform" },
        defaultModelId: DEFAULT_ID,
        models: [],
        job: null,
      });

      await screen.findByTestId("model-offer");
      expect(screen.queryByRole("switch", { name: AUTO })).toBeNull();
    });
  });

  describe("with two installed models", () => {
    const both = () =>
      statusOf([
        model(DEFAULT_ID, "Parakeet v3", { state: "ready" }),
        model(V2_ID, "Parakeet v2", { state: "ready" }),
      ]);
    const rowOf = async (label: string) =>
      (await screen.findAllByTestId("model-offer")).find((offer) =>
        within(offer).queryByText(label),
      )!;

    it("marks the default model Active until the user picks another", async () => {
      renderPage(both());

      expect(within(await rowOf("Parakeet v3")).getByText("Active")).toBeInTheDocument();
      const v2 = await rowOf("Parakeet v2");
      expect(within(v2).getByText("Installed")).toBeInTheDocument();
      expect(within(v2).getByRole("button", { name: "Use this model" })).toBeInTheDocument();
    });

    it("saves the model the user picks as the active one", async () => {
      const updateSettings = vi.fn(async (patch: object) => ({ ...STUB_SETTINGS, ...patch }));
      renderPage(both(), { updateSettings: updateSettings as never });

      fireEvent.click(
        within(await rowOf("Parakeet v2")).getByRole("button", { name: "Use this model" }),
      );

      await waitFor(() =>
        expect(updateSettings).toHaveBeenCalledWith({ transcriptionModelId: V2_ID }),
      );
    });

    it("shows the saved model as Active", async () => {
      renderPage(both(), {
        getSettings: async () => ({ ...STUB_SETTINGS, transcriptionModelId: V2_ID }),
      });

      await waitFor(async () =>
        expect(within(await rowOf("Parakeet v2")).getByText("Active")).toBeInTheDocument(),
      );
      expect(
        within(await rowOf("Parakeet v3")).getByRole("button", { name: "Use this model" }),
      ).toBeInTheDocument();
    });

    it("falls back to the other model when the saved one is no longer installed", async () => {
      renderPage(
        statusOf([
          model(DEFAULT_ID, "Parakeet v3", { state: "ready" }),
          model(V2_ID, "Parakeet v2", { state: "missing" }),
        ]),
        { getSettings: async () => ({ ...STUB_SETTINGS, transcriptionModelId: V2_ID }) },
      );

      const offers = await screen.findAllByTestId("model-offer");
      expect(offers).toHaveLength(2);
      expect(screen.queryByText("Active")).toBeNull();
      expect(screen.queryByRole("button", { name: "Use this model" })).toBeNull();
    });
  });
});
