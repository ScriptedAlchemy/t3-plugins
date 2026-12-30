// Runs in place of `gh` for agents that T3 Code starts on this machine.
import { spawn } from "node:child_process";
import { constants, accessSync, realpathSync, statSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { constants as os } from "node:os";

import { reviewArguments } from "./reads.ts";

const windows = process.platform === "win32";

const realFolder = (folder: string) => {
  try {
    return realpathSync.native(folder);
  } catch {
    return resolve(folder);
  }
};

/**
 * PATH without the folder that holds this launcher. The gh it starts gets this PATH too: a version
 * manager's shim, such as mise's, looks for gh on PATH itself and would start this launcher again,
 * without end.
 */
function withoutLauncher(env: NodeJS.ProcessEnv): { env: NodeJS.ProcessEnv; folders: string[] } {
  const key = windows ? Object.keys(env).find((name) => name.toUpperCase() === "PATH") : "PATH";
  const path = key === undefined ? undefined : env[key];
  if (key === undefined || path === undefined) return { env, folders: [] };
  const own = realFolder(import.meta.dirname);
  const folders = path
    .split(delimiter)
    .filter((folder) => folder === "" || realFolder(folder) !== own);
  return { env: { ...env, [key]: folders.join(delimiter) }, folders };
}

/** The agent's own gh: the first one in these folders. */
function findGh(folders: ReadonlyArray<string>): string | undefined {
  const names = windows ? ["gh.exe", "gh.com", "gh.cmd", "gh.bat"] : ["gh"];
  for (const folder of folders) {
    if (folder === "") continue;
    for (const name of names) {
      const file = join(folder, name);
      try {
        if (!statSync(file).isFile()) continue;
        if (!windows) accessSync(file, constants.X_OK);
        return file;
      } catch {
        // Not here. Keep looking.
      }
    }
  }
  return undefined;
}

// Escapes for both cmd.exe and the program's own parsing of its command line.
const escapeBatch = (arg: string) =>
  `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`.replace(
    /([()\][%!^"`<>&|;, *?])/g,
    "^$1",
  );

const args = process.argv.slice(2);
const { ELECTRON_RUN_AS_NODE: _hostOnly, ...agentEnv } = process.env;
const { env, folders } = withoutLauncher(agentEnv);
const refusal = reviewArguments(args, env);
const gh = refusal === undefined ? findGh(folders) : undefined;
if (refusal !== undefined) {
  process.stderr.write(`${refusal}\n`);
  process.exitCode = 1;
} else if (gh === undefined) {
  process.stderr.write("gh: command not found\n");
  process.exitCode = 127;
} else {
  const batch = /\.(?:cmd|bat)$/iu.test(gh);
  const options = { env, stdio: "inherit", windowsHide: true } as const;
  const child = batch
    ? spawn([gh, ...args].map(escapeBatch).join(" "), { ...options, shell: true })
    : spawn(gh, args, options);
  const forward = (signal: NodeJS.Signals) => child.kill(signal);
  process.on("SIGINT", forward).on("SIGTERM", forward);
  child.once("error", (error) => {
    process.stderr.write(`gh: ${error.message}\n`);
    process.exitCode = 126;
  });
  child.once("exit", (code, signal) => {
    process.off("SIGINT", forward).off("SIGTERM", forward);
    process.exitCode = signal === null ? (code ?? 1) : 128 + os.signals[signal];
  });
}
