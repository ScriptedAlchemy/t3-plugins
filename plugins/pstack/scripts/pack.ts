import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import manifest from "../pack.json" with { type: "json" };

function paths(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if ([".git", ".gitignore", "node_modules", ".DS_Store"].includes(entry.name) || entry.name.endsWith(".log"))
      return [];
    if (entry.isDirectory())
      return paths(join(root, entry.name)).map((child) => entry.name + "/" + child);
    if (!entry.isFile()) throw new Error("Expected a regular file in the pstack pack.");
    return [entry.name];
  });
}

export function readPack(root: string) {
  const content = join(root, "content");
  const names = paths(content).sort();
  if (names.includes("pack.json")) throw new Error("pack.json is reserved.");
  // The upstream manifest includes executables in the statechart test corpus, omitted at runtime.
  const scripts = new Set(manifest.executables.filter((name) => !name.startsWith("skills/statechart/scripts/test/")));
  for (const name of scripts) {
    if (!names.includes(name)) throw new Error("Missing pstack executable " + name);
  }
  // T3 pack layout 4 includes the manifest last. Hash the bytes in the same order T3 writes them.
  const hash = createHash("sha256").update("4:");
  const chunks: Buffer[] = [];
  const files = [...names, "pack.json"].map((path) => {
    const bytes = readFileSync(join(path === "pack.json" ? root : content, path));
    const executable = scripts.has(path);
    hash.update(JSON.stringify([path, executable, bytes.length])).update(bytes);
    chunks.push(bytes);
    return { path, executable, size: bytes.length };
  });
  const index = { version: manifest.version, hash: hash.digest("hex").slice(0, 16), files };
  if (Buffer.byteLength(JSON.stringify(index)) > 64 * 1024) throw new Error("pstack index is too large.");
  return { index, data: Buffer.concat(chunks).toString("base64") };
}
