/**
 * Puts a made-up marker in every place a program can have a password, a
 * token or a key, and looks for the markers in everything suss writes:
 * the summaries, each file of the cache, what the commands print, and
 * what the MCP server answers.
 */

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readSummaryFile, writeSummaryFile } from "@suss/behavioral-ir/files";
import { extract as readProject } from "@suss/cli";

import {
  mapWithConcurrency,
  removeRunDirectory,
  runDirectory,
  runSussOutputAsync,
} from "./suss.js";

import type { BehavioralSummary, TypeShape } from "@suss/behavioral-ir";

const PACKAGES_DIR = path.resolve(import.meta.dirname, "../../../packages");
const MCP_BIN = path.join(PACKAGES_DIR, "mcp/dist/bin.js");
const FIXTURES_DIR = path.resolve(import.meta.dirname, "../hidden-values");
const RUNS_DIR = path.join(os.tmpdir(), "suss-conformance");
const QUERY_CONCURRENCY = 3;

type MarkerLang = "typescript" | "python" | "ruby" | "go";

/** The words after `EXAMPLE_MARKER_`, which say where in the program the value is. The key of a route has them in small letters. */
const MARKER = /EXAMPLE_?MARKER_?[A-Z_]+/gi;

/** The secrets that a literal lists until `hideSecrets` takes the list off. The MCP server escapes the quotes. */
const LIST_OF_SECRETS = /\\*"secrets\\*":\s*\[/;

interface Program {
  packs: readonly string[];
  /** The file with the markers in it, which the partial run edits. */
  edited: string;
  comment: string;
  /** The helper that the program calls only for a request with the right token. */
  helper: string;
  /** Where a hidden value has to show up, so the program does reach that output. */
  quotedIn: ReadonlyArray<"summaries" | "cache" | "inspect" | "ask" | "mcp">;
}

/** What a pack for more than one database needs before it reads a query. */
const ON_POSTGRES = '{"storageSystem":"postgresql"}';

const PROGRAMS: Record<MarkerLang, Program> = {
  typescript: {
    packs: ["express", "fetch", "node", "pg"],
    edited: "src/app.ts",
    comment: "// edited\n",
    helper: "audit",
    quotedIn: ["summaries", "cache", "inspect", "ask", "mcp"],
  },
  python: {
    packs: ["fastapi", "requests", `sqlalchemy=${ON_POSTGRES}`],
    edited: "app.py",
    comment: "# edited\n",
    helper: "audit",
    quotedIn: ["summaries", "cache", "inspect", "ask", "mcp"],
  },
  ruby: {
    packs: ["rails", "net-http", "pg-ruby"],
    edited: "app/controllers/secrets_controller.rb",
    comment: "# edited\n",
    helper: "Audit.record",
    quotedIn: ["summaries", "cache", "inspect", "ask", "mcp"],
  },
  // Go's calls don't say which condition they run under, so no question quotes a hidden value.
  go: {
    packs: ["go-net-http", "go-http", `database-sql=${ON_POSTGRES}`],
    edited: "main.go",
    comment: "// edited\n",
    helper: "audit",
    quotedIn: ["summaries", "cache", "inspect"],
  },
};

/** The first one lists the condition with a hidden value that its calls run under. */
const questionsAbout = (helper: string) => [
  `how is ${helper} used`,
  "what does POST /secrets reach",
  "what calls GET /items",
];

interface KnownBug {
  readonly program: string;
  readonly marker: string;
  readonly surfaces: readonly string[];
  readonly bug: string;
}

function knownBugs(program: string): Record<string, string[]> {
  const { bugs } = JSON.parse(
    fs.readFileSync(path.join(FIXTURES_DIR, "bugs.json"), "utf8"),
  ) as { bugs: KnownBug[] };
  return Object.fromEntries(
    bugs
      .filter((bug) => bug.program === program)
      .map((bug) => [bug.marker, [...bug.surfaces].sort()]),
  );
}

/** Asks the built MCP server over its stdin and stdout, one tool call after the other. */
async function askServer(
  project: string,
  calls: ReadonlyArray<{ name: string; arguments: Record<string, unknown> }>,
): Promise<string[]> {
  const server = spawn(
    process.execPath,
    ["--max-old-space-size=4096", "--max-semi-space-size=64", MCP_BIN, project],
    {
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  const waiting = new Map<number, (answer: string) => void>();
  let partial = "";
  server.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (partial + chunk).split("\n");
    partial = lines.pop() ?? "";
    for (const line of lines) {
      const { id } = JSON.parse(line) as { id?: number };
      waiting.get(id ?? -1)?.(line);
    }
  });
  const send = (message: Record<string, unknown>) =>
    server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const request = (id: number, method: string, params: unknown) =>
    new Promise<string>((resolve) => {
      waiting.set(id, resolve);
      send({ id, method, params });
    });

  try {
    await request(0, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "conformance", version: "1" },
    });
    send({ method: "notifications/initialized" });
    const answers: string[] = [];
    for (const [at, call] of calls.entries()) {
      answers.push(await request(at + 1, "tools/call", call));
    }
    return answers;
  } finally {
    server.kill();
  }
}

