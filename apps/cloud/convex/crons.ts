import { cronJobs } from "convex/server";

import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval("prune expired rows", { hours: 1 }, internal.maintenance.pruneExpired, {});

crons.interval("delete due accounts", { hours: 1 }, internal.accountDeletion.finalizeDue, {});

// Storage cleanup: each does nothing on a deployment without a bucket.
crons.interval(
  "release expired reservations",
  { minutes: 15 },
  internal.cloud.sweeps.releaseExpiredReservations,
  {},
);
crons.interval(
  "retry pending deletes",
  { minutes: 15 },
  internal.cloud.sweeps.retryPendingDeletes,
  {},
);
crons.interval(
  "purge deleted accounts",
  { hours: 1 },
  internal.cloud.sweeps.purgeAccountObjects,
  {},
);
crons.interval(
  "remove orphan objects",
  { hours: 24 },
  internal.cloud.sweeps.sweepOrphanObjects,
  {},
);

export default crons;
