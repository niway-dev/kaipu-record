/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_PUBLIC_DOWNLOAD_URL?: string;
  /** PostHog project key for the cookieless website analytics. Empty or missing turns analytics off. */
  readonly VITE_POSTHOG_KEY?: string;
  /** PostHog ingestion host (e.g. https://us.i.posthog.com); used to derive the app host. */
  readonly VITE_POSTHOG_HOST?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
