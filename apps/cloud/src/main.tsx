import "@/zod-jitless";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "@/app";
import { readDiscovery } from "@/lib/discovery";
import { createAppRouter } from "@/router";
import "./index.css";
import "./stylex.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App discovery={readDiscovery()} router={createAppRouter()} />
  </StrictMode>,
);
