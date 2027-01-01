import type { Page } from "playwright";

/** The review map the pull request carries, as PR Lens reads it from the revision. */
const defaultGraph = JSON.stringify(
  {
    schemaVersion: "0.3.1",
    kind: "graph",
    title: "Greeting flow",
    summary: "The module exports the greeting that the app shows.",
    lenses: ["architecture"],
    provenance: {
      repo: { owner: "test", name: "repo" },
      base: { sha: "1".repeat(40) },
      head: { sha: "2".repeat(40) },
      pullRequest: { number: 1, url: "https://github.com/test/repo/pull/1" },
    },
    lanes: [{ id: "app", label: "App" }],
    nodes: [
      {
        id: "greeting",
        label: "Greeting",
        kind: "module",
        lane: "app",
        delta: "added",
        files: [{ path: "hello.ts", startLine: 1 }],
      },
    ],
    edges: [],
  },
  null,
  2,
).split("\n");
/** The files of the pull request, with this review map. */
function fixture(graph: string[]) {
  const contents: Record<string, string> = {
    "hello.ts": "export const greeting = 'hello';\n",
    ".github/pr-lens.graph.json": graph.join("\n") + "\n",
  };
  const patch = [
    "diff --git a/hello.ts b/hello.ts\nnew file mode 100644\n--- /dev/null\n+++ b/hello.ts\n@@ -0,0 +1 @@\n+export const greeting = 'hello';\n",
    "diff --git a/.github/pr-lens.graph.json b/.github/pr-lens.graph.json\nnew file mode 100644\n--- /dev/null\n+++ b/.github/pr-lens.graph.json\n",
    `@@ -0,0 +1,${graph.length} @@\n${graph.map((line) => `+${line}\n`).join("")}`,
  ].join("");
  return { contents, patch };
}

export async function review(page: Page, projectId: string, workspaceRoot: string, doc?: object) {
  const graph = doc ? JSON.stringify(doc, null, 2).split("\n") : defaultGraph;
  const { contents, patch } = fixture(graph);
  const now = new Date().toISOString();
  const detail = {
    provider: "github",
    projectId,
    projectTitle: "Review",
    workspaceRoot,
    repository: "test/repo",
    number: 1,
    title: "Add greeting",
    body: "",
    url: "https://github.com/test/repo/pull/1",
    author: null,
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 1 + graph.length,
    deletions: 0,
    changedFiles: 2,
    headBranch: "greeting",
    baseBranch: "main",
    createdAt: now,
    updatedAt: now,
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    labels: [],
    checks: [],
    capabilities: {
      diff: true,
      comment: false,
      actions: [],
      mergeMethods: [],
      search: false,
      review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
      reviewers: { request: false, listCandidates: false },
    },
    viewerPermissions: {
      actions: [],
      comment: false,
      resolve: false,
      verdicts: [],
      requestReviewers: false,
    },
    mergeCapabilities: { merge: false, squash: false, rebase: false },
  };
  await page.route("**/api/pull-requests/diff", (route) =>
    route.fulfill({
      json: {
        patch,
        truncated: false,
        nextCursor: null,
      },
    }),
  );
  await page.routeWebSocket(/\/ws\?/, (socket) => {
    const host = socket.connectToServer();
    socket.onMessage((message) => {
      const request = JSON.parse(String(message));
      if (request.tag === "pullRequests.detail") {
        socket.send(
          JSON.stringify({
            _tag: "Exit",
            requestId: request.id,
            exit: { _tag: "Success", value: detail },
          }),
        );
      } else if (request.tag === "pullRequests.diffFileContents") {
        const newContents = contents[request.payload?.newPath];
        socket.send(
          JSON.stringify({
            _tag: "Exit",
            requestId: request.id,
            exit: { _tag: "Success", value: { oldContents: "", newContents } },
          }),
        );
      } else host.send(message);
    });
  });
  await page.goto("/pull-requests?repository=test%2Frepo&number=1&selectedProjectId=" + projectId);
}
