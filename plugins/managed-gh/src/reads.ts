import { classifyGhCommand, type GhCommand, type PullRequestTarget } from "./ghCommand.ts";
import { ghCommandsIn } from "./shellCommands.ts";

type Read = Extract<GhCommand, { kind: "read" }>;

/** The T3 Code tool that answers each read, and what to call it with. */
export function toolCall({ intent, target }: Pick<Read, "intent" | "target">): {
  readonly tool: "pull_request_read" | "ci_logs";
  readonly args: Record<string, unknown>;
} {
  const selector: PullRequestTarget = target.url
    ? { url: target.url }
    : target.number === undefined
      ? {}
      : target;
  switch (intent) {
    case "status":
      return { tool: "pull_request_read", args: { ...selector, include: ["checks"] } };
    case "feedback":
      return {
        tool: "pull_request_read",
        args: { ...selector, include: ["threads", "comments"], includeResolved: true },
      };
    case "failures":
      return { tool: "ci_logs", args: { ...selector } };
  }
}

export const POLL_REFUSED =
  "Do not poll GitHub from a shell. A parent calls watch_pull_request and ends its turn; a subagent reads pull_request_read once and reports.";

function refuseRead(command: Read, bypassCommand: string): string {
  const { tool, args } = toolCall(command);
  const call = `Call ${tool} with ${JSON.stringify(args)} (load it with ToolSearch if it is deferred).`;
  const bypass = `rerun as \`${bypassCommand.trim()}\`.`;
  if (command.intent !== "failures")
    return `T3 already reads this. ${call} If it can't answer what you need, ${bypass}`;
  const { repository } = command.target;
  const scope = repository === undefined ? "" : ` Your command reads ${repository}.`;
  return `T3 reads why a PR's checks failed. ${call} It answers the failing checks of this thread's PR or the PR you name.${scope} If this run or job belongs to another PR, ${bypass}`;
}

/** Why a shell command should not run, or undefined. For agents that ask before they run it. */
export function reviewCommand(input: string): string | undefined {
  const commands = ghCommandsIn(input);
  if (commands.some(({ command }) => command.kind === "poll")) return POLL_REFUSED;
  for (const { command, bypass, bypassCommand } of commands) {
    if (command.kind === "read" && !bypass) return refuseRead(command, bypassCommand);
  }
  return undefined;
}

/** The same for arguments a shell already parsed. An argument is never read as shell code. */
export function reviewArguments(
  args: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv,
): string | undefined {
  if (environment.GH_HOST || environment.GH_REPO) return undefined;
  const command = classifyGhCommand(["gh", ...args]);
  if (command?.kind === "poll") return POLL_REFUSED;
  if (command?.kind !== "read" || environment.T3_GH_DIRECT === "1") return undefined;
  const quote = (arg: string) =>
    /^[\w./:=,@+-]+$/u.test(arg) ? arg : `'${arg.replaceAll("'", `'"'"'`)}'`;
  return refuseRead(command, `T3_GH_DIRECT=1 gh ${args.map(quote).join(" ")}`);
}
