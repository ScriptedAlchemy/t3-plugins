// oxlint-disable effecttsgo/node-builtin-import -- Federated adapters run without host filesystem or process services.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { runOwnedCommand } from "./ownedCommand.ts";

/**
 * The Cua Driver release this plugin installs. The hashes are the publisher's own, from
 * checksums.txt of the release, so a changed or replaced archive is refused.
 */
export const pinned = {
  version: "0.91.1",
  base: "https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.91.1/",
  archives: {
    arm64: {
      name: "cua-driver-rs-0.91.1-darwin-arm64",
      bytes: 62_502_044,
      sha256: "752b3324df45a0082aa39c105e24c26ced3874e4c15432facceac2b84bbc0430",
    },
    x64: {
      name: "cua-driver-rs-0.91.1-darwin-x86_64",
      bytes: 62_502_073,
      sha256: "fd6f9a4d4dfe0224fea6d1c90efff9830ddd3597f6a87299d2dc04c50e955175",
    },
  },
} as const;

// macOS ties Accessibility and Screen Recording to this identity, so only this signer may be
// installed or run. The location is the one the driver itself supports.
export const app = "/Applications/CuaDriver.app";
const cli = NodePath.join(app, "Contents/MacOS/cua-driver");
const requirement =
  'identifier "com.trycua.driver" and anchor apple generic and certificate leaf[subject.OU] = "YCK386LBJ7"';

/** The daemon answers only these, whatever a caller on its socket asks for. */
export const policy = {
  allow: {
    tools: ["list_apps", "list_windows", "get_window_state", "click", "check_permissions"],
  },
} as const;

const numbers = (version: string) =>
  (/^\d+(?:\.\d+)*/.exec(version)?.[0] ?? "0").split(".").map(Number);
/** True when `version` is older than `than`. A nightly counts as the release it is built on. */
export const isOlder = (version: string, than: string) => {
  const [a, b] = [numbers(version), numbers(than)];
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
};

export type DriverFailure = "not-installed" | "incompatible" | "unavailable";
const fail = (code: DriverFailure, cause?: unknown) =>
  Object.assign(new Error("Cua Driver is " + code + ".", { cause }), { code });

export interface CallOptions {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  /** Where the driver writes the window image. */
  readonly screenshot?: string | undefined;
}

export interface CuaHost {
  readonly platform: string;
  /**
   * Runs one driver tool and resolves with its JSON. A refusal rejects with code 1 and the
   * driver's JSON in `stdout`. Other failures reject with a DriverFailure or ETIMEDOUT code.
   */
  readonly call: (tool: string, input: object, options: CallOptions) => Promise<string>;
  /** Installs the driver and starts its daemon. Safe to call again. */
  readonly prepare: () => Promise<void>;
  /** Stops the daemon this host started. */
  readonly stop: () => Promise<void>;
}

type Call = CuaHost["call"];
// A refusal is the driver's own JSON. Anything else from a failed call is a daemon that has
// stopped answering, or a driver that was removed.
const lost = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ETIMEDOUT" ||
    error.code === "ENOENT" ||
    (error.code === 1 && !String("stdout" in error ? error.stdout : "").startsWith("{")));
/**
 * Restarts a daemon that stopped answering and asks again, once. A click may already have
 * reached the app, so it is never sent twice.
 */
export const recovering =
  (attempt: Call, restart: () => Promise<void>): Call =>
  async (tool, input, options) => {
    try {
      return await attempt(tool, input, options);
    } catch (error) {
      if (tool === "click" || options.signal.aborted || !lost(error)) throw error;
      await restart();
      return attempt(tool, input, options);
    }
  };

