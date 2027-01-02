// Finds T3 Code's plugin API and loads the build options that it serves.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInstance, type PackageType, type RemoteKeys } from "@module-federation/runtime";
import { localApi } from "./local-api.ts";

const nightly = "https://scriptedalchemy.github.io/t3code/t3_api/nightly.json";

/** Throws unless the address serves t3_api. An old T3 Code answers any address with its web page. */
async function check(api: string) {
  const response = await fetch(`${api}/node/mf-manifest.json`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  await response.json();
}

/** The API of the T3 Code that runs on this machine, or the latest nightly when none serves it. */
async function defaultApi() {
  const file = join(process.env.T3CODE_HOME || join(homedir(), ".t3"), "userdata/server-runtime.json");
  try {
    const { origin }: { origin: string } = JSON.parse(await readFile(file, "utf8"));
    const api = `${origin}/federation/t3_api`;
    await check(api);
    return api;
  } catch {
    console.warn("No T3 Code here serves the plugin API, so this uses the latest nightly.");
    return nightly;
  }
}

const setting = process.env.T3_API_URL || (await defaultApi());
/** The address that holds node/ and web/. */
export const apiUrl = await localApi(setting.replace(/\/$/, ""));
await check(apiUrl).catch((cause) => {
  throw new Error(`${setting} does not serve the T3 API. Update T3 Code there, or change T3_API_URL.`, { cause });
});
const nodeManifest = `${apiUrl}/node/mf-manifest.json`;

let host: ReturnType<typeof createInstance> | undefined;

type Api = {
  [Key in RemoteKeys as Key extends `t3_api_node/${infer Name}` ? Name : never]: PackageType<Key>;
};

/** Loads a module of t3_api into this process. */
export async function loadApi<Name extends keyof Api>(name: Name): Promise<Api[Name]> {
  host ??= createInstance({ name: "plugin_build", remotes: [{ name: "t3_api", entry: nodeManifest }] });
  const module = await host.loadRemote<Api[Name]>(`t3_api/${name}`);
  if (!module) throw new Error(`${nodeManifest} has no ${name} module.`);
  return module;
}
