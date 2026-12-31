import { TriangleAlert } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";

import { AccountControls } from "@/components/shell/account-controls";
import { StorageSummary } from "@/components/storage/storage-summary";
import { Notice } from "@/components/ui/notice";
import { PageHeading } from "@/components/ui/page-heading";
import { PageStack } from "@/components/ui/page-stack";
import { hasPassword, useEntitlements, useLinkedAccounts } from "@/hooks/use-account";
import { useSessionChanged } from "@/hooks/use-session-changed";
import { oauthErrorKey } from "@/lib/google-auth";

import { DangerZone } from "./danger-zone";
import { GoogleSignInControls } from "./google-sign-in-controls";
import { ProfileSection, type AccountUser } from "./profile-section";
import { SignInMethodsSection } from "./sign-in-methods-section";

export function AccountPage({
  user,
  oauthError,
}: {
  user: AccountUser;
  /** `?error=` from a failed "Connect Google" round trip (Better Auth's errorCallbackURL). */
  oauthError?: string;
}) {
  const t = useTranslations("account");
  const tAuth = useTranslations("auth");
  const entitlements = useEntitlements();
  const linked = useLinkedAccounts();
  const onSessionChanged = useSessionChanged();
  // Unverified only matters where the server holds cloud back for it: one that sends no mail
  // gives an unverified account everything.
  const cloudLocked = entitlements.data?.features.cloudUploads === false;
  return (
    <PageStack>
      <PageHeading title={t("title")} />
      {oauthError ? (
        <Notice
          tone="danger"
          role="alert"
          icon={<TriangleAlert size={18} />}
          title={tAuth(oauthErrorKey(oauthError))}
        />
      ) : null}
      <ProfileSection user={user} cloudLocked={cloudLocked} onSessionChanged={onSessionChanged} />
      <SignInMethodsSection googleControls={<GoogleSignInControls />} />
      <StorageSummary />
      <DangerZone email={user.email} hasPassword={hasPassword(linked.data)} />
      <AccountControls />
    </PageStack>
  );
}