export function makeLocalHost(): CuaHost {
  const home = NodeOS.userInfo().homedir;
  const cache = NodePath.join(home, "Library/Caches/cua-driver");
  // A socket of its own, so stopping or restarting never touches a daemon the user runs.
  const socket = NodePath.join(cache, "t3-code.sock");
  const pidFile = NodePath.join(cache, "t3-code.pid");
  const policyFile = NodePath.join(cache, "t3-code-policy.json");
  // Do not resolve executables from a project's working directory or PATH.
  const env = { HOME: home, PATH: "/usr/bin:/bin", CUA_TELEMETRY: "0", DO_NOT_TRACK: "1" };
  const run = (
    executable: string,
    args: ReadonlyArray<string>,
    timeoutMs = 30_000,
    signal?: AbortSignal,
  ) => runOwnedCommand(executable, args, { env, timeoutMs, maxBuffer: 8 * 1024 * 1024, signal });
  const driver = (args: ReadonlyArray<string>, timeoutMs?: number, signal?: AbortSignal) =>
    run(cli, args, timeoutMs, signal);

  const verify = (bundle: string) =>
    run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R=" + requirement, bundle]);
  const installedVersion = async () => {
    if (!(await NodeFSP.stat(app).catch(() => undefined))) return undefined;
    // Never run or replace another publisher's app at this path.
    await verify(app).catch((cause) => Promise.reject(fail("incompatible", cause)));
    const plist = NodePath.join(app, "Contents/Info.plist");
    const version = await run("/usr/bin/plutil", [
      "-extract",
      "CFBundleShortVersionString",
      "raw",
      "-o",
      "-",
      plist,
    ]);
    return version.trim();
  };

  const download = async (url: string, file: string, bytes: number) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
    if (!response.ok || !response.body) throw new Error("Download failed: " + response.status);
    const hash = NodeCrypto.createHash("sha256");
    const handle = await NodeFSP.open(file, "wx", 0o600);
    let received = 0;
    try {
      for await (const chunk of response.body) {
        received += chunk.byteLength;
        if (received > bytes) throw new Error("Download is larger than the release.");
        hash.update(chunk);
        await handle.write(chunk);
      }
    } finally {
      await handle.close();
    }
    if (received !== bytes) throw new Error("Download is shorter than the release.");
    return hash.digest("hex");
  };

  const install = async () => {
    const installed = await installedVersion();
    if (installed !== undefined && !isOlder(installed, pinned.version)) return;
    // Where an administrator installs the driver, T3 Code must not download it.
    // oxlint-disable-next-line t3code/no-global-process-runtime -- This Node remote always runs on the execution host.
    if (process.env.T3_CUA_DRIVER_INSTALL === "off") {
      if (installed === undefined) throw fail("not-installed");
      return;
    }
    const archive = pinned.archives[NodeOS.machine() === "arm64" ? "arm64" : "x64"];
    const work = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-cua-driver-"));
    // Staged beside the destination, so taking its place is a rename that cannot half finish.
    const staged = NodePath.join("/Applications", `.CuaDriver.${process.pid}.app`);
    const previous = NodePath.join("/Applications", `.CuaDriver.${process.pid}.old.app`);
    try {
      const file = NodePath.join(work, "driver.tar.gz");
      const sha256 = await download(pinned.base + archive.name + ".tar.gz", file, archive.bytes);
      if (sha256 !== archive.sha256) throw new Error("Download does not match the release.");
      await run("/usr/bin/tar", ["-xzf", file, "-C", work], 120_000);
      const unpacked = NodePath.join(work, archive.name, "CuaDriver.app");
      await verify(unpacked);
      await run("/usr/bin/ditto", [unpacked, staged], 120_000);
      await verify(staged);
      if (installed !== undefined) {
        await stop();
        await NodeFSP.rename(app, previous);
      }
      await NodeFSP.rename(staged, app);
    } catch (cause) {
      // An update that fails leaves the working driver in place.
      if (installed !== undefined) {
        await NodeFSP.rename(previous, app).catch(() => undefined);
        return;
      }
      throw fail("not-installed", cause);
    } finally {
      for (const path of [work, staged, previous])
        await NodeFSP.rm(path, { recursive: true, force: true }).catch(() => undefined);
    }
    await driver(["telemetry", "disable"]).catch(() => undefined);
  };

  const running = async () =>
    (await driver(["status", "--socket", socket, "--pid-file", pidFile]).catch(() => "")).includes(
      "daemon is running",
    );
  const stop = async () => {
    await driver(["stop", "--socket", socket], 10_000).catch(() => undefined);
  };
  const start = async () => {
    if (await running()) return;
    await NodeFSP.mkdir(cache, { recursive: true });
    await NodeFSP.writeFile(policyFile, JSON.stringify(policy), { mode: 0o600 });
    // Launch Services starts the app, so macOS charges its privacy grants to the driver and
    // not to T3 Code. The gate and prompts stay off: only the user grants access.
    await run("/usr/bin/open", [
      "-n",
      "-g",
      app,
      "--env",
      "CUA_DRIVER_POLICY_FILE=" + policyFile,
      "--env",
      "CUA_TELEMETRY=0",
      "--args",
      "serve",
      "--socket",
      socket,
      "--pid-file",
      pidFile,
      "--no-permissions-gate",
      "--no-automation-prompts",
    ]);
    const deadline = Date.now() + 10_000;
    while (!(await running())) {
      if (Date.now() > deadline) throw fail("unavailable");
      // oxlint-disable-next-line effecttsgo/global-timers -- The caller is a plain Promise adapter.
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };

  let preparing: Promise<void> | undefined;
  const prepare = () =>
    (preparing ??= install()
      .then(start)
      .catch((error) => {
        preparing = undefined;
        throw error instanceof Error && "code" in error ? error : fail("unavailable", error);
      }));
  const attempt = async (tool: string, input: object, options: CallOptions) => {
    await prepare();
    return driver(
      [
        "call",
        tool,
        JSON.stringify(input),
        "--socket",
        socket,
        ...(options.screenshot ? ["--screenshot-out-file", options.screenshot] : []),
      ],
      options.timeoutMs,
      options.signal,
    );
  };
  return {
    // oxlint-disable-next-line t3code/no-global-process-runtime -- This Node remote always runs on the execution host.
    platform: NodeOS.platform(),
    prepare,
    stop,
    call: recovering(attempt, async () => {
      preparing = undefined;
      await stop();
    }),
  };
}
