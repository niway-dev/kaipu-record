import { useCallback, useRef, useState } from "react";
import { DEFAULT_BEAUTIFY, type BeautifyState } from "../beautify/backgrounds";
import type { BeautifyController } from "../beautify/use-beautify";
import { sameScene, type Annotation, type CropRect, type Scene } from "./scene";

export interface EditorScene {
  /** Beautify controls, shaped like BeautifyController so the panel is unchanged. */
  beautify: BeautifyController;
  annotations: Annotation[];
  selectedId: string | null;
  select(id: string | null): void;
  addAnnotation(annotation: Annotation): void;
  /** Edit an existing annotation as a single, undoable change (e.g. recolor). */
  commitAnnotation(id: string, patch: Partial<Annotation>): void;
  /** Snapshot the scene before a continuous interaction (move/draw). */
  beginInteract(): void;
  /** Commit the interaction to history if the scene changed. */
  endInteract(): void;
  /** Delete one annotation by id as a single undoable change (selection is not consulted). */
  removeAnnotation(id: string): void;
  removeSelected(): void;
  crop?: CropRect;
  /** Set the crop as one undoable change (Reset/Esc, or an external set). */
  setCrop(crop: CropRect | undefined): void;
  /**
   * Canvas mode: the export window, world-normalized (see `Scene.exportFrame`). Undefined =
   * the whole content box.
   */
  exportFrame?: CropRect;
  /**
   * Per-image crop: the base's crop, own radius and placement (see `Scene`). Carried from a
   * reopened document to the next save and export; the crop mode and the base's corner
   * handles write them through `commitBase`, so an edit never drops them.
   */
  baseCrop?: CropRect;
  baseRadius?: number;
  basePlacement?: Scene["basePlacement"];
  /**
   * Write the base's crop, own radius or placement as one undoable change (per-image crop,
   * unit 4). A key set to undefined is removed, so a base back to "whole" writes nothing.
   * `annotations` replaces the list in the same step: moving the base carries its locked
   * redactions along, and undo must put both back at once.
   */
  commitBase(patch: BasePatch): void;
  /** Set the export frame as one undoable change (Reset/Esc, or a crop drag release). */
  setExportFrame(frame: CropRect | undefined): void;
  /** Step the history; false when it did nothing (empty history, or a drag is open). */
  undo(): boolean;
  redo(): boolean;
  canUndo: boolean;
  canRedo: boolean;
}

/** Unified editor scene (beautify + annotations) with one undo/redo history. The
 *  initial beautify can be overridden (a re-opened flat screenshot starts unframed). */
