import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { promisify } from "node:util";

const git = promisify(execFile);
const pinned =
  /^https:\/\/raw\.githubusercontent\.com\/ScriptedAlchemy\/t3code\/([a-f0-9]{40})\/(t3_api\/[\w.+-]+)$/;

/** Downloads the Node files of a pinned T3 API in one transfer. Git checks them against the commit. */
async function download(commit: string, path: string) {
  const directory = await mkdtemp(join(tmpdir(), "t3-api-"));
  const run = (...args: string[]) => git("git", ["-C", directory, ...args]);
  try {
    await run("init", "--quiet");
    await run("remote", "add", "origin", "https://github.com/ScriptedAlchemy/t3code.git");
    await run("fetch", "--quiet", "--depth=1", "--filter=blob:none", "origin", commit);
    await run("sparse-checkout", "set", "--no-cone", `/${path}/node/`);
    await run("checkout", "--quiet", commit);
    const root = join(directory, path);
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
    return new Map(
      await Promise.all(
        files.map(
          async (file) => [file.slice(root.length).split(sep).join("/"), await readFile(file)] as const,
        ),
      ),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * Serves an API that is pinned to a commit on GitHub's file host from this process. Every test file and
 * plugin build loads many files of it, and GitHub answers so many requests with 429 or 503. Other addresses are used as they are.
 */
export async function localApi(url: string) {
  const [, commit, path] = pinned.exec(url) ?? [];
  if (!commit || !path) return url;
  const files = await download(commit, path);
  const server = createServer((request, response) => {
    const file = files.get(new URL(request.url ?? "/", "http://localhost").pathname);
    response.writeHead(file ? 200 : 404).end(file);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.unref();
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
