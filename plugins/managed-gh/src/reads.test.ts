import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "@rstest/core";

import { buildLauncher } from "../scripts/launcher.ts";
import { POLL_REFUSED, reviewArguments, reviewCommand } from "./reads.ts";

const redirect = (call: string, command: string) =>
  `T3 already reads this. Call pull_request_read with ${call} (load it with ToolSearch if it is deferred). If it can't answer what you need, rerun as \`T3_GH_DIRECT=1 ${command}\`.`;

describe("reviewCommand", () => {
  test.each([
    ["gh pr checks 123", '{"number":123,"include":["checks"]}'],
    ["gh pr checks --json bucket", '{"include":["checks"]}'],
    [
      "gh api repos/acme/app/pulls/4391/reviews -R acme/app",
      '{"repository":"acme/app","number":4391,"include":["threads","comments"],"includeResolved":true}',
    ],
    [
      "gh pr view https://github.com/acme/app/pull/12 --json state",
      '{"url":"https://github.com/acme/app/pull/12","include":["checks"]}',
    ],
  ])("sends %s to the tool that answers it", (command, call) => {
    expect(reviewCommand(command)).toBe(redirect(call, command));
  });

  test.each([
    "until gh pr checks 123 --json bucket | jq -e 'all(.bucket!=\"pending\")'; do sleep 60; done",
    "T3_GH_DIRECT=1 gh pr checks 123 --watch",
  ])("refuses to poll, bypass or not: %s", (command) => {
    expect(reviewCommand(command)).toBe(POLL_REFUSED);
  });

  test.each([
    "T3_GH_DIRECT=1 gh pr checks 123",
    "gh pr merge 123 --squash --auto",
    "gh pr view 123",
    "gh run list --workflow ci.yml",
    "git status",
    "echo 'gh pr checks 123'",
    "GH_HOST=enterprise.example gh pr checks 12",
    "GH_REPO=other/repo gh pr checks 12",
  ])("leaves %s alone", (command) => {
    expect(reviewCommand(command)).toBeUndefined();
  });

  test.each(["cd /work/app && gh pr checks 123", "sleep 60 && gh pr checks 12"])(
    "offers a bypass that works for %s",
    (command) => {
      const suggested = /`([^`]+)`/u.exec(reviewCommand(command) ?? "")?.[1] ?? "";
      expect(suggested).toContain(command.split("gh")[0]);
      expect(reviewCommand(suggested)).toBeUndefined();
    },
  );

  test.each(["gh run view 123 --log-failed", "gh api repos/acme/app/actions/jobs/123/logs"])(
    "explains whose checks ci_logs reads for %s",
    (command) => {
      const refusal = reviewCommand(command);
      expect(refusal).toContain("Call ci_logs with {");
      expect(refusal).toContain("If this run or job belongs to another PR");
      if (command.includes("acme/app")) expect(refusal).toContain("Your command reads acme/app.");
    },
  );
});

test("reviews parsed arguments without reading them as shell code", () => {
  expect(reviewArguments(["pr", "view", "feature; gh pr checks 4", "--comments"], {})).toBeUndefined();
  expect(reviewArguments(["pr", "checks", "12"], {})).toBe(reviewCommand("gh pr checks 12"));
  expect(reviewArguments(["api", "repos/acme/app/pulls/12/reviews", "--jq", ".[] | .body"], {})).toBe(
    reviewCommand("gh api repos/acme/app/pulls/12/reviews --jq '.[] | .body'"),
  );
  expect(reviewArguments(["pr", "checks", "12", "--watch"], { T3_GH_DIRECT: "1" })).toBe(POLL_REFUSED);
});

test.skipIf(process.platform === "win32")(
  "the launcher answers reads and hands everything else to the agent's own gh",
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "managed gh ' ")));
    try {
      const launcher = join(root, "commands");
      const own = join(root, "own");
      await mkdir(launcher);
      await mkdir(own);
      const calls = join(root, "calls");
      const script = join(launcher, "gh.mjs");
      await writeFile(script, await buildLauncher());
      // A file of the same name in the launcher's folder must not run itself again.
      await writeFile(join(launcher, "gh"), "#!/bin/sh\nexit 99\n");
      await chmod(join(launcher, "gh"), 0o755);
      await writeFile(
        join(own, "gh"),
        `#!${process.execPath}\nrequire("node:fs").appendFileSync(process.env.CALLS, "called\\n");\nconsole.log(JSON.stringify([process.argv.slice(2), process.cwd(), process.env.ELECTRON_RUN_AS_NODE]));\nprocess.exitCode = 23;\n`,
      );
      await chmod(join(own, "gh"), 0o755);
      const run = (args: string[], env: NodeJS.ProcessEnv = {}) =>
        promisify(execFile)(process.execPath, [script, ...args], {
          cwd: root,
          env: { PATH: `${launcher}:${own}`, CALLS: calls, ELECTRON_RUN_AS_NODE: "1", ...env },
        }).then(
          () => Promise.reject(new Error("expected a failing exit code")),
          ({ code, stdout, stderr }) => ({ code, stdout, stderr }),
        );

      for (const args of [
        ["pr", "checks", "12"],
        ["api", "repos/acme/app/pulls/12/reviews"],
      ])
        expect(await run(args)).toMatchObject({
          code: 1,
          stdout: "",
          stderr: expect.stringContaining("pull_request_read"),
        });
      await expect(readFile(calls)).rejects.toThrow();

      const passed: [string[], NodeJS.ProcessEnv?][] = [
        [["pr", "comment", "12", "--body", "a 'quote' \"and\" $HOME; $(literal)", ""]],
        [["pr", "checks", "12"], { T3_GH_DIRECT: "1" }],
        [["pr", "view", "12", "--json", "files"]],
        [["api", "repos/acme/app/pulls/12/reviews", "-H", "Accept: custom"]],
        [["pr", "checks", "12"], { GH_REPO: "elsewhere/repo" }],
      ];
      for (const [args, env] of passed)
        expect(await run(args, env)).toEqual({
          code: 23,
          stderr: "",
          stdout: `${JSON.stringify([args, root, null])}\n`,
        });
      expect((await readFile(calls, "utf8")).trim().split("\n")).toHaveLength(passed.length);

      const direct = { code: 23, stdout: `${JSON.stringify([["issue", "list"], root, null])}\n`, stderr: "" };
      // A version manager's shim runs the next gh on PATH that is not itself.
      const shims = join(root, "shims");
      await mkdir(shims);
      await writeFile(
        join(shims, "gh"),
        '#!/bin/sh\nIFS=:\nfor folder in $PATH; do\n  [ "$folder" = "${0%/*}" ] || exec "$folder/gh" "$@"\ndone\n',
      );
      await chmod(join(shims, "gh"), 0o755);
      expect(await run(["issue", "list"], { PATH: `${launcher}:${shims}:${own}` })).toEqual(direct);

      const linked = join(root, "linked");
      await symlink(launcher, linked);
      expect(await run(["issue", "list"], { PATH: `${linked}:${own}` })).toEqual(direct);

      expect(await run(["pr", "merge", "12"], { PATH: launcher })).toEqual({
        code: 127,
        stdout: "",
        stderr: "gh: command not found\n",
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
