import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";

const git = promisify(execFile);
/** A commit on GitHub's file host, or the public site, which serves the gh-pages branch. */
const published =
  /^https:\/\/(?:raw\.githubusercontent\.com\/ScriptedAlchemy\/t3code\/([a-f0-9]{40})|scriptedalchemy\.github\.io\/t3code)\/(t3_api\/[\w.+-]+)$/;

/**
 * Downloads a published T3 API in one transfer: the Node files, and the types of both targets.
 * Git checks them against the commit.
 */
async function download(ref: string, path: string, timeout: number) {
  const directory = await mkdtemp(join(tmpdir(), "t3-api-"));
  // Git for Windows changes line endings by default.
  const run = (...args: string[]) =>
    git("git", ["-C", directory, "-c", "core.autocrlf=false", ...args], { timeout, killSignal: "SIGKILL" });
  const checkout = async (...files: string[]) => {
    await run("sparse-checkout", "set", "--no-cone", ...files);
    await run("checkout", "--quiet", "FETCH_HEAD");
  };
  try {
    await run("init", "--quiet");
    await run("remote", "add", "origin", "https://github.com/ScriptedAlchemy/t3code.git");
    await run("fetch", "--quiet", "--depth=1", "--filter=tree:0", "origin", ref);
    // A .json address, such as nightly.json, names a release.
    if (path.endsWith(".json")) {
      await checkout(`/${path}`);
      const { url }: { url: string } = JSON.parse(await readFile(join(directory, path), "utf8"));
      const release = published.exec(url)?.[2];
      if (!release) throw new Error(`${path} does not name a T3 API release.`);
      path = release;
    }
    await checkout(`/${path}/node/`, `/${path}/web/mf-manifest.json`, `/${path}/web/@mf-types*`);
    const root = join(directory, path);
    const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch((cause) => {
      throw new Error(`${path} is not a published T3 API.`, { cause });
    });
    const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
    return new Map(
      await Promise.all(
        files.map(
          async (file) => [file.slice(root.length).split(sep).join("/"), await readFile(file)] as const,
        ),
      ),
    );
  } finally {
    // On Windows, the helper of a killed Git can still hold the folder. That must not hide Git's error.
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Serves an API that GitHub hosts from this process. Every test file and plugin build loads many files of it,
 * and GitHub answers so many requests with 429 or 503. Other addresses are used as they are.
 * A download in which Git fails is tried 3 times. `timeout` limits each Git command.
 */
export async function localApi(url: string, { retryDelay = 1000, timeout = 120_000 } = {}) {
  const [, ref = "gh-pages", path] = published.exec(url) ?? [];
  if (!path) return url;
  let files: Awaited<ReturnType<typeof download>> | undefined;
  for (let attempt = 1; !files; attempt++) {
    try {
      files = await download(ref, path, timeout);
    } catch (cause) {
      // Only the error of a failed command has `cmd`. Bad data would fail every attempt.
      if (!(cause instanceof Error && "cmd" in cause)) throw cause;
      if (attempt === 3) throw new Error(`Cannot download the T3 API at ${url}.`, { cause });
      await setTimeout(retryDelay * 2 ** (attempt - 1));
    }
  }
  const server = createServer((request, response) => {
    const file = files.get(new URL(request.url ?? "/", "http://localhost").pathname);
    response.writeHead(file ? 200 : 404).end(file);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.unref();
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
