import type { AddonId } from "niway-admin-kit/admin";

export type PanelSection = "people" | AddonId;

export function sectionFromPath(pathname: string): PanelSection {
  return pathname.replace(/\/+$/, "") === "/people" ? "people" : "features";
}

export function pathForSection(section: PanelSection): string {
  return section === "people" ? "/people" : "/";
}
