// Finds T3 Code's plugin API and loads the build options that it serves.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { createInstance } from "@module-federation/runtime";
import { localApi } from "./local-api.ts";

async function runningApp() {
  const file = join(process.env.T3CODE_HOME || join(homedir(), ".t3"), "userdata/server-runtime.json");
  try {
    const { origin }: { origin: string } = JSON.parse(await readFile(file, "utf8"));
    return `${origin}/federation/t3_api`;
  } catch {
    throw new Error(`T3 Code is not running (no ${file}). Start it, or set T3_API_URL.`);
  }
}

async function get(url: string, retries = 4): Promise<{ url?: string }> {
  const response = await fetch(url).catch((cause) => {
    throw new Error(`Cannot reach the T3 API at ${url}. Start T3 Code, or set T3_API_URL.`, { cause });
  });
  // GitHub's file host often answers 503 or 429 for a few seconds.
  if ((response.status >= 500 || response.status === 429) && retries > 0) {
    await setTimeout(2 ** (5 - retries) * 1000);
    return get(url, retries - 1);
  }
  if (!response.ok)
    throw new Error(`${url} returned ${response.status}. Update T3 Code, or set T3_API_URL.`);
  return response.json();
}

const setting = process.env.T3_API_URL || (await runningApp());
// A .json address, such as nightly.json, names a release.
const base = setting.endsWith(".json") ? (await get(setting)).url : setting;
if (!base) throw new Error(`${setting} does not name a T3 API release.`);

/** The address that holds web/ and node/. */
export const apiUrl = base.replace(/\/$/, "");
const nodeManifest = `${apiUrl}/node/mf-manifest.json`;
await get(nodeManifest);

let local: Promise<string> | undefined;
/** The address to load node/ from. An API pinned on GitHub is served from this process, without web/. */
export const nodeApiUrl = () => (local ??= localApi(apiUrl));

let host: ReturnType<typeof createInstance> | undefined;

interface Api {
  readonly build: typeof import("t3_api/build");
  readonly "feature-resources": typeof import("t3_api/feature-resources");
  readonly "feature-skill-pack": typeof import("t3_api/feature-skill-pack");
}
/** Loads a module of t3_api into this process. */
export async function loadApi<Name extends keyof Api>(name: Name): Promise<Api[Name]> {
  const entry = `${await nodeApiUrl()}/node/mf-manifest.json`;
  host ??= createInstance({ name: "plugin_build", remotes: [{ name: "t3_api", entry }] });
  const module = await host.loadRemote<Api[Name]>(`t3_api/${name}`);
  if (!module) throw new Error(`${nodeManifest} has no ${name} module.`);
  return module;
}
