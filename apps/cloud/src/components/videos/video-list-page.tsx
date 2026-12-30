import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@kaipu/i18n";

import { CredentialDroppedNotice } from "@/components/account/credential-dropped-notice";
import { VerificationNotice } from "@/components/account/verification-notice";
import { kl } from "../auth/auth.stylex";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { GlowBox } from "@/components/ui/glow-box";
import { PageHeading } from "@/components/ui/page-heading";
import { PageStack } from "@/components/ui/page-stack";
import { Skeleton } from "@/components/ui/skeleton";
import { useEntitlements } from "@/hooks/use-account";
import { useSessionChanged } from "@/hooks/use-session-changed";
import { useVideoList } from "@/hooks/use-videos";
import { statusOf } from "@/lib/api-error";

import { FirstVisitWelcome } from "./first-visit-welcome";
import { LoadErrorNotice } from "./load-error-notice";
import { SessionExpiredNotice } from "./session-expired-notice";
import { UploadsOffNotice } from "./uploads-off-notice";
import { VideoRow } from "./video-row";

export function VideoListPage({ user }: { user: { id: string; email: string } }) {
  const t = useTranslations("videos");
  const list = useVideoList();
  const entitlements = useEntitlements();
  const onSessionChanged = useSessionChanged();
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];

  let body: React.ReactNode;
  if (list.isPending) {
    body = (
      <div aria-busy="true" {...stylex.props(s.stack)}>
        <span role="status" {...stylex.props(s.srOnly)}>
          {t("loading")}
        </span>
        <Skeleton height={70} />
        <Skeleton height={70} />
        <Skeleton height={70} />
      </div>
    );
  } else if (statusOf(list.error) === 401) {
    body = <SessionExpiredNotice returnTo="/videos" />;
  } else if (!list.data) {
    body = <LoadErrorNotice title={t("loadFailed")} onRetry={() => void list.refetch()} />;
  } else if (items.length === 0) {
    body = (
      <GlowBox>
        <div {...stylex.props(s.empty)}>
          <h2 {...stylex.props(s.emptyTitle)}>{t("emptyTitle")}</h2>
          <p {...stylex.props(s.emptyBody)}>{t("emptyBody")}</p>
        </div>
      </GlowBox>
    );
  } else {
    body = (
      <>
        <ul {...stylex.props(s.list)}>
          {items.map((asset) => (
            <VideoRow key={asset.assetId} asset={asset} />
          ))}
        </ul>
        {list.isFetchNextPageError && <FormMessage tone="error">{t("loadMoreFailed")}</FormMessage>}
        {list.hasNextPage && (
          <div {...stylex.props(s.more)}>
            <Button onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
              {list.isFetchingNextPage ? t("loadingMore") : t("loadMore")}
            </Button>
          </div>
        )}
      </>
    );
  }

  return (
    <PageStack>
      <PageHeading title={t("title")} description={t("description")} />
      <FirstVisitWelcome userId={user.id} />
      <CredentialDroppedNotice />
      {entitlements.data?.features.cloudUploads === false && (
        <VerificationNotice user={user} onSessionChanged={onSessionChanged} />
      )}
      <UploadsOffNotice />
      {body}
    </PageStack>
  );
}

const s = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: "8px" },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  more: { display: "flex", justifyContent: "center" },
  empty: { paddingBlock: "40px", paddingInline: "24px", textAlign: "center" },
  emptyTitle: {
    margin: 0,
    fontSize: "22px",
    fontWeight: 700,
    letterSpacing: "-0.03em",
    color: kl.tx,
  },
  emptyBody: {
    maxWidth: "440px",
    margin: 0,
    marginTop: "8px",
    marginInline: "auto",
    fontSize: "14.5px",
    lineHeight: 1.55,
    color: kl.dim,
    textWrap: "pretty",
  },
  srOnly: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clip: "rect(0 0 0 0)",
    whiteSpace: "nowrap",
  },
});
