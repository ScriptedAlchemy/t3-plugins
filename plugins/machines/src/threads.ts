import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const t3Home = () => process.env["T3CODE_HOME"] || join(homedir(), ".t3");

/** One thread on each linked machine. T3 reads a linked machine only through a thread there. */
export interface KnownThreads {
  readonly get: (environmentId: string) => Promise<string | undefined>;
  readonly remember: (environmentId: string, threadId: string) => Promise<void>;
}

export function openThreads(file = join(t3Home(), "userdata/machines/threads.json")): KnownThreads {
  const load = async () => {
    const known = new Map<string, string>();
    try {
      for (const [environmentId, threadId] of Object.entries(JSON.parse(await readFile(file, "utf8"))))
        if (typeof threadId === "string") known.set(environmentId, threadId);
    } catch {
      // No file yet, or a damaged one. Agents pass the threads again.
    }
    return known;
  };
  let loaded: ReturnType<typeof load> | undefined;
  const all = () => (loaded ??= load());
  let saving = Promise.resolve();
  return {
    get: async (environmentId) => (await all()).get(environmentId),
    remember: async (environmentId, threadId) => {
      const known = await all();
      if (known.get(environmentId) === threadId) return;
      known.set(environmentId, threadId);
      // One write at a time, each with everything known. Until one succeeds, memory still has it.
      saving = saving
        .then(async () => {
          await mkdir(dirname(file), { recursive: true });
          await writeFile(`${file}.tmp`, JSON.stringify(Object.fromEntries(known)), { mode: 0o600 });
          await rename(`${file}.tmp`, file);
        })
        .catch(() => undefined);
      await saving;
    },
  };
}
