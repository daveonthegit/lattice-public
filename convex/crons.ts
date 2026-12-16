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

export default crons;
