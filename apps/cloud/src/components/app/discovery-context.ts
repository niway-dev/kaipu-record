import { createContext, useContext } from "react";
import type { ServerDiscovery } from "@kaipu/domain/schemas";

export const DiscoveryContext = createContext<ServerDiscovery | null>(null);

/** What this server offers. The app renders no page before it has the answer. */
export function useDiscovery(): ServerDiscovery {
  const discovery = useContext(DiscoveryContext);
  if (!discovery) throw new Error("useDiscovery needs a DiscoveryContext");
  return discovery;
}
