import { spawn, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import * as fs from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve, join, dirname } from "node:path";
import { promisify } from "node:util";
import { chromium, type BrowserContextOptions } from "playwright";
import { resolveT3 } from "../../scripts/t3.ts";

const run = promisify(execFile);

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

async function serveCPA(resources: AsyncDisposableStack) {
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    res.setHeader("Connection", "close");
    if (req.url === "/v1/models") {
      requests.push(req.headers.authorization ?? "");
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "suite-model", display_name: "Suite model" }] }));
      return;
    }
    try {
      const file = resolve("out", "." + req.url);
      if (!file.startsWith(resolve("out") + "/")) throw Error();
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader(
        "Content-Type",
        file.endsWith(".json") ? "application/json" : "application/javascript",
      );
      res.end(await fs.readFile(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  const port = await listen(server);
  resources.use(server);
  return { proxy: "http://127.0.0.1:" + port, requests };
}

/**
 * The layouts every plugin surface must work in. Compact is a folded phone at the narrowest width T3
 * Code supports, expanded an unfolded one. Both use touch, so `(pointer: coarse)` matches.
 */
export const layouts = {
  desktop: { viewport: { width: 1600, height: 960 } },
  compact: { viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  expanded: { viewport: { width: 720, height: 900 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
} satisfies Record<string, BrowserContextOptions>;
export type Layout = keyof typeof layouts;

/** The publisher's plugin that indexes projects for code search, as PR Lens Explore uses it. */
const codeSearchPlugin = "tracedecay/workspace";

type Plugin = { pluginId: string; kind: string; url: string; slug: string; sha256: string; archives?: object };

export async function start() {
  const resources = new AsyncDisposableStack();
  const home = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "plugins-")));
  resources.defer(() => fs.rm(home, { recursive: true, force: true, maxRetries: 3 }));
  try {
    const history = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "history-")));
    resources.defer(() => fs.rm(history, { recursive: true, force: true }));
    await fs.mkdir(join(history, "projects", "demo"), { recursive: true });
    await fs.writeFile(
      join(history, "projects", "demo", "session.jsonl"),
      JSON.stringify({ type: "user", uuid: "outside", message: { content: "History fixture 🐦" } }) + "\n",
    );
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: home,
      T3CODE_HOME: home,
      TMPDIR: home,
      // The Computer Use plugin installs Cua Driver into /Applications. Not on a test machine.
      T3_CUA_DRIVER_INSTALL: "off",
    };
    const registry: { t3code: { ref: string }; plugins: Plugin[] } = JSON.parse(
      await fs.readFile("out/registry.json", "utf8"),
    );
    const bin = await resolveT3(registry.t3code.ref.replace(/^v/, ""), env, home);
    const cli = async (...args: string[]) =>
      (
        await run(bin, [...args, "--base-dir", home], { cwd: home, env, timeout: 150000 })
      ).stdout.trim();
    const { proxy, requests } = await serveCPA(resources);
    env.T3CODE_PLUGIN_REGISTRY_URL = proxy + "/registry.json";
    // T3 Code refuses a list with one entry it cannot read, and then shows no plugins.
    const list = await cli("plugins", "list");
    const hidden = registry.plugins.filter(({ pluginId }) => !list.includes(pluginId));
    if (hidden.length)
      throw Error(`T3 Code does not list every plugin.\n${await cli("plugins", "registry", "list")}`);
    await fs.mkdir(home + "/userdata/cpa", { recursive: true });
    await fs.writeFile(
      home + "/userdata/cpa/profiles.json",
      JSON.stringify({ profiles: { office: { addresses: [proxy], apiKey: "test-key" } } }),
      { mode: 0o600 },
    );
    await fs.writeFile(
      home + "/userdata/settings.json",
      JSON.stringify({
        providerInstances: {
          history: { driver: "claudeAgent", enabled: false, config: { homePath: history } },
          fixture: {
            driver: "acpRegistry",
            displayName: "Fixture",
            enabled: true,
            config: {
              source: "local",
              commandPath: process.execPath,
              commandArgs: [resolve("test/app/agent.ts")],
            },
          },
          proxy: {
            driver: "codex",
            displayName: "Suite proxy",
            enabled: true,
            config: { binaryPath: "/usr/bin/false", setupMode: "existing" },
            environment: [
              {
                name: "T3CODE_PROVIDER_PREPARATION",
                value: "scriptedalchemy/cpa#office",
                sensitive: false,
              },
            ],
          },
        },
      }),
    );
    let cuaDriverError = "";
    for (const { pluginId, kind, url, slug, sha256, archives } of registry.plugins) {
      const path = resolve("out", url);
      if (archives) {
        // Built by its publisher, maybe for an older T3 Code. A refusal must not hold back the plugins
        // built here, but it runs beside them when it installs, and serves code search to PR Lens.
        const enabled = await cli("plugins", "feature", "enable", dirname(path), "--manifest-sha256", sha256).then(
          () => true,
          (error) => {
            console.log(`::warning::This T3 Code cannot install ${pluginId}: ${error.stderr || error}`);
            return false;
          },
        );
        if (enabled && pluginId === codeSearchPlugin) env.T3CODE_PROJECT_CODE_PLUGIN = pluginId;
        continue;
      }
      if (url.endsWith("/federation-artifacts.json")) {
        try {
          await cli("plugins", "feature", "enable", dirname(path), "--manifest-sha256", sha256);
        } catch (error) {
          if (process.platform !== "linux" || !["cua-driver", "codex-computer-use"].includes(slug)) throw error;
          if (slug === "cua-driver") cuaDriverError = String(error);
        }
        continue;
      }
      switch (kind) {
        case "feature":
          await cli("plugins", "feature", "add", dirname(path), "--lock-sha256", sha256);
          break;
        case "provider":
          await cli(
            "plugins",
            "add",
            proxy + "/" + url.replace("package/lock.json", "provider.json"),
            ...(pluginId === "scriptedalchemy/cpa" ? ["--allow-accounts"] : []),
          );
          break;
        default:
          throw Error("Unknown plugin kind: " + kind);
      }
    }
    const socket = createServer();
    const port = await listen(socket);
    await socket[Symbol.asyncDispose]();
    const origin = "http://127.0.0.1:" + port;
    /** Starts T3 and waits until it serves. Starting it again after `quit` is a restart. */
    const boot = async () => {
      const watcher = fs.watch(home + "/userdata", { signal: AbortSignal.timeout(150000) });
      const child = spawn(
        bin,
        ["--base-dir", home, "--no-browser", "--host", "127.0.0.1", "--port", String(port)],
        { cwd: home, env, stdio: "ignore" },
      );
      const exit = once(child, "exit");
      const quit = async () => {
        if (!child.pid || child.exitCode !== null) return;
        child.kill();
        const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
        await exit;
        clearTimeout(timer);
      };
      try {
        await Promise.race([
          (async () => {
            for await (const event of watcher) if (event.filename === "server-runtime.json") break;
          })(),
          exit.then((status) => {
            throw Error("T3 exited before ready " + status);
          }),
        ]);
        const state = JSON.parse(await fs.readFile(home + "/userdata/server-runtime.json", "utf8"));
        if (state.origin !== origin || state.pid !== child.pid)
          throw Error("Unexpected T3 server in " + home);
      } catch (error) {
        await quit();
        throw error;
      }
      return quit;
    };
    let quit = await boot();
    resources.defer(() => quit());
    const restart = async () => {
      await quit();
      quit = await boot();
    };
    const { environmentId, orchestrationProtocolVersion } = await (
      await fetch(origin + "/.well-known/t3/environment")
    ).json();
    const { credential } = JSON.parse(await cli("auth", "pairing", "create", "--json"));
    const browser = await chromium.launch();
    resources.defer(() => browser.close());
    const context = await browser.newContext({ baseURL: origin });
    const auth = await context.request.post("/api/auth/browser-session", { data: { credential } });
    if (!auth.ok()) throw Error(await auth.text());
    const storageState = await context.storageState();
    /** How often each project was opened. A test that is repeated gets a new folder with the same name. */
    const times = new Map<string, number>();
    const open = async (title: string, files: Record<string, string> = {}, layout: Layout = "desktop") => {
      const time = (times.get(title) ?? 0) + 1;
      times.set(title, time);
      const workspaceRoot = join(home, "projects", ...(time > 1 ? [String(time)] : []), title);
      await fs.mkdir(workspaceRoot, { recursive: true });
      await run("git", ["init", "-q"], { cwd: workspaceRoot, env });
      for (const [file, content] of Object.entries(files)) {
        const path = join(workspaceRoot, file);
        await fs.mkdir(dirname(path), { recursive: true });
        await fs.writeFile(path, content);
      }
      const projectId = randomUUID();
      const created = await context.request.post("/api/projects/mutate", {
        data: { type: "project.create", projectId, title, commandId: randomUUID(), workspaceRoot },
      });
      if (!created.ok()) throw Error(await created.text());
      const result = JSON.parse(
        await cli(
          "thread",
          "start",
          workspaceRoot,
          "Hello",
          "--provider",
          "fixture",
          "--model",
          "default",
          "--wait",
          "--json",
        ),
      );
      if (result.status !== "completed") throw Error("Thread ended with status " + result.status);
      const page = await browser.newPage({ baseURL: origin, storageState, ...layouts[layout] });
      await page.goto("/" + environmentId + "/" + result.threadId);
      return {
        page,
        workspaceRoot,
        layout,
        scope: { projectId, environmentId, threadId: result.threadId },
        protocol: orchestrationProtocolVersion,
      };
    };
    return { open, restart, cli, origin, close: () => resources.disposeAsync(), requests, cuaDriverError };
  } catch (e) {
    await resources.disposeAsync();
    throw e;
  }
}
/** A plugin's row in the right panel's menu. Behind the title, T3 shows the letter that opens it. */
export const panelRow = (title: string) => ({ name: new RegExp(`^${title}( [A-Z])?$`) });
export type Thread = Awaited<ReturnType<Awaited<ReturnType<typeof start>>["open"]>>;