export function useEditorScene(
  initialBeautify: BeautifyState = DEFAULT_BEAUTIFY,
  /** A reopened document's content (ADR 0053): the scene starts as saved, with an empty history. */
  initial?: Pick<
    Scene,
    "annotations" | "exportFrame" | "baseCrop" | "baseRadius" | "basePlacement"
  >,
): EditorScene {
  const [scene, setScene] = useState<Scene>(() => ({
    beautify: initialBeautify,
    annotations: initial?.annotations ?? [],
    ...(initial?.exportFrame ? { exportFrame: initial.exportFrame } : {}),
    ...(initial?.baseCrop ? { baseCrop: initial.baseCrop } : {}),
    ...(initial?.baseRadius !== undefined ? { baseRadius: initial.baseRadius } : {}),
    ...(initial?.basePlacement ? { basePlacement: initial.basePlacement } : {}),
  }));
  const [past, setPast] = useState<Scene[]>([]);
  const [future, setFuture] = useState<Scene[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const snapshot = useRef<Scene | null>(null);

  const commit = useCallback((next: Scene) => {
    // Read now: the updater below runs at the next render, after the ref has moved on.
    const prev = sceneRef.current;
    setPast((p) => [...p, prev]);
    setFuture([]);
    setScene(next);
    // Two commits in one tick (a crop session ended by a paste, then the pasted image) must
    // build on each other, not on the render before: the ref is the scene's source of truth
    // between renders, and the next render only confirms it.
    sceneRef.current = next;
  }, []);

  const beginInteract = useCallback(() => {
    snapshot.current = sceneRef.current;
  }, []);

  const endInteract = useCallback(() => {
    const snap = snapshot.current;
    snapshot.current = null;
    if (snap && !sameScene(snap, sceneRef.current)) {
      setPast((p) => [...p, snap]);
      setFuture([]);
    }
  }, []);

  // A drag owns the history until it ends: stepping through it mid-drag (a key chord) would let
  // `endInteract` push a stale snapshot over the step just taken.
  const undo = useCallback(() => {
    if (snapshot.current !== null || past.length === 0) return false;
    const cur = sceneRef.current;
    setFuture((f) => [cur, ...f]);
    setScene(past[past.length - 1]);
    setPast((p) => p.slice(0, -1));
    setSelectedId(null);
    return true;
  }, [past]);

  const redo = useCallback(() => {
    if (snapshot.current !== null || future.length === 0) return false;
    const cur = sceneRef.current;
    setPast((p) => [...p, cur]);
    setScene(future[0]);
    setFuture((f) => f.slice(1));
    setSelectedId(null);
    return true;
  }, [future]);

  const addAnnotation = useCallback(
    (annotation: Annotation) => {
      commit({ ...sceneRef.current, annotations: [...sceneRef.current.annotations, annotation] });
    },
    [commit],
  );

  const commitAnnotation = useCallback(
    (id: string, patch: Partial<Annotation>) => {
      commit({
        ...sceneRef.current,
        annotations: sceneRef.current.annotations.map((a) => {
          if (a.id !== id) return a;
          const next = { ...a, ...patch } as Record<string, unknown>;
          // An undefined value is no field, like `commitBase`: no dead key in the scene.
          for (const key of Object.keys(patch)) {
            if (next[key] === undefined) delete next[key];
          }
          return next as unknown as Annotation;
        }),
      });
    },
    [commit],
  );

  const setCrop = useCallback(
    (crop: CropRect | undefined) => {
      commit({ ...sceneRef.current, crop });
    },
    [commit],
  );

  const setExportFrame = useCallback(
    (exportFrame: CropRect | undefined) => {
      commit({ ...sceneRef.current, exportFrame });
    },
    [commit],
  );

  const commitBase = useCallback(
    (patch: BasePatch) => {
      const next: Scene = { ...sceneRef.current, ...patch };
      // An undefined value is no field: the scene and the document never carry a dead key.
      for (const key of ["baseCrop", "baseRadius", "basePlacement"] as const) {
        if (next[key] === undefined) delete next[key];
      }
      commit(next);
    },
    [commit],
  );

  const removeAnnotation = useCallback(
    (id: string) => {
      if (!sceneRef.current.annotations.some((a) => a.id === id)) return;
      commit({
        ...sceneRef.current,
        annotations: sceneRef.current.annotations.filter((a) => a.id !== id),
      });
      setSelectedId((cur) => (cur === id ? null : cur));
    },
    [commit],
  );

  const removeSelected = useCallback(() => {
    if (selectedId) removeAnnotation(selectedId);
  }, [selectedId, removeAnnotation]);

  const beautify: BeautifyController = {
    state: scene.beautify,
    commit: (patch) =>
      commit({ ...sceneRef.current, beautify: { ...sceneRef.current.beautify, ...patch } }),
    beginEdit: beginInteract,
    setLive: (patch) => setScene((s) => ({ ...s, beautify: { ...s.beautify, ...patch } })),
    endEdit: endInteract,
    undo,
    redo,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
  };

  return {
    beautify,
    annotations: scene.annotations,
    selectedId,
    select: setSelectedId,
    addAnnotation,
    commitAnnotation,
    beginInteract,
    endInteract,
    removeAnnotation,
    removeSelected,
    crop: scene.crop,
    setCrop,
    exportFrame: scene.exportFrame,
    baseCrop: scene.baseCrop,
    baseRadius: scene.baseRadius,
    basePlacement: scene.basePlacement,
    commitBase,
    setExportFrame,
    undo,
    redo,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
  };
} /** What `commitBase` writes: the base's own fields, and optionally the annotations that follow it. */
export type BasePatch = Partial<Pick<Scene, "baseCrop" | "baseRadius" | "basePlacement">> & {
  annotations?: Annotation[];
};
