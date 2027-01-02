import type { FeaturePeerFailure } from "t3_api/feature-server";

const peerReasons: { readonly [failure in FeaturePeerFailure]?: string } = {
  expired: "its link expired: link it again",
  "not-enabled": "the Machines plugin is not enabled there: enable it there",
  "other-version": "another version of the Machines plugin runs there: update it there",
  unreachable: "unreachable: check that it is on and T3 Code runs there",
  refused: "it refused the read: link it again",
  "timed-out": "no answer in time: it may be overloaded, so try again later",
};

/** Why a machine has no figures, and what to do about it. */
export const reasons = {
  peer: (failure: FeaturePeerFailure | undefined) =>
    (failure && peerReasons[failure]) ?? "no answer, and T3 does not know why",
  malformed: "its answer could not be read",
  noLinks: "T3 did not give the list of linked machines",
  noLoad: "T3 could not read the load of this machine",
};
