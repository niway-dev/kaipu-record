import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { Image, Video } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";

import { kl } from "../auth/auth.stylex";
import { Tag } from "@/components/ui/tag";

import { useAssetFacts, type AssetFacts } from "./asset-meta";

export interface VideoRowAsset extends AssetFacts {
  assetId: string;
  kind: "recording" | "screenshot";
  title: string;
}

/** One file in the list; the whole row opens it. */
export function VideoRow({ asset }: { asset: VideoRowAsset }) {
  const t = useTranslations("recordings");
  const facts = useAssetFacts()(asset);
  const Icon = asset.kind === "screenshot" ? Image : Video;
  return (
    <li>
      <Link to="/videos/$assetId" params={{ assetId: asset.assetId }} {...stylex.props(s.row)}>
        {/* The API gives no thumbnail address, so the kind's icon stands in for it. */}
        <span aria-hidden {...stylex.props(s.icon)}>
          <Icon size={20} strokeWidth={1.7} />
        </span>
        <span {...stylex.props(s.text)}>
          <span {...stylex.props(s.title)}>{asset.title}</span>
          <span {...stylex.props(s.meta)}>
            {[facts.date, facts.size, facts.duration].filter(Boolean).join(" · ")}
          </span>
        </span>
        <Tag tone={asset.kind === "recording" ? "pink" : "neutral"}>{t(asset.kind)}</Tag>
      </Link>
    </li>
  );
}

const s = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    gap: "13px",
    paddingBlock: "12px",
    paddingInline: "14px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: { default: kl.bd, ":hover": kl.bd2, ":focus-visible": kl.pink },
    borderRadius: "12px",
    backgroundColor: kl.card,
    color: kl.tx,
    textDecoration: "none",
    outline: "none",
    boxShadow: { default: null, ":focus-visible": "0 0 0 3px rgba(246, 5, 92, 0.18)" },
  },
  icon: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: "44px",
    height: "44px",
    borderRadius: "10px",
    backgroundColor: kl.card2,
    color: kl.dim,
  },
  text: { display: "flex", flexDirection: "column", gap: "3px", flex: "1", minWidth: 0 },
  title: {
    overflow: "hidden",
    fontSize: "14.5px",
    fontWeight: 600,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  meta: { fontFamily: kl.fontMono, fontSize: "11.5px", color: kl.faint },
});
