/**
 * The website's Worker passes requests on to Kaipu Cloud, which would otherwise see the Worker's
 * address for every visitor. The Worker sends the visitor's address in one header and, to prove it
 * is the Worker, the shared `WEB_PROXY_SECRET` in the other.
 */
export const CLIENT_ADDRESS_HEADER = "x-kaipu-client-address";
export const PROXY_SECRET_HEADER = "x-kaipu-proxy-secret";
