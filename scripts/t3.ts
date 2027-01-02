import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, realpath, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

const fetched = new Map<string, Promise<void>>();

async function download(version: string, home: string) {
  const name = `t3-${version}-${process.platform}-${process.arch}`;
  const archive = name + ".tar.gz";
  const cache = join(homedir(), ".cache", "t3-plugins", name);
  await mkdir(cache, { recursive: true });
  // Two servers that start at once fetch a release once, not over each other's temporary file.
  let fetching = fetched.get(cache);
  if (!fetching) {
    fetching = (async () => {
    for (const file of ["SHA256SUMS", archive]) {
      const path = join(cache, file);
      if (await realpath(path).catch(() => false)) continue;
      const url = `https://github.com/ScriptedAlchemy/t3code/releases/download/v${version}/${file}`;
      const response = await fetch(url);
      if (!response.ok || !response.body)
        throw Error(
          `Cannot download ${url} (HTTP ${response.status}). Set T3_BIN to t3 v${version}.`,
        );
      const temp = `${path}.${process.pid}.${randomUUID()}`;
      try {
        await pipeline(response.body, createWriteStream(temp));
        await rename(temp, path);
      } finally {
        await rm(temp, { force: true });
      }
    }
    })();
    fetched.set(cache, fetching);
    fetching.catch(() => fetched.delete(cache));
  }
  await fetching;
  const sums = await readFile(join(cache, "SHA256SUMS"), "utf8");
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(join(cache, archive))) digest.update(chunk);
  if (!sums.split(/\r?\n/).includes(digest.digest("hex") + "  " + archive)) {
    await rm(join(cache, archive));
    throw Error("SHA256SUMS mismatch for " + archive);
  }
  // Linux uses a versionless directory for WSL updates. Other archives include the version.
  const directory = join(home, name);
  await mkdir(directory);
  await run("tar", ["-xzf", join(cache, archive), "-C", directory, "--strip-components=1"]);
  return join(directory, "t3");
}

/** The t3 executable at T3_BIN, or the release of this version. `home` keeps it away from your own T3 Code. */
export async function resolveT3(version: string, env: NodeJS.ProcessEnv, home: string) {
  if (!/^\d+\.\d+\.\d+[-.a-zA-Z0-9]*$/.test(version))
    throw Error("Expected a T3 Code version, got " + version);
  const bin = process.env.T3_BIN
    ? await realpath(process.env.T3_BIN)
    : await download(version, home);
  const { stdout } = await run(bin, ["--version"], { cwd: home, env });
  if (stdout.trim() !== "t3 v" + version)
    throw Error(
      `The T3 API is from t3 v${version}, but ${bin} is ${stdout.trim()}. Set T3_BIN to the matching executable.`,
    );
  return bin;
}
