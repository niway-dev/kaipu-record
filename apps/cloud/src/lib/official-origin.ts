/** The website in front of Kaipu Cloud. */
export const OFFICIAL_ORIGIN = "https://kaipu.app";

/**
 * Whether this page is Kaipu Cloud's, served through its website. The same build runs on every
 * self-hosted server, which the website's legal pages neither cover nor live on.
 */
export function isOfficialOrigin(origin: string = window.location.origin): boolean {
  return origin === OFFICIAL_ORIGIN;
}
