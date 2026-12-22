import type { Page } from "playwright";
export async function review(page: Page, projectId: string, workspaceRoot: string) {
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
    additions: 1,
    deletions: 0,
    changedFiles: 1,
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
        patch:
          "diff --git a/hello.ts b/hello.ts\nnew file mode 100644\n--- /dev/null\n+++ b/hello.ts\n@@ -0,0 +1 @@\n+export const greeting = 'hello';\n",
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
      } else host.send(message);
    });
  });
  await page.goto("/pull-requests?repository=test%2Frepo&number=1&selectedProjectId=" + projectId);
}
