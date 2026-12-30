import { useCallback, useEffect, useState } from "react";
import { AdminPanel, createAdminKitClient } from "niway-admin-kit/admin";
import type { AddonId, AdminSection } from "niway-admin-kit/admin";
import "niway-admin-kit/admin.css";
import { PeopleSection } from "./people-section";

const client = createAdminKitClient();

const sections: readonly AdminSection<"people">[] = [
  { id: "people", title: "People", icon: "users", render: () => <PeopleSection /> },
];

type PanelSection = "people" | AddonId;

function sectionFromPath(): PanelSection | undefined {
  return location.pathname.replace(/\/+$/, "") === "/people" ? "people" : undefined;
}

export default function AdminView({ user }: { user: { email: string } }) {
  const [section, setSection] = useState<PanelSection | undefined>(() => sectionFromPath());

  useEffect(() => {
    const onPopState = () => setSection(sectionFromPath());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const onSectionChange = useCallback((id: PanelSection) => {
    setSection(id);
    const path = id === "people" ? "/people" : "/";
    if (location.pathname !== path) window.history.pushState(null, "", path);
  }, []);

  return (
    <AdminPanel
      client={client}
      branding={{ appName: "Kaipu" }}
      locale="en"
      user={user}
      sections={sections}
      section={section}
      onSectionChange={onSectionChange}
    />
  );
}
