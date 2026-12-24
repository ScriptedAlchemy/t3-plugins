import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { request } from "playwright";
import { resolveT3 } from "../../scripts/t3.ts";
import type { Client } from "./rpc.ts";

const run = promisify(execFile);

export const managementKey = "fixture-management-key";
export const accountKey = "fixture-account-key";
export const hubAccount = "codex-fixture.json";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

/** A CLIProxyAPI server with one Codex account. It answers for the provider, so nothing leaves this machine. */
async function serveHub(resources: AsyncDisposableStack) {
  const hub = {
    url: "",
    /** Every request since the last `take`, by management path or upstream address. */
    requests: [] as string[],
    credit: undefined as string | undefined,
    redeemed: [] as string[],
    usedPercent: 0,
    /** Uses up quota and banks one credit that would restore it. */
    grant(credit: string) {
      hub.credit = credit;
      hub.usedPercent = 40;
    },
    take: () => hub.requests.splice(0),
  };
  const upstream = (url: string, data: string | undefined) => {
    switch (url.replace("https://chatgpt.com/backend-api/wham/", "")) {
      case "usage":
        return {
          plan_type: "plus",
          rate_limit: {
            primary_window: { used_percent: hub.usedPercent, limit_window_seconds: 18_000 },
          },
        };
      case "rate-limit-reset-credits":
        return {
          credits: hub.credit
            ? [
                {
                  id: hub.credit,
                  status: "available",
                  reset_type: "codex_rate_limits",
                  expires_at: "2099-01-01T00:00:00Z",
                },
              ]
            : [],
        };
      case "rate-limit-reset-credits/consume": {
        const { credit_id } = JSON.parse(data ?? "{}");
        if (credit_id !== hub.credit) return { code: "no_credit" };
        hub.redeemed.push(credit_id);
        hub.credit = undefined;
        hub.usedPercent = 0;
        return { code: "reset" };
      }
    }
  };
  const answer = (path: string, body: string) => {
    switch (path) {
      case "/v1/models":
        return { data: [{ id: "suite-model" }] };
      case "/v0/management/auth-files":
        return {
          files: [
            {
              id: hubAccount,
              auth_index: "1",
              provider: "codex",
              email: "fixture@example.com",
              id_token: { chatgpt_account_id: "fixture-workspace" },
            },
          ],
        };
      case "/v0/management/auth-files/models":
        return { models: [{ id: "suite-model" }] };
      case "/v0/management/reset-quota":
        return {};
      case "/v0/management/api-call": {
        const { url, data } = JSON.parse(body);
        hub.requests.push(url);
        const value = upstream(url, data);
        return value
          ? { status_code: 200, body: JSON.stringify(value) }
          : { status_code: 404, body: "" };
      }
    }
  };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const path = req.url!.split("?")[0]!;
    hub.requests.push(path);
    const key = path.startsWith("/v0/") ? managementKey : accountKey;
    const value =
      req.headers.authorization === "Bearer " + key ? answer(path, body) : undefined;
    res.writeHead(value ? 200 : 403, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify(value ?? {}));
  });
  hub.url = await listen(server);
  resources.use(server);
  return hub;
}

type Entry = Record<string, unknown> & { slug: string; url: string };

/** Serves out/ as the official registry, which can offer another release of a plugin. */
async function serveRegistry(resources: AsyncDisposableStack) {
  const registry: { t3code: { ref: string }; plugins: Entry[] } = JSON.parse(
    await fs.readFile("out/registry.json", "utf8"),
  );
  const built = registry.plugins.find(({ slug }) => slug === "cpa")!;
  let offered = built;
  const server = createServer(async (req, res) => {
    res.setHeader("connection", "close");
    res.setHeader("content-type", "application/json");
    if (req.url === "/registry.json") {
      res.end(JSON.stringify({ ...registry, plugins: [offered] }));
      return;
    }
    const file = resolve("out", "." + req.url);
    const bytes = file.startsWith(resolve("out/cpa") + "/")
      ? await fs.readFile(file).catch(() => undefined)
      : undefined;
    if (file.endsWith(".js")) res.setHeader("content-type", "application/javascript");
    res.writeHead(bytes ? 200 : 404).end(bytes);
  });
  const url = (await listen(server)) + "/registry.json";
  resources.use(server);
  return {
    url,
    version: registry.t3code.ref.replace(/^v/, ""),
    offer: (release: object = {}) => void (offered = { ...built, ...release }),
  };
}

/** One T3 Code profile with a hub and a registry. It has no browser, and restarts with `boot`. */
export async function startCpa() {
  const resources = new AsyncDisposableStack();
  const home = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "cpa-")));
  resources.defer(() => fs.rm(home, { recursive: true, force: true, maxRetries: 3 }));
  try {
    const hub = await serveHub(resources);
    const registry = await serveRegistry(resources);
    const env: NodeJS.ProcessEnv = {
      // Leaves out provider CLIs that this machine may be signed in to.
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      HOME: home,
      T3CODE_HOME: home,
      TMPDIR: home,
      T3CODE_TELEMETRY_ENABLED: "false",
      T3CODE_PLUGIN_REGISTRY_URL: registry.url,
    };
    const bin = await resolveT3(registry.version, env, home);
    const plugins = async (...args: string[]) => {
      const command = ["plugins", ...args, "--base-dir", home];
      return (await run(bin, command, { cwd: home, env, timeout: 60_000 })).stdout.trim();
    };
    const state = join(home, "userdata");
    await fs.mkdir(state);

    /** Starts T3 Code on this profile, runs `use` as a signed-in client and stops it again. */
    const boot = async (use: (client: Client) => Promise<void>) => {
      await using session = new AsyncDisposableStack();
      const socket = createServer();
      const origin = await listen(socket);
      await socket[Symbol.asyncDispose]();
      const events = fs.watch(state, { signal: AbortSignal.timeout(60_000) });
      const child = spawn(
        bin,
        ["--base-dir", home, "--no-browser", "--host", "127.0.0.1", "--port", new URL(origin).port],
        { cwd: home, env, stdio: "ignore" },
      );
      const exit = once(child, "exit");
      session.defer(async () => {
        if (child.exitCode !== null) return;
        child.kill();
        const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
        await exit;
        clearTimeout(timer);
      });
      await Promise.race([
        (async () => {
          for await (const { filename } of events) {
            if (filename !== "server-runtime.json") continue;
            // The previous start can leave its own file.
            const runtime = await fs.readFile(join(state, filename), "utf8").catch(() => "{}");
            if (JSON.parse(runtime).pid === child.pid) return;
          }
        })(),
        exit.then((status) => {
          throw Error("T3 exited before ready " + status);
        }),
      ]);
      const api = await request.newContext({ baseURL: origin });
      session.defer(() => api.dispose());
      const pairing = ["auth", "pairing", "create", "--json", "--base-dir", home];
      const { credential } = JSON.parse((await run(bin, pairing, { cwd: home, env })).stdout);
      const auth = await api.post("/api/auth/browser-session", { data: { credential } });
      if (!auth.ok()) throw Error(await auth.text());
      const { orchestrationProtocolVersion: protocol } = await (
        await api.get("/.well-known/t3/environment")
      ).json();
      await use({ page: { request: api, url: () => origin }, protocol });
    };
    return { state, hub, plugins, offer: registry.offer, boot, close: () => resources.disposeAsync() };
  } catch (error) {
    await resources.disposeAsync();
    throw error;
  }
}
