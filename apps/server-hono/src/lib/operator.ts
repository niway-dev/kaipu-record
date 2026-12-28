import { parseAdminUserIds } from "@kaipu/domain/schemas";
import { policies, type AccessConfig } from "niway-admin-kit";
import { cloudflareAccessIdentity } from "niway-admin-kit/adapters/cloudflare-access";

export interface OperatorEnv {
  CONSOLE_ADMIN_USER_IDS?: string | undefined;
  ACCESS_TEAM_DOMAIN?: string | undefined;
  ACCESS_AUD?: string | undefined;
  OPERATOR_ACCESS_EMAIL?: string | undefined;
}

export interface OperatorConfig {
  userIds: ReadonlySet<string>;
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
  const aud = matching(env.ACCESS_AUD, /^[0-9a-f]{64}$/i);
  const email = matching(env.OPERATOR_ACCESS_EMAIL, /^[^\s@,]+@[^\s@,]+$/);
  return {
    userIds: new Set(parseAdminUserIds(env.CONSOLE_ADMIN_USER_IDS)),
    // Lower case: the kit compares issuer and audience exactly; see features/ops-panel.md.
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

// Module scope: one identity per (team, aud), reusing fetched signing keys across requests.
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

/** Never reads `Cf-Access-Authenticated-User-Email`: a caller can set it. */
export const hasOperatorAccess = async (
  request: Request | null | undefined,
  config: OperatorConfig,
): Promise<boolean> => {
  if (!config.access || !request) return false;
  const user = await identityFor(config.access.teamDomain, config.access.aud).getUser(request);
  return user?.email?.toLowerCase() === config.access.email;
};

/** The single source of the access object; the kit defaults to `any`. */
export const operatorAccess = (config: OperatorConfig): AccessConfig => ({
  mode: "all",
  policies: [
    policies.custom("operator", ({ user }) => isOperator(user.id, config)),
    policies.custom("cloudflare-access", ({ request }) => hasOperatorAccess(request, config)),
  ],
});
