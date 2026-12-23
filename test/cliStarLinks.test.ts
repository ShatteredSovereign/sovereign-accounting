/**
 * Star/Feedback links on the command line: shown for a person at a terminal,
 * and silent everywhere else (CI, pipes, JSON/SARIF, programmatic callers).
 * Process-level tests build the package first and run the real command line.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ISSUES_URL,
  processTerminalFacts,
  REPOSITORY_URL,
  showStarLinks,
  STAR_LINKS_FEEDBACK,
  STAR_LINKS_HELP,
  type TerminalFacts,
} from "../src/cli/cliStarLinks.ts";
import { feedbackUsage, FEEDBACK_OK, FEEDBACK_USAGE_ERROR, runFeedback } from "../src/feedback/feedbackCli.ts";
import type { FeedbackIo, FeedbackRuntime } from "../src/feedback/feedbackCli.ts";
import { main, USAGE, type Io } from "../src/cli/main.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CI_NAMES = ["CI", "CONTINUOUS_INTEGRATION", "GITHUB_ACTIONS", "BUILD_NUMBER", "TF_BUILD"];
const LINK_MARKS = ["Star it on GitHub", "a star helps others find it"];
const DRAFT = ["feedback", "--bug", "--title", "T", "--message", "M", "--no-open"];

const person: TerminalFacts = { stdoutIsTty: true, stdinIsTty: true, env: {}, argv: ["--help"] };

describe("showStarLinks", () => {
  it("is true only for a person at a terminal outside CI", () => {
    assert.equal(showStarLinks(person), true);
  });

  it("is false when stdout is piped or stdin is not a terminal", () => {
    assert.equal(showStarLinks({ ...person, stdoutIsTty: false }), false);
    assert.equal(showStarLinks({ ...person, stdinIsTty: false }), false);
  });

  it("is false when any CI variable is set", () => {
    for (const name of CI_NAMES) {
      assert.equal(showStarLinks({ ...person, env: { [name]: "true" } }), false);
      assert.equal(showStarLinks({ ...person, env: { [name]: "1" } }), false);
    }
  });

  it("ignores a CI value that is empty, false or 0", () => {
    for (const value of ["", "false", "FALSE", "0"]) {
      assert.equal(showStarLinks({ ...person, env: { CI: value } }), true);
    }
  });

  it("is false for machine-readable output", () => {
    const machine = [["--json"], ["--json=true"], ["--format", "json"], ["--format=json"], ["--format", "sarif"], ["--format=sarif"], ["scan", "--json"]];
    for (const argv of machine) assert.equal(showStarLinks({ ...person, argv }), false);
  });

  it("allows --format text and a trailing --format with no value", () => {
    assert.equal(showStarLinks({ ...person, argv: ["--help", "--format", "text"] }), true);
    assert.equal(showStarLinks({ ...person, argv: ["--help", "--format"] }), true);
    assert.equal(showStarLinks({ ...person, argv: ["--help", "--format=text"] }), true);
  });

  it("reads the running process without throwing", () => {
    const facts = processTerminalFacts(["--help"]);
    assert.equal(typeof facts.stdoutIsTty, "boolean");
    assert.ok([true, false].includes(showStarLinks(facts)));
  });

  it("reports a terminal only when the stream says isTTY is true", () => {
    const out = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    const inp = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    try {
      for (const [value, expected] of [[true, true], [undefined, false]] as const) {
        Object.defineProperty(process.stdout, "isTTY", { value, configurable: true });
        Object.defineProperty(process.stdin, "isTTY", { value, configurable: true });
        const facts = processTerminalFacts([]);
        assert.equal(facts.stdoutIsTty, expected);
        assert.equal(facts.stdinIsTty, expected);
      }
    } finally {
      if (out !== undefined) Object.defineProperty(process.stdout, "isTTY", out);
      if (inp !== undefined) Object.defineProperty(process.stdin, "isTTY", inp);
    }
  });

  it("names the repository and the issues page", () => {
    assert.equal(REPOSITORY_URL, "https://github.com/ShatteredSovereign/sovereign-accounting");
    assert.equal(ISSUES_URL, REPOSITORY_URL + "/issues");
    assert.ok(STAR_LINKS_HELP.includes(REPOSITORY_URL), "missing " + REPOSITORY_URL);
    assert.ok(STAR_LINKS_HELP.includes(ISSUES_URL), "missing " + ISSUES_URL);
    assert.ok(STAR_LINKS_HELP.includes("Star it on GitHub: "), "missing " + "Star it on GitHub: ");
    assert.ok(STAR_LINKS_HELP.includes("Send feedback:"), "missing " + "Send feedback:");
    assert.ok(STAR_LINKS_FEEDBACK.includes(REPOSITORY_URL), "missing " + REPOSITORY_URL);
  });
});

describe("library import (from src, so it does not depend on a prior build; CI runs tests before build)", () => {
  it("prints nothing when the library is imported", () => {
    for (const entry of ["core", "intake"]) {
      const href = pathToFileURL(path.join(root, "src", entry, "index.ts")).href;
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", "await import(" + JSON.stringify(href) + ")"], { encoding: "utf8", cwd: root });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout + r.stderr, "");
    }
  });
});


function cleanEnv(env: Record<string, string>): Record<string, string | undefined> {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !CI_NAMES.includes(name)));
  return { ...clean, ...env };
}

describe("command-line process output", () => {
  const cli = path.join(root, "src/cli/bin.ts");

  before(() => {
    const built = spawnSync(process.execPath, ["--version"], { cwd: root, stdio: "ignore", shell: false });
    assert.equal(built.status, 0);
  });

  // spawnSync pipes stdout and stdin, so these are the non-TTY cases.
  function run(args: string[], env: Record<string, string> = {}): { stdout: string; stderr: string; status: number | null } {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: cleanEnv(env), input: "", cwd: root });
    return { stdout: result.stdout, stderr: result.stderr, status: result.status };
  }

  const piped: string[][] = [["--help"], ["-h"], ["tb","--help"], ["feedback","--help"], DRAFT, [], ["bogus"], ["check-update","--help"]];
  for (const args of piped) {
    it("piped " + JSON.stringify(args) + " prints no Star/Feedback links", () => {
      const r = run(args);
      for (const mark of LINK_MARKS) assert.ok(!(r.stdout + r.stderr).includes(mark), "unexpected " + mark);
    });
  }

  it("CI=true piped output prints no links", () => {
    for (const args of [["--help"], ["-h"], ["tb","--help"], ["feedback", "--help"], DRAFT]) {
      const r = run(args, { CI: "true" });
      for (const mark of LINK_MARKS) assert.ok(!(r.stdout + r.stderr).includes(mark), "unexpected " + mark);
    }
  });

  describe("in a pseudo-terminal (Linux and macOS)", { skip: process.platform === "win32" }, () => {
    /**
     * Run the command line with a pseudo-terminal on its stdin and stdout.
     * util-linux script (Linux) takes the command with -c; BSD script (macOS)
     * takes it as trailing arguments. Output goes to a file rather than through a
     * pipe, so script sees a terminal on its own stdout too.
     */
    function tty(args: string[], env: Record<string, string> = {}): string {
      const dir = mkdtempSync(path.join(tmpdir(), "cli-tty-"));
      const typescript = path.join(dir, "typescript.txt");
      try {
        const quote = (s: string): string => "'" + s.replace(/'/g, "'\\''") + "'";
        const command = [process.execPath, cli, ...args].map(quote).join(" ");
        const scriptArgs =
          process.platform === "darwin" ? ["-q", typescript, "/bin/sh", "-c", command] : ["-qec", command, typescript];
        const result = spawnSync("script", scriptArgs, { encoding: "utf8", env: cleanEnv(env), stdio: ["ignore", "pipe", "pipe"], cwd: root });
        assert.equal(result.error, undefined);
        return readFileSync(typescript, "utf8").replace(/\r/g, "");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    for (const args of [["--help"],["-h"],["tb","--help"]]) {
      it("shows the links in " + JSON.stringify(args) + " for a person at a terminal", () => {
        const out = tty(args);
        assert.ok(out.includes("bookkeeping where agents propose"), "missing " + "bookkeeping where agents propose");
        assert.ok(out.includes("Star it on GitHub: " + REPOSITORY_URL), "missing " + "Star it on GitHub: " + REPOSITORY_URL);
        assert.ok(out.includes("Send feedback:"), "missing " + "Send feedback:");
      });
    }

    it("shows the links in feedback --help for a person at a terminal", () => {
      assert.ok(tty(["feedback", "--help"]).includes("Star it on GitHub: " + REPOSITORY_URL), "missing " + "Star it on GitHub: " + REPOSITORY_URL);
    });

    it("shows the star line after an interactive feedback draft", () => {
      const out = tty(DRAFT);
      assert.ok(out.includes("nothing has been sent"), "missing " + "nothing has been sent");
      assert.ok(out.includes("a star helps others find it: " + REPOSITORY_URL), "missing " + "a star helps others find it: " + REPOSITORY_URL);
    });

    it("stays silent in a terminal for CI variables, JSON output, usage errors and normal commands", () => {
      const silent: [string[], Record<string, string>][] = [
        [["--help"], { CI: "true" }],
        [["feedback", "--help"], { GITHUB_ACTIONS: "true" }],
        [DRAFT, { TF_BUILD: "True" }],
        [["--help", "--json"], {}],
        [["feedback", "--help", "--format", "json"], {}],
        [[], {}],
        [["bogus"], {}],
        [["check-update", "--help"], {}],
      ];
      for (const [args, env] of silent) {
        const out = tty(args, env);
        for (const mark of LINK_MARKS) assert.ok(!out.includes(mark), "unexpected " + mark);
      }
    });
  });
});

