import { useState } from "react";
import { useComposerController, useComposerThread, type ComposerSurfaceProps } from "t3_api/ui";

import { handoff } from "./coordinator.ts";
import { Icon } from "./parts.tsx";

export function Coordinator({ parts: { ActionButton } }: ComposerSurfaceProps) {
  const { snapshot, actions } = useComposerController();
  const { canStartTurn } = useComposerThread();
  const [starting, setStarting] = useState(false);
  const [failedThread, setFailedThread] = useState<string>();
  const { projectId, threadId, isRunning } = snapshot;
  if (!projectId || !threadId) return null;

  const failed = failedThread === threadId;
  const label = starting ? "Starting Foreman…" : failed ? "Retry Foreman" : "Run Foreman";
  const hint = starting
    ? "Sending the coordinator message"
    : isRunning
      ? "Available when this thread is idle"
      : !canStartTurn
        ? "This thread cannot start a turn right now"
        : failed
          ? "Foreman did not start. Try again"
          : "Start a turn in this thread to coordinate the project's next eligible work";

  const start = async () => {
    setStarting(true);
    setFailedThread(undefined);
    try {
      if (!(await actions.startTurn({ text: handoff() }))) setFailedThread(threadId);
    } catch {
      setFailedThread(threadId);
    } finally {
      setStarting(false);
    }
  };

  return (
    <span title={hint} style={{ position: "relative", display: "inline-flex", flex: "none" }}>
      <ActionButton
        aria-label={`${label}: ${hint}`}
        data-testid="foreman-coordinate"
        disabled={starting || isRunning || !canStartTurn}
        onClick={() => void start()}
      >
        <Icon name="mark" />
        {label}
      </ActionButton>
      {failed && (
        <span
          role="alert"
          style={{
            position: "absolute",
            width: 1,
            height: 1,
            overflow: "hidden",
            clipPath: "inset(50%)",
          }}
        >
          Foreman did not start.
        </span>
      )}
    </span>
  );
}