function git(cwd: string, ...args: readonly string[]): string {
  const who = ["-c", "user.name=suss", "-c", "user.email=suss@example.com"];
  return execFileSync("git", [...who, "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
  });
}

function commitEverything(project: string): void {
  git(project, "init", "--quiet");
  git(project, "add", "-A", "--force");
  git(project, "commit", "--quiet", "-m", "base");
}

/** The path a unit serves or calls over HTTP. */
function routeOf({ identity }: BehavioralSummary): string | null {
  const semantics = identity.boundaryBinding?.semantics;
  return semantics?.name === "rest" ? semantics.path : null;
}

function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }

  return fs
    .readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8"),
    );
}

/** An unchanged run copies the file that the last one kept. Without it the run reads the summaries from the cache. */
function removeFinishedFiles(cacheDir: string): number {
  const kept = fs
    .readdirSync(cacheDir, { recursive: true, encoding: "utf8" })
    .filter((name) => path.basename(name).startsWith("finished-"));
  for (const name of kept) {
    fs.rmSync(path.join(cacheDir, name));
  }
  return kept.length;
}

/** Each marker that shows up, and a literal's list of secrets, with the surfaces it shows up in. */
function markersIn(
  surfaces: Record<string, readonly string[]>,
): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const surface of Object.keys(surfaces).sort()) {
    const texts = surfaces[surface] ?? [];
    const markers = new Set(
      texts.flatMap((text) => [
        ...(text.match(MARKER) ?? []),
        ...(LIST_OF_SECRETS.test(text) ? ["a list of secrets"] : []),
      ]),
    );
    for (const marker of new Set([...markers].map((m) => m.toUpperCase()))) {
      found[marker] = [...(found[marker] ?? []), surface];
    }
  }
  return found;
}

function responseProperty(
  summary: BehavioralSummary,
  status: number,
  field: string,
): TypeShape | undefined {
  for (const { output } of summary.transitions) {
    if (output.type !== "response") {
      continue;
    }

    const { statusCode, body } = output;
    if (statusCode?.type !== "literal" || statusCode.value !== status) {
      continue;
    }

    if (body?.type === "record" && field in body.properties) {
      return body.properties[field];
    }
  }
  return undefined;
}

/** The literals a type can be, with null for the null type. */
function literalsOf(shape: TypeShape | undefined): unknown[] {
  if (shape?.type === "union") {
    return shape.variants.flatMap(literalsOf);
  }

  if (shape?.type === "null") {
    return [null];
  }

  return shape?.type === "literal" ? [shape.value] : [];
}

