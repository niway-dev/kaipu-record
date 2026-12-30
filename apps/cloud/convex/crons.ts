import { cronJobs } from "convex/server";

import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval("prune expired rows", { hours: 1 }, internal.maintenance.pruneExpired, {});

export default crons;
