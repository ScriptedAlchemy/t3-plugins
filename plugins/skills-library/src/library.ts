import * as NodeFSP from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { sameContent, discardPath, linkSkill } from "./links.ts";
import { frontmatterName } from "./frontmatter.ts";

export const Request = Schema.Struct({
  operation: Schema.Literals(["status", "apply", "detach", "finishDetach", "refresh"]),
  enabled: Schema.Boolean,
  home: Schema.String,
  stateDir: Schema.String,
  claudeHome: Schema.String,
  codexHome: Schema.String,
  instances: Schema.Array(
    Schema.Struct({
      driverKind: Schema.String,
      sharedSkillsDirectory: Schema.optionalKey(Schema.String),
    }),
  ),
});
export class SkillsLibraryError extends Schema.TaggedError<SkillsLibraryError>()(
  "SkillsLibraryError",
  {
    operation: Schema.Literals(["scan", "apply", "detach"]),
    path: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
export const SkillsLibraryStatus = Schema.Struct({
  libraryPath: Schema.String,
  linked: Schema.Array(Schema.Struct({ driver: Schema.String, name: Schema.String })),
  conflicts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      paths: Schema.Tuple([Schema.String, Schema.String]),
      /** The second path is a link inside the skill whose target lies outside it. */
      reason: Schema.optionalKey(Schema.Literal("outsideLink")),
    }),
  ),
  nameMismatches: Schema.Array(
    Schema.Struct({ name: Schema.String, frontmatterName: Schema.String }),
  ),
});
export type SkillsLibraryStatus = typeof SkillsLibraryStatus.Type;

interface HarnessSkillRoot {
  readonly driver: string;
  readonly home: string;
  /** Names the harness itself writes, never moved or linked. */
  readonly private: ReadonlyArray<string>;
  /** Reads ~/.agents/skills natively, so detaching only removes its links. */
  readonly readsLibrary: boolean;
}

type EntryKind = "skill" | "libraryLink" | "otherLink" | "other";

/** A copy a crash left staged mid-detach, and how to finish it. */
type PendingRestore =
  | { readonly name: string; readonly finish: "rename" | "drop" }
  | {
      readonly name: string;
      readonly finish: "conflict";
      readonly paths: readonly [string, string];
    };

interface RootScan {
  readonly active: boolean;
  readonly root: HarnessSkillRoot;
  readonly directory: string;
  readonly skills: ReadonlyArray<string>;
  readonly linked: ReadonlyArray<string>;
  readonly otherLinks: ReadonlyArray<string>;
  readonly pendingRestores: ReadonlyArray<PendingRestore>;
}

interface LibraryScan {
  readonly libraryPath: string;
  readonly roots: ReadonlyArray<RootScan>;
  readonly conflicts: SkillsLibraryStatus["conflicts"];
  /** Case-folded names with a conflict; nothing moves for them. */
  readonly conflicted: ReadonlySet<string>;
  readonly copies: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly aliases: ReadonlySet<string>;
}

const RESTORE_SUFFIX = ".t3-restore";
// macOS and Windows homes are case-insensitive, so `Review` and `review` are one folder there.
const fold = (name: string) => name.toLowerCase();

