/**
 * Zod probes for `new Function` when a schema is built, and the page's content security policy
 * refuses it. Schemas are built as modules load, so `main.tsx` imports this before anything else.
 */
import { z } from "zod";

z.config({ jitless: true });
