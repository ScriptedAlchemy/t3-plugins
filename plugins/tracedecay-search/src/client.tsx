import {
  useFeatureClient,
  type ProjectSymbolSearch,
  type ProjectSymbolSearchResult,
} from "t3_api/feature-client";
import { ComposerParts, type UiPlugin } from "t3_api/ui";
import { useEffect, useRef, useState } from "react";

import { identity } from "./release.ts";
import styles from "./search.module.css";

type SearchStatus = ProjectSymbolSearchResult | "busy" | "unavailable";

function SearchDialog({ project }: { readonly project: ProjectSymbolSearch }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // The submitted query stays live until the text changes or the dialog closes.
  const active = useRef<AbortController | null>(null);
  const [text, setText] = useState("");
  const [response, setResponse] = useState<{
    readonly project: ProjectSymbolSearch;
    readonly status: SearchStatus;
  } | null>(null);
  const result = response?.project === project ? response.status : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The query belongs to this mounted thread and session; the host revokes it on project changes.
  useEffect(() => () => active.current?.abort(), []);

  function stop() {
    active.current?.abort();
    active.current = null;
  }

  function closeDialog() {
    stop();
    setResponse(null);
    dialog.current?.close();
  }

  async function submit() {
    const query = text.trim();
    if (!query || result === "busy") return;
    stop();
    const request = new AbortController();
    active.current = request;
    const show = (status: SearchStatus) => {
      if (!request.signal.aborted) setResponse({ project, status });
    };
    show("busy");
    try {
      show((await project.search(query, request.signal)) ?? "unavailable");
    } catch {
      show("unavailable");
    }
  }

  return (
    <>
      <ComposerParts.ActionButton
        onClick={() => {
          dialog.current?.showModal();
          input.current?.focus();
        }}
      >
        Find symbol
      </ComposerParts.ActionButton>
      <dialog
        ref={dialog}
        className={styles.dialog}
        aria-label="TraceDecay symbol search"
        onCancel={closeDialog}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            closeDialog();
          }
        }}
      >
        <div className={styles.row}>
          <strong>TraceDecay symbol search</strong>
          <ComposerParts.ActionButton onClick={closeDialog}>Close</ComposerParts.ActionButton>
        </div>
        <div className={styles.row}>
          <input
            ref={input}
            form=""
            type="search"
            aria-label="Symbol name"
            placeholder="Symbol name"
            maxLength={128}
            value={text}
            readOnly={result === "busy"}
            onChange={(event) => {
              stop();
              setText(event.currentTarget.value);
              setResponse(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          <ComposerParts.ActionButton
            disabled={!text.trim() || result === "busy"}
            onClick={() => void submit()}
          >
            Search
          </ComposerParts.ActionButton>
        </div>
        <div className={styles.status}>{project.checkoutDescription}</div>
        <div role="status" className={styles.status}>
          {result === "busy" && "Searching this checkout…"}
          {result === "unavailable" && "Symbol search is unavailable for this checkout."}
          {result && typeof result === "object" &&
            (result.indexNotice ?? (result.symbols.length === 0 && "No matches."))}
        </div>
        {result && typeof result === "object" && result.symbols.length > 0 && (
          <ol>
            {result.symbols.map((symbol) => (
              <li key={JSON.stringify(symbol)}>
                <strong>{symbol.name}</strong> <span>{symbol.kind}</span>
                <code>
                  {symbol.path}:{symbol.startLine}
                </code>
              </li>
            ))}
          </ol>
        )}
      </dialog>
    </>
  );
}

function SymbolSearch() {
  const { projectSymbolSearch } = useFeatureClient();
  if (projectSymbolSearch) return <SearchDialog project={projectSymbolSearch} />;
  return (
    <ComposerParts.ActionButton disabled onClick={() => {}}>
      Symbol search needs TraceDecay on the server
    </ComposerParts.ActionButton>
  );
}

export const uiPlugin = {
  ...identity,
  target: "web",
  contributions: [{ localId: "symbols", kind: "toolbar", Component: SymbolSearch }],
} satisfies UiPlugin;
