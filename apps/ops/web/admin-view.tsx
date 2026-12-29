import { AdminPanel, createAdminKitClient } from "niway-admin-kit/admin";
import "niway-admin-kit/admin.css";

const client = createAdminKitClient();

export default function AdminView({ user }: { user: { email: string } }) {
  return <AdminPanel client={client} branding={{ appName: "Kaipu" }} locale="en" user={user} />;
}