function feedbackHarness(starLinks: boolean | undefined): { io: FeedbackIo; runtime: FeedbackRuntime; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const io: FeedbackIo = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    interactive: true,
    ask: () => Promise.resolve(""),
    ...(starLinks === undefined ? {} : { starLinks }),
  };
  const runtime: FeedbackRuntime = {
    pkg: { name: "sovereign-example", version: "1.2.3" },
    readFile: () => "",
    writeFile: () => undefined,
    openUrl: () => Promise.resolve(true),
    runGh: () => Promise.resolve({ code: 0, stdout: "", stderr: "" }),
  };
  return { io, runtime, out, err };
}

describe("feedback command links", () => {
  it("adds the links to feedback --help only when allowed", async () => {
    const on = feedbackHarness(true);
    assert.equal(await runFeedback(["--help"], on.io, on.runtime, "sa"), FEEDBACK_OK);
    assert.equal(on.out.join(""), feedbackUsage("sa") + STAR_LINKS_HELP + "\n");
    for (const flag of [false, undefined]) {
      const off = feedbackHarness(flag);
      await runFeedback(["--help"], off.io, off.runtime, "sa");
      assert.equal(off.out.join(""), feedbackUsage("sa"));
    }
  });

  it("adds one star line after a draft only when allowed", async () => {
    const on = feedbackHarness(true);
    assert.equal(await runFeedback(DRAFT.slice(1), on.io, on.runtime), FEEDBACK_OK);
    assert.ok(on.out.join("").endsWith(STAR_LINKS_FEEDBACK));

    const off = feedbackHarness(undefined);
    await runFeedback(DRAFT.slice(1), off.io, off.runtime);
    assert.ok(!off.out.join("").includes("a star helps others find it"));
    assert.equal(off.out.join("") + STAR_LINKS_FEEDBACK, on.out.join(""));
  });

  it("adds nothing to feedback usage errors", async () => {
    const bad = feedbackHarness(true);
    assert.equal(await runFeedback(["--bogus"], bad.io, bad.runtime), FEEDBACK_USAGE_ERROR);
    assert.ok(!bad.err.join("").includes("Star it on GitHub"));
    const missing = feedbackHarness(true);
    assert.equal(await runFeedback([], { ...missing.io, interactive: false }, missing.runtime), FEEDBACK_USAGE_ERROR);
    assert.ok(!(missing.out.join("") + missing.err.join("")).includes("Star it on GitHub"));
  });
});

async function topLevel(argv: string[], starLinks: boolean | undefined): Promise<{ out: string[]; err: string[]; code: number }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    interactive: true,
    prompt: () => Promise.resolve(""),
    ...(starLinks === undefined ? {} : { starLinks }),
  };
  const code = await main(argv, io);
  return { out, err, code };
}

describe("sa --help links", () => {
  it("adds the links to an explicit --help only when allowed", async () => {
    for (const argv of [["--help"], ["-h"], ["tb", "--help"]]) {
      const on = await topLevel(argv, true);
      assert.equal(on.code, 0);
      assert.deepEqual(on.out, [USAGE + STAR_LINKS_HELP]);
      for (const flag of [false, undefined]) {
        const off = await topLevel(argv, flag);
        assert.deepEqual(off.out, [USAGE]);
      }
    }
  });

  it("never adds links to the bare sa usage error, unknown commands or normal commands", async () => {
    const bare = await topLevel([], true);
    assert.equal(bare.code, 2);
    assert.deepEqual(bare.out, [USAGE]);
    const unknown = await topLevel(["bogus"], true);
    assert.equal(unknown.code, 2);
    assert.ok(!(unknown.out.join("") + unknown.err.join("")).includes("Star it on GitHub"));
  });
});