describe.each(["typescript", "python", "ruby", "go"] as const)(
  "a %s program with passwords, tokens and keys in it",
  (lang) => {
    const { packs, edited, comment, helper, quotedIn } = PROGRAMS[lang];
    const questions = questionsAbout(helper);
    let workDir = "";
    let outDir = "";
    const read = (file: string) =>
      fs.readFileSync(path.join(outDir, file), "utf8");
    const extractArgs = (file: string, ...flags: string[]) => [
      "extract",
      "--dir",
      workDir,
      "--lang",
      lang,
      ...packs.flatMap((pack) => ["-f", pack]),
      ...flags,
      "-o",
      path.join(outDir, file),
    ];
    const extractAsync = async (file: string, ...flags: string[]) => {
      await runSussOutputAsync(workDir, extractArgs(file, ...flags));
      return read(file);
    };
    /** The summary of the code that serves a path. */
    const route = (served: string): BehavioralSummary => {
      const summary = readSummaryFile(path.join(outDir, "summaries.json")).find(
        (one) => one.kind === "handler" && routeOf(one) === served,
      );
      if (summary === undefined) {
        throw new Error(`The summaries have no route ${served}.`);
      }
      return summary;
    };
    /** The page about the program, which quotes the source its cards are about. */
    const mapPageAsync = async () => {
      const page = path.join(outDir, "map.html");
      await runSussOutputAsync(workDir, ["map", "-o", page]);
      return fs.readFileSync(page, "utf8");
    };

    beforeAll(async () => {
      workDir = runDirectory(RUNS_DIR, `hidden-values-${lang}`);
      outDir = runDirectory(RUNS_DIR, `hidden-values-${lang}-out`);
      fs.cpSync(path.join(FIXTURES_DIR, lang), workDir, { recursive: true });
      await extractAsync("summaries.json");
    });

    afterAll(() => {
      removeRunDirectory(workDir);
      removeRunDirectory(outDir);
    });

    it("writes and prints <hidden> in place of every one of them", async () => {
      const file = path.join(outDir, "summaries.json");
      const summariesText = read("summaries.json");
      const cacheFiles = filesUnder(path.join(workDir, ".suss"));
      const readOnlyQueries: Array<{
        args: string[];
        expected?: number[];
      }> = [
        { args: ["inspect", file] },
        { args: ["check", "--dir", outDir, "--json"], expected: [0, 1, 3] },
        { args: ["check", "--dir", outDir], expected: [0, 1, 3] },
        ...questions.flatMap((question) => [
          { args: ["ask", question, "--dir", outDir] },
          { args: ["ask", question, "--dir", outDir, "--json"] },
        ]),
      ];

      const [queryOutputs, [mapOutput, mcp]] = await Promise.all([
        mapWithConcurrency(
          readOnlyQueries,
          QUERY_CONCURRENCY,
          ({ args, expected }) => runSussOutputAsync(workDir, args, expected),
        ),
        (async () => {
          const mapOutput = await mapPageAsync();
          const mcp = await askServer(workDir, [
            ...questions.map((question) => ({
              name: "suss_ask",
              arguments: { question },
            })),
            { name: "suss_check", arguments: {} },
            { name: "suss_boundaries", arguments: {} },
            { name: "suss_status", arguments: {} },
          ]);
          return [mapOutput, mcp] as const;
        })(),
      ]);

      const [inspectOut = "", checkJsonOut = "", checkOut = "", ...askOutputs] =
        queryOutputs;
      const surfaces = {
        summaries: [summariesText],
        cache: cacheFiles,
        inspect: [inspectOut],
        check: [checkJsonOut, checkOut],
        ask: askOutputs,
        map: [mapOutput],
        mcp,
      };

      for (const surface of quotedIn) {
        expect(surfaces[surface].join("\n"), surface).toContain("<hidden>");
      }
      expect(markersIn(surfaces)).toEqual(knownBugs(lang));
      // The markers in the SQL statements only count when the pack read them as queries.
      expect(summariesText).toMatch(/"container": ?"accounts"/);
      expect(summariesText).toContain("/services/T0/B0/<hidden>");
      // The TypeScript adapter doesn't write a value for an argument that's joined with a plus.
      const writesJoined = lang !== "typescript";
      expect(summariesText.includes('"v1:<hidden>"')).toBe(writesJoined);
    });

    it("hides them in what a strict run prints and in what the library returns", async () => {
      const [printed, returned] = await Promise.all([
        runSussOutputAsync(
          workDir,
          extractArgs("strict.json", "--gaps", "strict", "--no-cache"),
          [1],
        ),
        readProject({
          dir: workDir,
          lang,
          frameworks: [...packs],
          output: path.join(outDir, "returned.json"),
          noCache: true,
          quiet: true,
        }),
      ]);
      const surfaces = {
        printed: [printed],
        returned: [JSON.stringify(returned)],
      };
      expect(surfaces.printed[0]).toContain("<hidden>");
      expect(surfaces.returned[0]).toContain("<hidden>");
      expect(markersIn(surfaces)).toEqual({});
    });

    it("hides them in the documents suss drafts and in what it prints about a change", async () => {
      const after = path.join(outDir, "summaries.json");
      const before = path.join(outDir, "without-secrets-route.json");
      const everything = readSummaryFile(after);
      const rest = everything.filter((one) => routeOf(one) !== "/secrets");
      expect(rest.length).toBeLessThan(everything.length);
      writeSummaryFile(before, rest);
      const changes = path.join(outDir, "changes.yaml");
      fs.writeFileSync(
        changes,
        "changes:\n  - adds: GET /nothing\n    outcomes: [200]\n",
      );
      const intentCheck = [
        ...["intent", "check", changes],
        ...["--before", before, "--after", after],
      ];

      const drafts = path.join(outDir, "intent");
      const commands: Array<{ args: string[]; expected?: number[] }> = [
        { args: ["infer", "intent", "--from", after, "-o", drafts] },
        { args: ["inspect", "--diff", before, after] },
        { args: ["inspect", "--diff", before, after, "--json"] },
        { args: intentCheck, expected: [1] },
        { args: [...intentCheck, "--json"], expected: [1] },
      ];
      const [, diffText = "", diffJson = "", checkText = "", checkJson = ""] =
        await mapWithConcurrency(
          commands,
          QUERY_CONCURRENCY,
          ({ args, expected }) => runSussOutputAsync(workDir, args, expected),
        );

      const surfaces = {
        inferIntent: filesUnder(drafts),
        inspectDiff: [diffText, diffJson],
        intentCheck: [checkText, checkJson],
      };
      expect(surfaces.inferIntent.join("\n")).toContain("/secrets");
      expect(surfaces.inspectDiff.join("\n")).toContain("<hidden>");
      expect(surfaces.intentCheck.join("\n")).toContain("/secrets");
      expect(markersIn(surfaces)).toEqual({});
    });

    it("hides them in what a branch introduced and in the files init writes", async () => {
      const project = runDirectory(RUNS_DIR, `hidden-values-${lang}-branch`);
      try {
        fs.cpSync(path.join(FIXTURES_DIR, lang), project, { recursive: true });
        // Of a file with settings, init reads only which kind of database a URL is for.
        fs.writeFileSync(
          path.join(project, ".env"),
          "DATABASE_URL=postgres://app:EXAMPLE_MARKER_ENV_FILE@db/app\n",
        );
        const wholeFile = fs.readFileSync(path.join(project, edited), "utf8");
        fs.writeFileSync(path.join(project, edited), "");
        commitEverything(project);
        fs.writeFileSync(path.join(project, edited), wholeFile);

        const base = ["check", "--base", "HEAD"];
        const printed = await Promise.all([
          runSussOutputAsync(project, base, [0, 1, 3]),
          runSussOutputAsync(project, [...base, "--json"], [0, 1, 3]),
        ]);
        const init = [await runSussOutputAsync(project, ["init", "--write"])];
        const written = git(project, "ls-files", "--others", "-z")
          .split("\0")
          .filter((name) => name !== "");
        expect(written).toContain("suss.json");
        const files = written.map((name) =>
          fs.readFileSync(path.join(project, name), "utf8"),
        );
        expect(markersIn({ printed, init, files })).toEqual({});
      } finally {
        removeRunDirectory(project);
      }
    });

    it("says the same on a run from the cache, and after an edit", async () => {
      const first = read("summaries.json");
      expect(await extractAsync("copied.json")).toBe(first);
      expect(removeFinishedFiles(path.join(workDir, ".suss"))).toBeGreaterThan(
        0,
      );
      expect(await extractAsync("cached.json")).toBe(first);

      fs.appendFileSync(path.join(workDir, edited), comment);
      const elsewhere = path.join(outDir, "another-cache");
      const [partial, whole] = await Promise.all([
        extractAsync("partial.json"),
        extractAsync("whole.json", "--cache-dir", elsewhere),
      ]);
      expect(partial).toBe(whole);
      expect(
        markersIn({ cache: filesUnder(path.join(workDir, ".suss")) }),
      ).toEqual({});
    });

    it("leaves a route and a role with the same text as a password", () => {
      const summary = route("/admin");
      expect(literalsOf(responseProperty(summary, 200, "role"))).toEqual([
        "admin",
      ]);
      // suss doesn't read a constant in a Python or a Go body, so the type is unknown there.
      expect(responseProperty(summary, 200, "current")).toEqual({
        type: lang === "typescript" || lang === "ruby" ? "text" : "unknown",
      });
    });

    it("gives both sides the same path when only one read a part of it as a token", async () => {
      const callers = await runSussOutputAsync(workDir, [
        "ask",
        "what calls POST /hooks/Readable-Path-Part-1",
        "--dir",
        outDir,
      ]);
      expect(route("/hooks/Readable-Path-Part-1")).toBeDefined();
      expect(callers).toMatch(/call_?hook/i);
    });

    it("keeps messages, kinds and empty values readable", () => {
      const summary = route("/readable");
      const literals = (status: number, field: string) =>
        literalsOf(responseProperty(summary, status, field));
      expect(literals(400, "password")).toContain("Password is required");
      expect(literals(200, "type")).toContain("password");
      expect(literals(200, "tokenType")).toContain("Bearer");
      expect(literals(200, "password")).toContain("");
      expect(literals(200, "token")).toContain(null);
      expect(literals(200, "secret")).toContain(true);
      expect(literals(200, "grant_type")).toContain("refresh_token");

      const echoed = responseProperty(summary, 200, "echoed");
      expect(echoed?.type).toBe("record");
      expect(
        echoed?.type === "record" ? literalsOf(echoed.properties.password) : [],
      ).toEqual([]);
    });
  },
);

