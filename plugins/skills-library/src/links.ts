import * as NodeFSP from "node:fs/promises";
import * as path from "node:path";

const IGNORED_CONTENT_NAMES = new Set([".DS_Store"]);

/** Where a directory Move parks an equal source while deleting it. */
export const discardPath = (source: string) =>
  path.join(path.dirname(source), `.${path.basename(source)}.t3-discard`);

/** True when both paths hold the same tree: equal names, bytes, executable bits, and link targets. */
export async function sameContent(left: string, right: string): Promise<boolean> {
  const inside = (root: string, target: string) =>
    target === root || target.startsWith(`${root}${path.sep}`);
  const compare = async (x: string, y: string): Promise<boolean> => {
    const [a, b] = await Promise.all([NodeFSP.lstat(x), NodeFSP.lstat(y)]);
    if (a.isSymbolicLink() || b.isSymbolicLink()) {
      if (!a.isSymbolicLink() || !b.isSymbolicLink()) return false;
      const [p, q] = await Promise.all([NodeFSP.readlink(x), NodeFSP.readlink(y)]);
      if (p !== q) return false;
      // Equal relative text names different files once it leaves the tree.
      const [from, to] = [path.resolve(path.dirname(x), p), path.resolve(path.dirname(y), q)];
      return from === to || (inside(left, from) && inside(right, to));
    }
    if (a.isFile() && b.isFile()) {
      if (a.size !== b.size || (a.mode & 0o111) !== (b.mode & 0o111)) return false;
      const [p, q] = await Promise.all([NodeFSP.readFile(x), NodeFSP.readFile(y)]);
      return p.equals(q);
    }
    if (!a.isDirectory() || !b.isDirectory()) return false;
    const list = async (directory: string) =>
      (await NodeFSP.readdir(directory)).filter((name) => !IGNORED_CONTENT_NAMES.has(name)).sort();
    const [p, q] = await Promise.all([list(x), list(y)]);
    if (p.length !== q.length || p.some((name, index) => name !== q[index])) return false;
    for (const name of p) {
      if (!(await compare(path.join(x, name), path.join(y, name)))) return false;
    }
    return true;
  };
  return compare(left, right);
}

const inspect = (file: string) =>
  NodeFSP.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });

export async function linkSkill(source: string, target: string) {
  const info = await inspect(source);
  if (
    info?.isSymbolicLink() &&
    path.resolve(path.dirname(source), await NodeFSP.readlink(source)) === target
  )
    return;
  if (info) {
    if (!info.isDirectory()) throw new Error("Occupied skill path");
    if (await inspect(target)) {
      if (!(await sameContent(source, target))) throw new Error("Skill changed during scan");
      const parked = discardPath(source);
      if (await inspect(parked)) {
        if (!(await sameContent(parked, target))) throw new Error("Unrelated staged skill");
        await NodeFSP.rm(parked, { recursive: true });
      }
      await NodeFSP.rename(source, parked);
      await NodeFSP.rm(parked, { recursive: true });
    } else {
      await NodeFSP.rename(source, target);
    }
  }
  try {
    await NodeFSP.symlink(target, source, "dir");
  } catch (error) {
    if (
      (await inspect(source))?.isSymbolicLink() &&
      path.resolve(path.dirname(source), await NodeFSP.readlink(source)) === target
    )
      return;
    if (process.platform !== "win32") throw error;
    await NodeFSP.symlink(target, source, "junction");
  }
}
