/**
 * Who may use the ops panel. Two independent proofs, both checked on every admin request: the
 * caller's Better Auth user id is in `CONSOLE_ADMIN_USER_IDS` (`isOperator`) and the request
 * carries a valid Cloudflare Access token for the owner's email (`hasOperatorAccess`). A missing,
 * empty or malformed setting turns its proof off, which denies; nothing here throws.
 */
import { parseAdminUserIds } from "@kaipu/domain/schemas";
import { policies, type Policy } from "niway-admin-kit";
import { cloudflareAccessIdentity } from "niway-admin-kit/adapters/cloudflare-access";

export interface OperatorEnv {
  CONSOLE_ADMIN_USER_IDS?: string | undefined;
  ACCESS_TEAM_DOMAIN?: string | undefined;
  ACCESS_AUD?: string | undefined;
  OPERATOR_ACCESS_EMAIL?: string | undefined;
}

export interface OperatorConfig {
  /** Better Auth user ids allowed to operate the panel. An empty set means nobody. */
  userIds: ReadonlySet<string>;
  /** The Access application that guards the panel, or `null`: no token is accepted. */
  access: { teamDomain: string; aud: string; email: string } | null;
}

const matching = (raw: string | undefined, shape: RegExp): string | null => {
  const value = raw?.trim() ?? "";
  return shape.test(value) ? value : null;
};

export const parseOperatorConfig = (env: OperatorEnv): OperatorConfig => {
  const teamDomain = matching(
    env.ACCESS_TEAM_DOMAIN,
    /^(https:\/\/)?[a-z0-9-]+\.cloudflareaccess\.com\/?$/i,
  );
  // An Access "Application Audience (AUD) tag" is 64 hex characters.
  const aud = matching(env.ACCESS_AUD, /^[0-9a-f]{64}$/i);
  const email = matching(env.OPERATOR_ACCESS_EMAIL, /^[^\s@,]+@[^\s@,]+$/);
  return {
    userIds: new Set(parseAdminUserIds(env.CONSOLE_ADMIN_USER_IDS)),
    // Lower case throughout: the kit compares the issuer and the audience exactly, and Access
    // issues both in lower case.
    access:
      teamDomain && aud && email
        ? {
            teamDomain: teamDomain.toLowerCase(),
            aud: aud.toLowerCase(),
            email: email.toLowerCase(),
          }
        : null,
  };
};

/** The only comparison with the allowlist; no user-writable profile field takes part. */
export const isOperator = (userId: string, config: OperatorConfig): boolean =>
  userId !== "" && config.userIds.has(userId);

type AccessIdentity = ReturnType<typeof cloudflareAccessIdentity<Request>>;

// Module scope, so the signing keys an identity fetched are reused by later requests of the same isolate.
const identities = new Map<string, AccessIdentity>();

const identityFor = (teamDomain: string, aud: string): AccessIdentity => {
  const key = `${teamDomain} ${aud}`;
  let identity = identities.get(key);
  if (!identity) {
    identities.set(
      key,
      (identity = cloudflareAccessIdentity<Request>({ teamDomain, aud, logger: console })),
    );
  }
  return identity;
};

/**
 * Whether the request carries a valid Access token for the owner's email. The token is verified
 * here, against the team's keys; `Cf-Access-Authenticated-User-Email` is never read, because a
 * caller that reaches the origin can set it.
 */
export const hasOperatorAccess = async (
  request: Request | null | undefined,
  config: OperatorConfig,
): Promise<boolean> => {
  if (!config.access || !request) return false;
  const user = await identityFor(config.access.teamDomain, config.access.aud).getUser(request);
  return user?.email?.toLowerCase() === config.access.email;
};

/**
 * The two proofs as an `all` policy chain for the `features` add-on: both must grant the same
 * request. Either setting being absent or malformed makes its policy deny.
 */
export const operatorAccessPolicies = (config: OperatorConfig): Policy[] => [
  policies.custom("operator", ({ user }) => isOperator(user.id, config)),
  policies.custom("cloudflare-access", ({ request }) => hasOperatorAccess(request, config)),
];
