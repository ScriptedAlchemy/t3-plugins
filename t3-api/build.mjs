// Builds the t3_api remote. build.mjs copies this file into a T3 Code package that has every import below.
// Temporary: T3 Code should publish this remote itself. See ScriptedAlchemy/t3code#575.
// Usage: node build.mjs <web|node> <output directory>
import { mkdir, writeFile } from "node:fs/promises";
import { pluginModuleFederation } from "@module-federation/rsbuild-plugin";
import { createRslib } from "@rslib/core";
import {
  featureClientShareKeys,
  featureEffectModules,
  featureHostShareConfig,
  featureNodeShareKeys,
} from "@t3tools/plugin-api/feature-sharing";
import * as Effect from "effect";

// Plugin tests also need these to run Effect's test services and Node platform.
// T3 Code does not share them, so a plugin that uses one must bundle it.
const testing = [
  "effect/cluster/Runners",
  "effect/cluster/ShardingConfig",
  "effect/crypto/Aead",
  "effect/crypto/Cipher",
  "effect/crypto/CryptoError",
  "effect/crypto/Digest",
  "effect/crypto/Kdf",
  "effect/crypto/KeyAgreement",
  "effect/crypto/KeyWrap",
  "effect/crypto/Mac",
  "effect/crypto/SecureRandom",
  "effect/crypto/Signature",
  "effect/http/HttpBody",
  "effect/http/HttpServerResponse",
  "effect/net",
  "effect/net/AddressResolver",
  "effect/net/Dns",
  "effect/net/Host",
  "effect/net/NetAddress",
  "effect/process/ChildProcess",
  "effect/process/ChildProcessSpawner",
  "effect/process/CommandLine",
  "effect/rpc/RpcClient",
  "effect/rpc/RpcSerialization",
  "effect/socket",
  "effect/socket/DatagramSocket",
  "effect/socket/Socket",
  "effect/socket/SocketServer",
  "effect/testing/TestClock",
  "effect/testing/TestConsole",
];

const [target, root] = process.argv.slice(2);
const node = target === "node";
const api = (node ? featureNodeShareKeys : featureClientShareKeys).filter((key) => key !== "effect/");
const keys = [...new Set([...api, ...Object.keys(featureEffectModules(Effect)), ...(node ? testing : [])])];

const entries = `${import.meta.dirname}/entries-${target}`;
await mkdir(entries, { recursive: true });
const exposes = {};
for (const key of api.filter((key) => key.startsWith("@t3tools/"))) {
  const name = key.split("/").at(-1);
  exposes[`./${name}`] = `${entries}/${name}.ts`;
  await writeFile(`${entries}/${name}.ts`, `export * from ${JSON.stringify(key)};\n`);
}
// Rspack registers a share only when the build imports it.
exposes["./shares"] = `${entries}/shares.ts`;
await writeFile(
  `${entries}/shares.ts`,
  `export default [\n${keys.map((key) => `  () => import(${JSON.stringify(key)}),\n`).join("")}];\n`,
);

const shared = Object.fromEntries(
  keys.map((key) => {
    const config = featureHostShareConfig(key);
    return [key, { ...config, version: config.requiredVersion || "0.0.0" }];
  }),
);
const rslib = await createRslib({
  cwd: import.meta.dirname,
  config: {
    source: { entry: {} },
    lib: [
      {
        format: "mf",
        dts: false,
        output: { target, assetPrefix: "auto", minify: true, autoExternal: false, distPath: { root } },
        ...(node ? { tools: { rspack: { externalsType: "commonjs" } } } : {}),
      },
    ],
    plugins: [
      pluginModuleFederation(
        { name: "t3_api", filename: "remoteEntry.js", dts: false, exposes, shared },
        node ? { target: "node" } : undefined,
      ),
    ],
  },
});
await rslib.build();
