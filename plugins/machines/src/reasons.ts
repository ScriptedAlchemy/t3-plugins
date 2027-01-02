/** Why a machine has no figures, and what the agent can do about it. */
export const reasons = {
  noThread: "T3 needs a thread on this machine: pass one in threads",
  // T3 gives a plugin the same refusal for all of these.
  unavailable:
    "no answer: unreachable, without this version of the Machines plugin, or the remembered thread is gone. If t3_environment_links says it is reachable, pass another thread in threads",
  slow: "no answer within 5 seconds",
  malformed: "its answer could not be read",
  noLinks: "T3 did not give the list of linked machines",
} as const;
