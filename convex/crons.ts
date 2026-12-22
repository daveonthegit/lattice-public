import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval(
  "sweep quiet and expired intents",
  { minutes: 15 },
  internal.expiry.sweepIntents,
  {},
);

crons.interval(
  "match late intents to seen GitHub branches",
  { minutes: 5 },
  internal.github.rematchUnannounced,
  {},
);

crons.interval(
  "chase late requests, lapsed offers and expired access",
  { minutes: 5 },
  internal.ops.sweep,
  {},
);

crons.interval(
  "refresh repository access and knowledge",
  { hours: 1 },
  internal.vaultSync.upkeep,
  {},
);

export default crons;