describe("what suss writes about the TypeScript program alone", () => {
  let workDir = "";

  beforeAll(() => {
    workDir = runDirectory(RUNS_DIR, "hidden-values-drafts");
    fs.cpSync(path.join(FIXTURES_DIR, "typescript"), workDir, {
      recursive: true,
    });
  });

  afterAll(() => {
    removeRunDirectory(workDir);
  });

  // A Python or a Ruby draft has the names of imports and classes and no arguments.
  it("hides them in the draft of a stub", async () => {
    const [printed, [answer = ""]] = await Promise.all([
      runSussOutputAsync(workDir, ["infer", "stub", "@acme/ledger", "-o", "-"]),
      askServer(workDir, [
        { name: "suss_stub_draft", arguments: { package: "@acme/ledger" } },
      ]),
    ]);
    for (const text of [printed, answer]) {
      expect(text).toContain("app");
      expect(text).toContain("https://app:<hidden>@");
    }
    expect(markersIn({ printed: [printed], mcp: [answer] })).toEqual({});
  });

  it("runs a route with the token it asks for, and hides the token in what it says", async () => {
    const written = path.join(workDir, "corroborated.json");
    const printed = await runSussOutputAsync(workDir, [
      ...["corroborate", "--experimental", "--dir", workDir],
      ...["-f", "express", "-o", written],
    ]);
    const guarded = readSummaryFile(written).find(
      (one) => routeOf(one) === "/guarded",
    );
    expect(
      guarded?.transitions.map(
        ({ confidence }) => confidence?.corroboration?.outcome,
      ),
    ).toEqual(["observed", "observed"]);
    const file = fs.readFileSync(written, "utf8");
    expect(markersIn({ printed: [printed], file: [file] })).toEqual({});
  });

  it("hides them in a report about suss and in the link to its form", async () => {
    const quoted = 'connect({ password: "EXAMPLE_MARKER_REPORT" })';
    const library = "postgres://app:EXAMPLE_MARKER_LIBRARY@db.example/app";
    const report = (facts: Record<string, unknown>) => ({
      name: "suss_feedback",
      arguments: facts,
    });
    const [printed, mcp] = await Promise.all([
      runSussOutputAsync(workDir, [
        ...["feedback", "support-request", "--json"],
        ...["--library", library],
      ]),
      askServer(workDir, [
        report({ kind: "crash", error: `It failed at ${quoted}` }),
        report({
          kind: "wrong-finding",
          finding: { kind: "deadConsumerBranch", description: quoted },
          what: `The code has ${quoted}`,
        }),
        report({ kind: "support-request", library, what: quoted }),
      ]),
    ]);
    for (const text of [printed, ...mcp]) {
      expect(text).toContain("<hidden>");
    }
    expect(markersIn({ printed: [printed], mcp })).toEqual({});
  });
});

