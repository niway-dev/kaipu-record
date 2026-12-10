import React from "react";
import { resolveActiveModel } from "@renderer/features/transcription/active-model";
import { ModelOffer } from "@renderer/features/transcription/model-offer";
import { useTranscriptionStatus } from "@renderer/features/transcription/use-transcription-status";
import { uiArea } from "@renderer/lib/ui-area";
import { useAppSettings } from "./use-app-settings";

/**
 * Settings → Transcription: the speech model offer, one row for the default model and one for
 * every other model the catalog lists. When the engine cannot run here, a single row says why
 * instead of repeating it per model. With two or more models installed each installed row also
 * says which one transcription uses and lets the user switch; with one there is nothing to pick.
 */
export function TranscriptionSettings(): React.JSX.Element | null {
  const { status, failures, download, cancel, remove } = useTranscriptionStatus();
  const { settings, update } = useAppSettings();
  if (!status) return null;

  const readyCount = status.models.filter((m) => m.status.state === "ready").length;
  const activeModel = resolveActiveModel(status, settings?.transcriptionModelId ?? null);

  const defaultModel = status.models.find((m) => m.id === status.defaultModelId) ?? null;
  const rows =
    status.availability.status === "unavailable"
      ? [defaultModel]
      : [defaultModel, ...status.models.filter((m) => m !== defaultModel)].filter(
          (m) => m !== null,
        );

  return (
    <>
      {rows.map((model) => {
        const selectable = readyCount >= 2 && model?.status.state === "ready";
        return (
          <ModelOffer
            key={model?.id ?? "unavailable"}
            ui={uiArea("settingsTranscription.model")}
            model={model}
            availability={status.availability}
            failure={model ? failures[model.id] : undefined}
            onDownload={() => model && void download(model.id)}
            onCancel={() => model && void cancel(model.id)}
            onRemove={() => model && void remove(model.id)}
            active={selectable ? model.id === activeModel?.id : undefined}
            onSelect={
              selectable ? () => void update({ transcriptionModelId: model.id }) : undefined
            }
          />
        );
      })}
    </>
  );
}
