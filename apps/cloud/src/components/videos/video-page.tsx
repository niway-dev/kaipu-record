import { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Download, FileQuestion, Trash2 } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";

import { useDiscovery } from "@/components/app/discovery-context";
import { kl } from "../auth/auth.stylex";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { textLinkProps } from "@/components/ui/link-props";
import { Notice } from "@/components/ui/notice";
import { PageHeading } from "@/components/ui/page-heading";
import { PageStack } from "@/components/ui/page-stack";
import { Skeleton } from "@/components/ui/skeleton";
import { accountKeys } from "@/hooks/use-account";
import {
  signAsset,
  useAsset,
  useAssetSource,
  useDeleteCloudCopy,
  videoKeys,
} from "@/hooks/use-videos";
import { statusOf } from "@/lib/api-error";
import { saveFile } from "@/lib/save-file";

import { useAssetFacts } from "./asset-meta";
import { DeleteDialog } from "./delete-dialog";
import { LoadErrorNotice } from "./load-error-notice";
import { MediaPlayer } from "./media-player";
import { SessionExpiredNotice } from "./session-expired-notice";
import { UploadsOffNotice } from "./uploads-off-notice";

export function VideoPage({ assetId }: { assetId: string }) {
  const t = useTranslations("videos");
  const asset = useAsset(assetId);
  const facts = useAssetFacts();
  // Without a bucket the server cannot sign anything: the facts still show.
  const hasFiles = useDiscovery().capabilities.cloudUploads;
  const source = useAssetSource(assetId, hasFiles && asset.data !== undefined);
  const remove = useDeleteCloudCopy();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [download, setDownload] = useState<"idle" | "preparing" | "failed">("idle");
  const [signedOut, setSignedOut] = useState(false);
  // Any request for a signed address can be the one that finds the session gone.
  const sessionExpired = signedOut || statusOf(source.error) === 401;
  const hasActions = hasFiles && !sessionExpired;

  async function startDownload() {
    setDownload("preparing");
    try {
      // Signed at the click: the player's address may be past its ten minutes.
      const signed = await signAsset(assetId);
      saveFile(signed.attachmentUrl ?? signed.downloadUrl);
      setDownload("idle");
    } catch (error) {
      if (statusOf(error) === 401) setSignedOut(true);
      else setDownload("failed");
    }
  }

  async function forget() {
    // Before the list page mounts: it must not start from a list that still has the file.
    queryClient.removeQueries({ queryKey: videoKeys.list });
    await navigate({ to: "/videos" });
    queryClient.removeQueries({ queryKey: videoKeys.asset(assetId) });
    await queryClient.invalidateQueries({ queryKey: accountKeys.storage() });
  }

  function confirmDelete() {
    remove.mutate(assetId, {
      onSuccess: () => void forget(),
      // 404: already gone, which is what was asked for.
      onError: (error) => {
        if (statusOf(error) === 404) void forget();
      },
    });
  }

  const back = (
    <Link to="/videos" {...textLinkProps()}>
      <ArrowLeft size={14} aria-hidden {...stylex.props(s.backIcon)} />
      {t("back")}
    </Link>
  );

  if (!asset.data) {
    const status = statusOf(asset.error);
    let body: React.ReactNode;
    if (asset.isPending) {
      body = (
        <div aria-busy="true" {...stylex.props(s.stack)}>
          <span role="status" {...stylex.props(s.srOnly)}>
            {t("assetLoading")}
          </span>
          <Skeleton height={34} width="60%" />
          <Skeleton height={320} />
        </div>
      );
    } else if (status === 401) {
      body = <SessionExpiredNotice returnTo={`/videos/${assetId}`} />;
    } else if (status === 404 || status === 400) {
      body = (
        <Notice
          icon={<FileQuestion size={18} />}
          title={t("notFoundTitle")}
          detail={t("notFoundBody")}
        />
      );
    } else {
      body = <LoadErrorNotice title={t("assetFailed")} onRetry={() => void asset.refetch()} />;
    }
    return (
      <PageStack>
        <div>{back}</div>
        {body}
      </PageStack>
    );
  }

  const { kind, title } = asset.data;
  const { date, size, duration } = facts(asset.data);
  const fact = (label: string, value: string | null) =>
    value === null ? null : (
      <div {...stylex.props(s.fact)}>
        <dt {...stylex.props(s.factKey)}>{label}</dt>
        <dd {...stylex.props(s.factValue)}>{value}</dd>
      </div>
    );

  return (
    <PageStack>
      <div>{back}</div>
      <PageHeading title={title} />
      <UploadsOffNotice />
      {!hasFiles ? null : sessionExpired ? (
        <SessionExpiredNotice returnTo={`/videos/${assetId}`} />
      ) : source.data ? (
        <MediaPlayer
          key={assetId}
          assetId={assetId}
          kind={kind}
          title={title}
          initialUrl={source.data.downloadUrl}
          onSessionExpired={() => setSignedOut(true)}
        />
      ) : source.isError ? (
        <LoadErrorNotice title={t("assetFailed")} onRetry={() => void source.refetch()} />
      ) : (
        <Skeleton height={320} />
      )}
      <dl {...stylex.props(s.facts)}>
        {fact(t("date"), date)}
        {fact(t("size"), size)}
        {kind === "recording" ? fact(t("duration"), duration) : null}
      </dl>
      <div {...stylex.props(s.actions)}>
        {hasActions && (
          <Button
            variant="pink"
            size="lg"
            icon={<Download size={16} aria-hidden />}
            onClick={() => void startDownload()}
            disabled={download === "preparing"}
          >
            {download === "preparing" ? t("downloading") : t("download")}
          </Button>
        )}
        {hasActions && (
          <Button
            variant="dangerOutline"
            size="lg"
            icon={<Trash2 size={16} aria-hidden />}
            onClick={() => {
              remove.reset();
              setConfirming(true);
            }}
          >
            {t("delete")}
          </Button>
        )}
      </div>
      {download === "failed" && <FormMessage tone="error">{t("downloadFailed")}</FormMessage>}
      <DeleteDialog
        open={confirming}
        title={title}
        deleting={remove.isPending}
        failed={remove.isError && statusOf(remove.error) !== 404}
        onCancel={() => setConfirming(false)}
        onConfirm={confirmDelete}
      />
    </PageStack>
  );
}

const s = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: "16px" },
  // The base sheet makes every svg a block: this one sits on the line with its text.
  backIcon: { display: "inline", marginRight: "5px", verticalAlign: "-2px" },
  facts: { display: "flex", flexWrap: "wrap", gap: "24px", margin: 0 },
  fact: { minWidth: 0 },
  factKey: {
    fontFamily: kl.fontMono,
    fontSize: "10px",
    letterSpacing: "0.12em",
    textTransform: "uppercase",
    color: kl.faint,
  },
  factValue: {
    margin: 0,
    marginTop: "4px",
    fontFamily: kl.fontMono,
    fontSize: "13.5px",
    color: kl.tx,
  },
  actions: { display: "flex", flexWrap: "wrap", gap: "10px" },
  srOnly: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clip: "rect(0 0 0 0)",
    whiteSpace: "nowrap",
  },
});
