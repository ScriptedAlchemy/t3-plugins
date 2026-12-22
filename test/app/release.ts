import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, realpath, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

async function download(version: string, home: string) {
  const name = `t3-${version}-${process.platform}-${process.arch}`;
  const archive = name + ".tar.gz";
  const cache = join(homedir(), ".cache", "t3-plugins", name);
  await mkdir(cache, { recursive: true });
  for (const file of ["SHA256SUMS", archive]) {
    const path = join(cache, file);
    if (await realpath(path).catch(() => false)) continue;
    const url = `https://github.com/ScriptedAlchemy/t3code/releases/download/v${version}/${file}`;
    const response = await fetch(url);
    if (!response.ok || !response.body)
      throw Error(
        `Cannot download ${url} (HTTP ${response.status}). Set T3_BIN to t3 v${version}.`,
      );
    const temp = path + "." + process.pid;
    try {
      await pipeline(response.body, createWriteStream(temp));
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true });
    }
  }
  const sums = await readFile(join(cache, "SHA256SUMS"), "utf8");
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(join(cache, archive))) digest.update(chunk);
  if (!sums.split(/\r?\n/).includes(digest.digest("hex") + "  " + archive)) {
    await rm(join(cache, archive));
    throw Error("SHA256SUMS mismatch for " + archive);
  }
  await run("tar", ["-xzf", join(cache, archive), "-C", home]);
  return join(home, name, "t3");
}

export async function resolveT3(ref: string, env: NodeJS.ProcessEnv, home: string) {
  const version = ref.replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+[-.a-zA-Z0-9]*$/.test(version))
    throw Error("Expected a T3 release version in out/registry.json, got " + ref);
  const bin = process.env.T3_BIN
    ? await realpath(process.env.T3_BIN)
    : await download(version, home);
  const { stdout } = await run(bin, ["--version"], { cwd: home, env });
  if (stdout.trim() !== "t3 v" + version)
    throw Error(
      `Expected t3 v${version} from out/registry.json, got ${stdout.trim()} at ${bin}. Set T3_BIN to the matching executable.`,
    );
  return bin;
}
