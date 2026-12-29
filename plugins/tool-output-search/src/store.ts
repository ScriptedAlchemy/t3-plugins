import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { terms, type ToolItem } from "./text.ts";

const quote = (term: string) => `"${term.replaceAll('"', '""')}"`;

export interface Hit {
  readonly threadId: string;
  readonly itemId: string;
  readonly runId: string | null;
  /** 0 when the words follow each other, 1 when they are spread out. */
  readonly rank: number;
  readonly updatedAt: string;
}

/**
 * One project's index, in the plugin's own cache folder. It holds words and item IDs but not the
 * text, which stays with T3 Code and is read again for every result.
 */
export function openStore(directory: string) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, "tool-output-1.sqlite"));
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS item (
        rowid INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, item_id TEXT NOT NULL,
        revision TEXT NOT NULL, run_id TEXT, updated_at TEXT NOT NULL, searchable INTEGER NOT NULL,
        UNIQUE (thread_id, item_id)
      );
      CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id = 1), cursor TEXT NOT NULL);
      CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(
        text, content = '', contentless_delete = 1, tokenize = 'unicode61'
      );
    `);
  } catch (error) {
    db.close();
    throw error;
  }
  const revisions = db.prepare("SELECT item_id AS id, revision FROM item WHERE thread_id = ?");
  const threads = db.prepare("SELECT DISTINCT thread_id AS id FROM item");
  const rowOf = db.prepare("SELECT rowid FROM item WHERE thread_id = ? AND item_id = ?");
  const insert = db.prepare(
    "INSERT INTO item (thread_id, item_id, revision, run_id, updated_at, searchable) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const insertWords = db.prepare("INSERT INTO words (rowid, text) VALUES (?, ?)");
  const deleteItem = db.prepare("DELETE FROM item WHERE rowid = ?");
  const deleteWords = db.prepare("DELETE FROM words WHERE rowid = ?");
  const matching = db.prepare(`
    WITH phrase AS MATERIALIZED (SELECT rowid FROM words WHERE words MATCH ?)
    SELECT thread_id AS threadId, item_id AS itemId, run_id AS runId, updated_at AS updatedAt,
      item.rowid NOT IN phrase AS rank
    FROM words JOIN item ON item.rowid = words.rowid
    WHERE words MATCH ?
    ORDER BY rank, updated_at DESC, thread_id, item_id LIMIT 10000
  `);
  const transaction = (run: () => void) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      run();
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  const drop = (threadId: string, itemId: string) => {
    const row = rowOf.get(threadId, itemId)?.["rowid"];
    if (typeof row !== "number") return;
    deleteWords.run(row);
    deleteItem.run(row);
  };
  return {
    cursor: () => {
      const value = db.prepare("SELECT cursor FROM state").get()?.["cursor"];
      return typeof value === "string" ? value : undefined;
    },
    saveCursor: (cursor: string) =>
      void db.prepare("INSERT OR REPLACE INTO state (id, cursor) VALUES (1, ?)").run(cursor),
    threads: () => threads.all().map((row) => String(row["id"])),
    revisions: (threadId: string) =>
      new Map(revisions.all(threadId).map((row) => [String(row["id"]), String(row["revision"])])),
    /** An item without text is remembered too, so it is not read again until it changes. */
    put: (
      threadId: string,
      items: ReadonlyArray<{ id: string; revision: string; content: ToolItem | null }>,
    ) =>
      transaction(() => {
        for (const { id, revision, content } of items) {
          drop(threadId, id);
          const { lastInsertRowid } = insert.run(
            threadId, id, revision, content?.runId ?? null, content?.updatedAt ?? "", content ? 1 : 0,
          );
          if (content) insertWords.run(lastInsertRowid, content.text);
        }
      }),
    remove: (threadId: string, itemIds: Iterable<string>) =>
      transaction(() => {
        for (const id of itemIds) drop(threadId, id);
      }),
    search: (query: string): Iterable<Hit> => {
      const words = terms(query);
      if (words.length === 0) return [];
      return matching.iterate(
        quote(words.join(" ")),
        words.map(quote).join(" "),
      ) as unknown as Iterable<Hit>;
    },
    close: () => db.close(),
  };
}
export type Store = ReturnType<typeof openStore>;
