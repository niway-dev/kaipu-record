import { useCallback, useEffect, useState } from "react";
import { AdminPanel } from "niway-admin-kit/admin";
import type { AdminSection } from "niway-admin-kit/admin";
import { createAdminKitClient } from "niway-admin-kit/client";
import "niway-admin-kit/admin.css";
import { pathForSection, sectionFromPath } from "./panel-section";
import type { PanelSection } from "./panel-section";
import { PeopleSection } from "./people-section";

const client = createAdminKitClient({ basePath: "/api/admin-kit" });

const sections: readonly AdminSection<"people">[] = [
  { id: "people", title: "People", icon: "users", render: () => <PeopleSection /> },
];

export default function AdminView({ user }: { user: { email: string } }) {
  const [section, setSection] = useState<PanelSection>(() => sectionFromPath(location.pathname));

  useEffect(() => {
    const onPopState = () => setSection(sectionFromPath(location.pathname));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const onSectionChange = useCallback((id: PanelSection) => {
    setSection(id);
    const path = pathForSection(id);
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
