import type { IdentityUserRef } from "niway-admin-kit";
import type { betterAuthHost } from "niway-admin-kit/adapters/better-auth";

/** The API Worker's `UserDirectory` entrypoint (apps/server-hono/src/user-directory.ts). */
export type KaipuUsers = {
  findByEmail(email: string): Promise<IdentityUserRef | null>;
  findByIds(ids: string[]): Promise<IdentityUserRef[]>;
};

export type KaipuUsersEnv = { KAIPU_USERS?: KaipuUsers };

type Host = typeof betterAuthHost;

/** Workers RPC results carry a disposer, so hand the kit plain objects. */
const plain = ({ id, email, name }: IdentityUserRef): IdentityUserRef => ({ id, email, name });

/**
 * The operator signs in from ops' own database; the people a flag is for are Kaipu accounts, so
 * only the lookups change. Without the binding nobody is found.
 */
export function kaipuPeople({ KAIPU_USERS: users }: KaipuUsersEnv, host: Host): Host {
  const findByIds = async (ids: readonly string[]) =>
    users ? (await users.findByIds([...ids])).map(plain) : [];
  return {
    ...host,
    async findUserByEmail(_ctx, email) {
      const user = await users?.findByEmail(email);
      return user ? plain(user) : null;
    },
    findUserById: async (_ctx, id) => (await findByIds([id]))[0] ?? null,
    // The list must still open, and "Remove" still work, when the API cannot name the people in it.
    findUsersByIds: (_ctx, ids) =>
      findByIds(ids).catch((error: unknown) => {
        console.error("ops: user lookup failed", error instanceof Error ? error.name : "error");
        return [];
      }),
  };
}