describe("a Rust client that signs its requests", () => {
  let workDir = "";

  beforeAll(() => {
    workDir = runDirectory(RUNS_DIR, "hidden-values-rust");
    fs.cpSync(path.join(FIXTURES_DIR, "rust"), workDir, { recursive: true });
  });

  afterAll(() => {
    removeRunDirectory(workDir);
  });

  it("has <hidden> in place of each token, also in the calls a condition quotes", async () => {
    const written = path.join(workDir, "summaries.json");
    await runSussOutputAsync(workDir, [
      ...["extract", "--dir", workDir, "--lang", "rust"],
      ...["-f", "reqwest", "-o", written],
    ]);
    const summaries = fs.readFileSync(written, "utf8");
    expect(summaries).toContain('.bearer_auth(\\"<hidden>\\")');
    expect(summaries).toContain('.basic_auth(\\"app\\", Some(\\"<hidden>\\"))');
    expect(summaries).toContain('(\\"api_key\\", \\"<hidden>\\")');
    const surfaces = {
      summaries: [summaries],
      cache: filesUnder(path.join(workDir, ".suss")),
      inspect: [await runSussOutputAsync(workDir, ["inspect", written])],
    };
    expect(surfaces.cache.join("\n")).toContain("<hidden>");
    expect(markersIn(surfaces)).toEqual({});
  });
});

describe("contracts with passwords, tokens and keys in them", () => {
  let outDir = "";

  beforeAll(() => {
    outDir = runDirectory(RUNS_DIR, "hidden-values-contracts-out");
  });

  afterAll(() => {
    removeRunDirectory(outDir);
  });

  it.concurrent.each([
    ["cloudformation", "template.yaml", "readable-tokens-v1"],
    ["openapi", "openapi.yaml", "readable-kind"],
  ])("hides them in what %s declares", async (source, file, readable) => {
    const written = path.join(outDir, `${source}.json`);
    const spec = path.join(FIXTURES_DIR, "contracts", file);
    await runSussOutputAsync(outDir, [
      "contract",
      "--from",
      source,
      spec,
      "-o",
      written,
    ]);
    const summaries = fs.readFileSync(written, "utf8");
    const printed = await runSussOutputAsync(outDir, ["inspect", written]);

    expect(summaries).toContain(readable);
    expect(markersIn({ summaries: [summaries], inspect: [printed] })).toEqual(
      knownBugs(source),
    );
  });
});