export function make({
  home,
  stateDir,
  claudeHome,
  codexHome,
  instances,
  enabled,
}: typeof Request.Type, link = linkSkill) {
  const harnessRoots: ReadonlyArray<HarnessSkillRoot> = [
    { driver: "claudeAgent", home: claudeHome, private: ["synced"], readsLibrary: false },
    { driver: "codex", home: codexHome, private: [".system"], readsLibrary: true },
    ...["config", "antigravity-cli"].map((directory) => ({
      driver: "antigravity",
      home: path.join(home, ".gemini", directory),
      private: [],
      readsLibrary: false,
    })),
  ];
  const rootsPath = path.join(stateDir, "skills-library-roots.json");
  const rootsSchema = Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({ driver: Schema.NonEmptyString, directory: Schema.NonEmptyString }),
    ),
  );
  const decodeRoots = Schema.decodeUnknownEffect(rootsSchema);
  const encodeRoots = Schema.encodeEffect(rootsSchema);

  const fail = (operation: SkillsLibraryError["operation"], filePath: string) => (cause: unknown) =>
    new SkillsLibraryError({ operation, path: filePath, cause });

  const io = <A>(
    operation: SkillsLibraryError["operation"],
    filePath: string,
    run: () => Promise<A>,
  ) => {
    const request = Effect.tryPromise({ try: run, catch: fail(operation, filePath) });
    // Node writes outlive interruption. Keep the service permit until this mutation settles
    // so a queued detach cannot scan too early and discard its ownership journal.
    return operation === "scan" ? request : Effect.uninterruptible(request);
  };

  const found = (stat: (filePath: string) => Promise<unknown>) => (filePath: string) =>
    io("scan", filePath, () =>
      stat(filePath).then(
        () => true,
        (cause: NodeJS.ErrnoException) => {
          if (cause.code === "ENOENT" || cause.code === "ENOTDIR") return false;
          throw cause;
        },
      ),
    );
  const exists = found(NodeFSP.stat);
  const present = found(NodeFSP.lstat);

  const same = (left: string, right: string) => io("scan", right, () => sameContent(left, right));

  const realPath = (filePath: string) =>
    io("scan", filePath, () =>
      (async function resolve(candidate: string): Promise<string> {
        try {
          return await NodeFSP.realpath(candidate);
        } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
          const parent = path.dirname(candidate);
          return parent === candidate
            ? candidate
            : path.join(await resolve(parent), path.basename(candidate));
        }
      })(filePath),
    );

  const readNames = (directory: string) =>
    io("scan", directory, () =>
      NodeFSP.readdir(directory).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code === "ENOENT") return [];
        throw cause;
      }),
    );
  const visible = (names: ReadonlyArray<string>, privateNames: ReadonlyArray<string> = []) =>
    names.filter((name) => !name.startsWith(".") && !privateNames.includes(name)).sort();

  /** The first link in a skill folder whose target lies outside it; moving would break it. */
  const outsideLink = (skillPath: string) =>
    io("scan", skillPath, async () => {
      const walk = async (directory: string): Promise<string | undefined> => {
        for (const entry of await NodeFSP.readdir(directory, { withFileTypes: true })) {
          const entryPath = path.join(directory, entry.name);
          if (entry.isSymbolicLink()) {
            const target = path.resolve(directory, await NodeFSP.readlink(entryPath));
            if (target !== skillPath && !target.startsWith(`${skillPath}${path.sep}`)) {
              return entryPath;
            }
          } else if (entry.isDirectory()) {
            const link = await walk(entryPath);
            if (link !== undefined) return link;
          }
        }
        return undefined;
      };
      return walk(skillPath);
    });

  const entryKind = Effect.fn("SkillsLibrary.entryKind")(function* (
    directory: string,
    name: string,
    libraryPath: string,
  ): Effect.fn.Return<EntryKind, SkillsLibraryError> {
    const entryPath = path.join(directory, name);
    const info = yield* io("scan", entryPath, () => NodeFSP.lstat(entryPath));
    if (info.isSymbolicLink()) {
      const target = yield* io("scan", entryPath, () => NodeFSP.readlink(entryPath));
      return path.resolve(directory, target) === path.join(libraryPath, name)
        ? "libraryLink"
        : "otherLink";
    }
    if (!info.isDirectory()) return "other";
    return (yield* exists(path.join(entryPath, "SKILL.md"))) ? "skill" : "other";
  });

  const readJournal = io("scan", rootsPath, () =>
    NodeFSP.readFile(rootsPath, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    }),
  );

  const readRoots = Effect.fn("SkillsLibrary.readRoots")(function* () {
    const contents = yield* readJournal.pipe(
      Effect.map((contents) => contents ?? "[]"),
      Effect.flatMap(decodeRoots),
      Effect.mapError(fail("scan", rootsPath)),
    );
    const roots: Array<{ readonly root: HarnessSkillRoot; readonly directory: string }> = [];
    for (const entry of contents) {
      if (!path.isAbsolute(entry.directory)) {
        return yield* fail("scan", rootsPath)("A recorded skill root must be absolute.");
      }
      const root = harnessRoots.find((root) => root.driver === entry.driver);
      if (root !== undefined) roots.push({ root, directory: entry.directory });
    }
    return roots;
  });

  const writeRoots = Effect.fn("SkillsLibrary.writeRoots")(function* (
    roots: ReadonlyArray<{ readonly root: HarnessSkillRoot; readonly directory: string }>,
  ) {
    const entries = new Map<string, { readonly driver: string; readonly directory: string }>();
    for (const { root, directory } of roots) {
      const real = yield* realPath(directory);
      entries.set(real, { driver: root.driver, directory: real });
    }
    if (entries.size === 0) {
      return yield* io("detach", rootsPath, () => NodeFSP.rm(rootsPath, { force: true }));
    }
    const contents = yield* encodeRoots([...entries.values()]).pipe(
      Effect.map((contents) => `${contents}\n`),
      Effect.mapError(fail("apply", rootsPath)),
    );
    if ((yield* readJournal) !== contents) {
      yield* io("apply", rootsPath, async () => {
        await NodeFSP.mkdir(stateDir, { recursive: true });
        const staging = rootsPath + "." + randomUUID();
        try {
          await NodeFSP.writeFile(staging, contents, { flag: "wx", mode: 0o600 });
          await NodeFSP.rename(staging, rootsPath);
        } finally {
          await NodeFSP.rm(staging, { force: true });
        }
      });
    }
  });

  const resolveRoots = Effect.fn("SkillsLibrary.resolveRoots")(function* (includeRecorded = false) {
    const libraryPath = path.join(home, ".agents", "skills");
    const libraryReal = yield* realPath(libraryPath);

    const configuredDrivers = new Set(instances.map((instance) => instance.driverKind));
    const roots: Array<{
      readonly root: HarnessSkillRoot;
      readonly directory: string;
      readonly active: boolean;
    }> = [];
    for (const root of harnessRoots) {
      const harnessHome = root.home;
      if (!configuredDrivers.has(root.driver) && !(yield* exists(harnessHome))) continue;
      const directory = path.join(harnessHome, "skills");
      roots.push({ root, directory, active: true });
    }
    for (const instance of instances) {
      const root = harnessRoots.find((root) => root.driver === instance.driverKind);
      if (root !== undefined && instance.sharedSkillsDirectory !== undefined) {
        roots.push({ root, directory: instance.sharedSkillsDirectory, active: true });
      }
    }
    if (includeRecorded)
      roots.push(...(yield* readRoots()).map((root) => ({ ...root, active: false })));
    const unique = new Map<string, (typeof roots)[number]>();
    for (const candidate of roots) {
      const real = yield* realPath(candidate.directory);
      if (real !== libraryReal && !unique.has(real)) unique.set(real, candidate);
    }
    return { libraryPath, roots: [...unique.values()] };
  });

  /** Restores a crash left staged; one beside a folder it does not equal is the user's. */
  const pendingRestores = Effect.fn("SkillsLibrary.pendingRestores")(function* (
    directory: string,
    names: ReadonlyArray<string>,
  ) {
    const restores: Array<PendingRestore> = [];
    const staged = names
      .filter((name) => name.startsWith(".") && name.endsWith(RESTORE_SUFFIX))
      .map((name) => name.slice(1, -RESTORE_SUFFIX.length));
    for (const name of staged.filter((candidate) => candidate.length > 0)) {
      const stagedPath = path.join(directory, `.${name}${RESTORE_SUFFIX}`);
      const finalPath = path.join(directory, name);
      if (!(yield* present(finalPath))) {
        restores.push({ name, finish: "rename" });
      } else if (yield* same(stagedPath, yield* realPath(finalPath))) {
        restores.push({ name, finish: "drop" });
      } else {
        restores.push({ name, finish: "conflict", paths: [stagedPath, finalPath] });
      }
    }
    return restores;
  });

  const scan = Effect.fn("SkillsLibrary.scan")(function* () {
    const { libraryPath, roots } = yield* resolveRoots(true);
    const conflicts: Array<SkillsLibraryStatus["conflicts"][number]> = [];
    const conflicted = new Set<string>();
    const reported = new Set<string>();
    const conflict = (entry: SkillsLibraryStatus["conflicts"][number], blocks = true) => {
      if (blocks) conflicted.add(fold(entry.name));
      if (reported.has(fold(entry.name))) return;
      reported.add(fold(entry.name));
      conflicts.push(entry);
    };

    const librarySkills = yield* Effect.filter(visible(yield* readNames(libraryPath)), (name) =>
      exists(path.join(libraryPath, name, "SKILL.md")),
    );
    const rootScans: Array<RootScan> = [];
    for (const { root, directory, active } of roots) {
      const names = yield* readNames(directory);
      const kinds = yield* Effect.forEach(visible(names, root.private), (name) =>
        entryKind(directory, name, libraryPath).pipe(Effect.map((kind) => ({ name, kind }))),
      );
      const named = (kind: EntryKind) =>
        kinds.filter((entry) => entry.kind === kind).map((entry) => entry.name);
      const restores = yield* pendingRestores(directory, names);
      for (const restore of restores) {
        if (restore.finish === "conflict")
          conflict({ name: restore.name, paths: restore.paths }, active);
      }
      rootScans.push({
        active,
        root,
        directory,
        skills: named("skill"),
        linked: named("libraryLink"),
        otherLinks: named("otherLink"),
        pendingRestores: restores,
      });
    }

    const copies = new Map<string, Array<string>>();
    for (const name of librarySkills) copies.set(name, [path.join(libraryPath, name)]);
    for (const rootScan of rootScans.filter((root) => root.active)) {
      for (const name of rootScan.skills) {
        copies.set(name, [...(copies.get(name) ?? []), path.join(rootScan.directory, name)]);
      }
    }
    const groups = new Map<string, Array<{ readonly name: string; readonly path: string }>>();
    for (const [name, paths] of copies) {
      const group = groups.get(fold(name)) ?? [];
      groups.set(fold(name), [...group, ...paths.map((copy) => ({ name, path: copy }))]);
    }

    for (const [first, ...others] of groups.values()) {
      if (first === undefined) continue;
      for (const other of others) {
        if (other.name !== first.name || !(yield* same(first.path, other.path))) {
          conflict({ name: first.name, paths: [first.path, other.path] });
          break;
        }
      }
    }
    for (const [name, paths] of copies) {
      // Only folders outside the library move; a library skill's links are left as they are.
      for (const copy of paths.filter((candidate) => path.dirname(candidate) !== libraryPath)) {
        const link = yield* outsideLink(copy);
        if (link !== undefined) conflict({ name, paths: [copy, link], reason: "outsideLink" });
      }
    }
    const aliases = new Set<string>();
    for (const rootScan of rootScans.filter((root) => root.active)) {
      for (const name of rootScan.otherLinks) {
        const first = groups.get(fold(name))?.[0];
        if (first !== undefined) {
          const linkPath = path.join(rootScan.directory, name);
          const target = yield* realPath(linkPath).pipe(Effect.orElseSucceed(() => undefined));
          if (
            target !== undefined &&
            (yield* Effect.forEach(copies.get(name) ?? [], realPath)).includes(target)
          ) {
            aliases.add(linkPath);
          } else {
            conflict({ name, paths: [linkPath, first.path] });
          }
        }
      }
    }
    for (const rootScan of rootScans.filter((root) => root.active)) {
      for (const name of rootScan.skills) {
        const parked = discardPath(path.join(rootScan.directory, name));
        const first = groups.get(fold(name))?.[0];
        if (first !== undefined && (yield* present(parked)) && !(yield* same(parked, first.path))) {
          conflict({ name, paths: [parked, first.path] });
        }
      }
    }

    return {
      libraryPath,
      roots: rootScans,
      conflicts,
      conflicted,
      copies,
      aliases,
    } satisfies LibraryScan;
  });

  const nameMismatches = Effect.fn("SkillsLibrary.nameMismatches")(function* (
    current: LibraryScan,
  ) {
    const mismatches: Array<SkillsLibraryStatus["nameMismatches"][number]> = [];
    for (const [name, [first]] of current.copies) {
      if (first === undefined) continue;
      const skillPath = path.join(first, "SKILL.md");
      const contents = yield* io("scan", skillPath, () => NodeFSP.readFile(skillPath, "utf8"));
      const declared = frontmatterName(contents);
      if (declared && declared !== name) mismatches.push({ name, frontmatterName: declared });
    }
    return mismatches;
  });

  const status = Effect.fn("SkillsLibrary.status")(function* () {
    const current = yield* scan();
    return {
      libraryPath: current.libraryPath,
      linked: current.roots.flatMap((rootScan) =>
        rootScan.linked.map((name) => ({ driver: rootScan.root.driver, name })),
      ),
      conflicts: current.conflicts,
      nameMismatches: yield* nameMismatches(current),
    } satisfies SkillsLibraryStatus;
  });

  const apply = Effect.fn("SkillsLibrary.apply")(function* () {
    const current = yield* scan();
    const remembered = current.roots.filter((root) => root.active);
    for (const root of current.roots) {
      if (!root.active && (yield* restore(current.libraryPath, root))) remembered.push(root);
    }
    // Persist ownership before linking so a restart or account edit cannot hide the way out.
    yield* writeRoots(remembered);
    const linkable = [...current.copies.keys()].filter(
      (name) => !current.conflicted.has(fold(name)),
    );
    for (const rootScan of current.roots.filter((root) => root.active)) {
      // A skill deleted from the library leaves its links dangling; remove them with it.
      for (const name of rootScan.linked.filter((linked) => !current.copies.has(linked))) {
        const linkPath = path.join(rootScan.directory, name);
        yield* io("apply", linkPath, () => NodeFSP.unlink(linkPath));
      }
      const names = linkable.filter(
        (name) =>
          !rootScan.root.private.includes(name) &&
          !current.aliases.has(path.join(rootScan.directory, name)),
      );
      yield* io("apply", rootScan.directory, async () => {
        await NodeFSP.mkdir(current.libraryPath, { recursive: true });
        await NodeFSP.mkdir(rootScan.directory, { recursive: true });
      });
      for (const name of names) {
        const source = path.join(rootScan.directory, name);
        yield* io("apply", source, () => link(source, path.join(current.libraryPath, name)));
      }
    }
  });

  const finishRestores = Effect.fn("SkillsLibrary.finishRestores")(function* (
    directory: string,
    restores: ReadonlyArray<PendingRestore>,
  ) {
    for (const { name, finish } of restores) {
      if (finish === "conflict") continue;
      const stagedPath = path.join(directory, `.${name}${RESTORE_SUFFIX}`);
      const finalPath = path.join(directory, name);
      yield* io("detach", stagedPath, () =>
        finish === "rename"
          ? NodeFSP.rename(stagedPath, finalPath)
          : NodeFSP.rm(stagedPath, { recursive: true, force: true }),
      );
    }
  });

  const restore = Effect.fn("SkillsLibrary.restore")(function* (
    libraryPath: string,
    rootScan: RootScan,
  ) {
    const { directory } = rootScan;
    let unresolved = rootScan.pendingRestores.some((restore) => restore.finish === "conflict");
    yield* finishRestores(directory, rootScan.pendingRestores);
    for (const name of rootScan.linked) {
      const linkPath = path.join(directory, name);
      const target = path.join(libraryPath, name);
      if (!rootScan.root.readsLibrary && (yield* exists(target))) {
        const stagedPath = path.join(directory, `.${name}${RESTORE_SUFFIX}`);
        // Left in place only when scan reported it as the user's; never copy over it.
        if (yield* present(stagedPath)) {
          unresolved = true;
          continue;
        }
        yield* io("detach", target, () =>
          NodeFSP.cp(target, stagedPath, {
            recursive: true,
            verbatimSymlinks: true,
            force: false,
            errorOnExist: true,
          }),
        );
        yield* io("detach", linkPath, () => NodeFSP.unlink(linkPath));
        yield* io("detach", stagedPath, () => NodeFSP.rename(stagedPath, linkPath));
      } else {
        yield* io("detach", linkPath, () => NodeFSP.unlink(linkPath));
      }
    }
    return unresolved;
  });

  const detach = Effect.fn("SkillsLibrary.detach")(function* () {
    const current = yield* scan();
    const remaining: RootScan[] = [];
    for (const rootScan of current.roots) {
      if (yield* restore(current.libraryPath, rootScan)) remaining.push(rootScan);
    }
    yield* writeRoots(remaining);
  });

  const finishDetach = Effect.fn("SkillsLibrary.finishDetach")(function* () {
    if (yield* exists(rootsPath)) return yield* detach();
    for (const { directory } of (yield* resolveRoots()).roots) {
      yield* finishRestores(
        directory,
        yield* pendingRestores(directory, yield* readNames(directory)),
      );
    }
  });

  const refresh = Effect.fn("SkillsLibrary.refresh")(function* () {
    yield* enabled ? apply() : detach();
    return yield* status();
  });
  return {
    status: status(),
    apply: apply(),
    detach: detach(),
    finishDetach: finishDetach(),
    refresh: refresh(),
  };
}
