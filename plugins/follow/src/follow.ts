import type { ActivityEntry, ActivitySnapshot } from "t3_api/ui";

export type FollowSelection =
  | { readonly mode: "following"; readonly actorId: string | null }
  | {
      readonly mode: "paused";
      readonly actorId: string;
      readonly captured: ActivityEntry;
      readonly targetIndex: number;
      readonly latestActivityId: string;
    };

export function followActor(actorId: string | null): FollowSelection {
  return { mode: "following", actorId };
}

export const initialFollowSelection = Object.freeze(followActor(null));

/**
 * A chosen agent that left the snapshot gives way to the default one, without forgetting the choice:
 * it comes back when the agent does. A paused view keeps its agent, and so does a snapshot that is
 * still loading its agents after a reconnect.
 */
function chosenActor(snapshot: ActivitySnapshot, selection: FollowSelection) {
  const { actorId } = selection;
  if (actorId === null) return null;
  return selection.mode === "paused" ||
    snapshot.status === "synchronizing" ||
    snapshot.actors.some((actor) => actor.id === actorId)
    ? actorId
    : null;
}

export function followedActor(snapshot: ActivitySnapshot, selection: FollowSelection) {
  return (
    chosenActor(snapshot, selection) ??
    snapshot.actors.find(
      (actor) =>
        actor.environmentId === snapshot.scope.environmentId &&
        actor.sourceThreadId === snapshot.scope.threadId,
    )?.id ??
    snapshot.actors.find((actor) => actor.parentId === undefined)?.id ??
    snapshot.actors[0]?.id ??
    null
  );
}

export function currentFollowEntry(snapshot: ActivitySnapshot, selection: FollowSelection) {
  if (snapshot.status === "deleted") return null;
  if (selection.mode !== "following") return selection.captured;
  const actorId = followedActor(snapshot, selection);
  return (
    snapshot.entries.findLast(
      (entry) =>
        entry.actorId === actorId &&
        entry.kind !== "subagent" &&
        entry.targets.some((target) => target.kind !== "activity"),
    ) ??
    snapshot.entries.findLast((entry) => entry.actorId === actorId && entry.kind !== "subagent") ??
    snapshot.entries.findLast((entry) => entry.actorId === actorId) ??
    null
  );
}

/**
 * The target an entry opens to: its first concrete one, such as the file it read, rather than the
 * tool call itself, which the host can show but not open.
 */
export function preferredTarget(entry: ActivityEntry | null): number {
  const index = entry?.targets.findIndex((target) => target.kind !== "activity") ?? -1;
  return index === -1 ? 0 : index;
}

export function captureFollowEntry(
  selection: FollowSelection,
  entry: ActivityEntry | null,
  latestActivityId: string | undefined,
  targetIndex = selection.mode === "following" ? preferredTarget(entry) : selection.targetIndex,
): FollowSelection {
  if (entry === null) return selection;
  return {
    actorId: entry.actorId,
    mode: "paused",
    captured: entry,
    targetIndex,
    latestActivityId:
      selection.mode === "following" ? (latestActivityId ?? entry.id) : selection.latestActivityId,
  };
}

/**
 * Whether anything the paused view holds back has changed: a newer entry, or a later version of the
 * held one, such as its status or targets. Pausing keeps showing what the user was reading.
 */
export function heldBackActivity(snapshot: ActivitySnapshot, selection: FollowSelection) {
  if (selection.mode !== "paused" || snapshot.status === "deleted") return false;
  const { captured, latestActivityId } = selection;
  const latest = snapshot.entries.findLast((entry) => entry.actorId === selection.actorId);
  if (latest !== undefined && latest.id !== latestActivityId) return true;
  const live = snapshot.entries.findLast((entry) => entry.id === captured.id);
  return (
    live !== undefined &&
    (live.updatedAt !== captured.updatedAt ||
      live.status !== captured.status ||
      JSON.stringify(live.targets) !== JSON.stringify(captured.targets))
  );
}
