import { type DraftVersion, lineOf, replacedBy, visibleDraftVersions } from "./rules.ts";

export type DraftVersionStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "key" | "length"
>;

export const newId = () => crypto.getRandomValues(new Uint32Array(4)).join("-");

const VERSION_PREFIX = "t3code:composer-draft:v1:";
const ROOM_KEY = "t3code:composer-draft-room";
const ERASED_PREFIX = "t3code:composer-draft-erased:";
/** A page that slept longer than this may write back what was erased meanwhile. */
const ERASED_MARK_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

export const isDraftVersionStorageKey = (key: string) =>
  key.startsWith(VERSION_PREFIX) || key.startsWith(ERASED_PREFIX);

function readKeys(storage: DraftVersionStorage, prefix: string): string[] {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

/** A stored version never changes, so each is parsed once. */
const caches = new WeakMap<DraftVersionStorage, Map<string, DraftVersion>>();

/** Every stored version, also those that another one replaces. Throws when storage is blocked. */
export function readDraftVersions(
  storage: DraftVersionStorage,
  isSentMessage: (value: unknown) => boolean,
): DraftVersion[] {
  const parsed = caches.get(storage);
  const next = new Map<string, DraftVersion>();
  for (const key of readKeys(storage, VERSION_PREFIX)) {
    const known = parsed?.get(key);
    if (known) {
      next.set(key, known);
      continue;
    }
    try {
      const value = JSON.parse(storage.getItem(key) ?? "null") as DraftVersion<object> | null;
      if (!value || !Array.isArray(value.replaces)) continue;
      const { sent, ...content } = value.content as { readonly sent?: unknown };
      // A message whose ids cannot be read is a text like any other.
      next.set(key, sent === undefined || isSentMessage(sent) ? value : { ...value, content });
    } catch {
      // Another page removed it meanwhile, or it is not ours.
    }
  }
  caches.set(storage, next);
  return [...next.values()];
}

/** Throws when the version could not be saved. What it replaces is then still there. */
export function saveDraftVersion(
  storage: DraftVersionStorage,
  isSentMessage: (value: unknown) => boolean,
  input: Omit<DraftVersion, "id" | "savedAt" | "replaces" | "startedAt"> & {
    readonly id?: string;
    readonly startedAt?: number | undefined;
    /** The versions this one takes the place of. */
    readonly after: ReadonlyArray<string>;
  },
): DraftVersion {
  const versions = readDraftVersions(storage, isSentMessage);
  const { after, id = newId(), startedAt = Date.now(), ...rest } = input;
  const replaces = replacedBy(versions, after, id);
  const newest = Math.max(0, ...versions.map((version) => version.savedAt));
  const version = { ...rest, id, startedAt, replaces, savedAt: Math.max(Date.now(), newest + 1) };
  const text = JSON.stringify(version);
  try {
    storage.setItem(VERSION_PREFIX + id, text);
  } catch (error) {
    if (input.old) throw error;
    // A nearly full storage has room for one of them. Other pages hear of a removal at once, so
    // first see that there is room for the difference. This throws when there is not.
    const old = replaces.map((each) => storage.getItem(VERSION_PREFIX + each) ?? "").join("");
    storage.setItem(ROOM_KEY, "x".repeat(Math.max(0, text.length - old.length + 100)));
    storage.removeItem(ROOM_KEY);
    for (const each of replaces) storage.removeItem(VERSION_PREFIX + each);
    storage.setItem(VERSION_PREFIX + id, text);
  }
  caches.get(storage)?.set(VERSION_PREFIX + id, version);
  for (const each of replaces) storage.removeItem(VERSION_PREFIX + each);
  return version;
}

/** Removes a version. What it replaced goes first, or it would be shown again. */
export function removeDraftVersion(
  storage: DraftVersionStorage,
  isSentMessage: (value: unknown) => boolean,
  id: string,
): void {
  for (const each of lineOf(readDraftVersions(storage, isSentMessage), id)) {
    storage.removeItem(VERSION_PREFIX + each);
  }
}

/** Marks what was erased, for pages that sleep and would write their draft back. */
export function markDraftsErased(storage: DraftVersionStorage, scope: string): void {
  storage.setItem(ERASED_PREFIX + scope, `${Date.now()}:${newId()}`);
}

/** The mark of each erased scope. A page compares them with those it saw last. */
export function readErasedMarks(storage: DraftVersionStorage): Map<string, string> {
  const marks = new Map<string, string>();
  for (const key of readKeys(storage, ERASED_PREFIX)) {
    const mark = storage.getItem(key);
    if (mark === null) continue;
    if (Date.now() - Number.parseInt(mark, 10) > ERASED_MARK_LIFETIME_MS) storage.removeItem(key);
    else marks.set(key.slice(ERASED_PREFIX.length), mark);
  }
  return marks;
}

/** Return the entries that still need their original shared record. */
export function importDrafts<Content>(input: {
  readonly storage: DraftVersionStorage;
  readonly isSentMessage: (value: unknown) => boolean;
  readonly hash: (value: string) => number;
  readonly drafts: Readonly<Record<string, Content>>;
  readonly sessions: Readonly<Record<string, unknown>>;
}) {
  const { storage, isSentMessage, hash, drafts: old, sessions } = input;
  const kept: Record<string, Content> = {};
  for (const [draftKey, content] of Object.entries(old)) {
    const text = JSON.stringify(content);
    const id = `old-${hash(draftKey)}-${hash(text)}-${text.length}`;
    const versions = readDraftVersions(storage, isSentMessage);
    if (versions.some((version) => version.id === id || version.replaces.includes(id))) continue;
    const session = sessions[draftKey];
    const after = visibleDraftVersions(versions, draftKey).filter((version) => version.old);
    try {
      saveDraftVersion(storage, isSentMessage, {
        id,
        draftKey,
        content,
        old: true,
        ...(session !== undefined && { session }),
        after: after.map((version) => version.id),
      });
    } catch {
      kept[draftKey] = content;
    }
  }
  return kept;
}
