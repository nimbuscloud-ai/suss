import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  callbacks,
  constructedFrom,
  httpRequests,
  imported,
  pack,
  requestRecognizersOf,
} from "@suss/recognize";

import { fastapiTestPack } from "./__fixtures__/fastapiPattern.js";

// A run from source declines to cache, and the cached run here has to
// write an entry to disk and read it back.
vi.mock("./version.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./version.js")>();
  return {
    ...actual,
    adapterStamp: {
      ...actual.adapterStamp,
      declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
    },
  };
});

/** Reading a claimed lambda throws when it calls `confusing`, as a bug in suss would. */
vi.mock("./discovery.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./discovery.js")>();
  const effectsBesidesCalls: typeof actual.effectsBesidesCalls = (
    lambda,
    ...rest
  ) => {
    if (lambda.text.includes("confusing(")) {
      throw new TypeError("cannot read this lambda");
    }
    return actual.effectsBesidesCalls(lambda, ...rest);
  };
  return { ...actual, effectsBesidesCalls };
});

import { extractPythonProject } from "./project.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";
import type {
  CacheDiagnostic,
  DiscoveredSubUnit,
  ExtractionReport,
} from "@suss/extractor";
import type { PythonPack } from "./pack.js";

const LATER = callbacks({ client: constructedFrom("jobs", "Jobs") })
  .methods({
    later: { callback: [{ written: "callback", at: 0 }, { written: "block" }] },
  })
  .schedules({
    via: "asWritten",
    unread: { missing: "missing-callback", other: "non-literal-callback" },
  })
  .unitWhenInPlace({
    kind: "scheduled-callback",
    name: ["parent", "callee", "countPerCallee"],
  })
  .example("jobs.later(() => notify())");

const DECLARED = pack("declared-later", [LATER], {
  languages: ["typescript", "python", "ruby"],
  recognizedAs: "@suss/declared-test",
});

const LATER_PACK: PythonPack = {
  name: "declared",
  protocol: "in-process",
  discovery: [],
  invocationRecognizers: DECLARED.invocationRecognizers ?? [],
  accessRecognizers: DECLARED.accessRecognizers ?? [],
  ...(DECLARED.subUnits === undefined ? {} : { subUnits: DECLARED.subUnits }),
};

const HEADER = ["from jobs import Jobs", "", "jobs = Jobs()", "", ""];

/** A library like requests, whose module's `get` sends a GET to its first argument. */
const HTTP_GET = requestRecognizersOf([
  httpRequests({
    client: imported({ from: ["httpclient"], named: ["*", "get"] }),
  }).methods({ get: { sends: "GET", url: { at: 0, keyword: "url" } } }),
]);

/** What a claim is when it is internal code of the function it is written in. */
const REACHABLE = {
  transport: "in-process",
  semantics: { name: "function-call" },
  recognition: "reachable",
};

function sourceOf(...lines: string[]): string {
  return [...HEADER, ...lines, ""].join("\n");
}

const IN_PLACE = sourceOf("def enqueue():", "    jobs.later(lambda: notify())");

let root: string;

beforeAll(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-py-sub-units-")),
  );
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

interface Project {
  readonly dir: string;
  /** Each package's `__init__.py`, the `store` package's first. */
  readonly files: readonly string[];
  readonly packages: readonly string[];
}

/** A project whose `store` package is `source`, with more packages beside it, each one a declared module. */
function projectOf(
  source: string,
  more: Readonly<Record<string, string>> = {},
): Project {
  const dir = fs.mkdtempSync(path.join(root, "case-"));
  const packages = Object.entries({ store: source, ...more });
  const files = packages.map(([name, text]) => {
    fs.mkdirSync(path.join(dir, name));
    const file = path.join(dir, `${name}/__init__.py`);
    fs.writeFileSync(file, text);
    return file;
  });
  return { dir, files, packages: packages.map(([name]) => name) };
}

async function extracted(
  project: Project,
  options: {
    packs?: PythonPack[];
    cacheDir?: string | null;
    onCacheDiagnostic?: (diagnostic: CacheDiagnostic) => void;
    onExtractionReport?: (report: ExtractionReport) => void;
  } = {},
): Promise<BehavioralSummary[]> {
  const { dir, files } = project;
  const { summaries } = await extractPythonProject({
    files: [...files],
    roots: [dir],
    packs: options.packs ?? [LATER_PACK],
    modules: project.packages.map((name) => ({
      name,
      root: path.join(dir, name),
    })),
    workspaceRoot: dir,
    cacheDir: options.cacheDir ?? null,
    ...(options.onCacheDiagnostic === undefined
      ? {}
      : { onCacheDiagnostic: options.onCacheDiagnostic }),
    ...(options.onExtractionReport === undefined
      ? {}
      : { onExtractionReport: options.onExtractionReport }),
  });
  return summaries;
}

async function summariesOf(
  source: string,
  packs?: PythonPack[],
): Promise<BehavioralSummary[]> {
  return extracted(projectOf(source), packs === undefined ? {} : { packs });
}

function named(
  summaries: readonly BehavioralSummary[],
  name: string,
): BehavioralSummary {
  const found = summaries.find((summary) => summary.identity.name === name);
  if (found === undefined) {
    throw new Error(
      `no summary named ${name} among ${summaries.map((one) => one.identity.name).join(", ")}`,
    );
  }
  return found;
}

function effectsOf(summary: BehavioralSummary): Effect[] {
  return summary.transitions.flatMap((transition) => transition.effects);
}

function calleesOf(summary: BehavioralSummary): string[] {
  return effectsOf(summary).flatMap((effect) =>
    effect.type === "invocation" ? [effect.callee] : [],
  );
}

function schedulesOf(summary: BehavioralSummary): Effect[] {
  return effectsOf(summary).filter(
    (effect) =>
      effect.type === "interaction" && effect.interaction.class === "schedule",
  );
}

/** Each interaction a summary records, as its class and what it was called on. */
function interactionsOf(summary: BehavioralSummary): string[] {
  return effectsOf(summary).flatMap((effect) =>
    effect.type === "interaction"
      ? [`${effect.interaction.class} ${effect.callee ?? ""}`]
      : [],
  );
}

/**
 * The declared callback beside a job queue and an HTTP client, written
 * inline the way a pack writes them.
 */
const BESIDE_JOBS_AND_REQUESTS: PythonPack = {
  ...LATER_PACK,
  jobQueues: [
    {
      messageBus: "celery",
      module: "celery",
      taskDecorators: ["shared_task"],
      nameKeyword: "name",
      queueKeyword: "queue",
      defaultName: "modulePath",
      enqueueMethods: [{ method: "delay", arguments: { type: "spread" } }],
      apps: ["Celery"],
    },
  ],
  requestRecognizers: HTTP_GET,
};

/** A callback that reads the environment, prints, enqueues a task and makes a request. */
const BUSY_CALLBACK = [
  "import os",
  "import httpclient",
  "from celery import shared_task",
  ...HEADER,
  "@shared_task",
  "def send():",
  "    return 1",
  "",
  "",
  "def enqueue():",
  '    jobs.later(lambda: (os.environ["API_URL"], print("sent"), send.delay(), httpclient.get("/orders")))',
  "",
].join("\n");

describe("a lambda a declared pack claims", () => {
  it("records the schedule on the parent and gives the lambda a summary of its own", async () => {
    const summaries = await summariesOf(IN_PLACE);
    const parent = named(summaries, "enqueue");
    const claimed = named(summaries, `${parent.identity.name}.jobs.later#0`);

    expect(schedulesOf(parent)).toEqual([
      expect.objectContaining({
        callee: "jobs.later",
        interaction: {
          class: "schedule",
          via: "jobs.later",
          callbackRef: { type: "literal" },
          hasDelay: false,
        },
      }),
    ]);
    expect(claimed.kind).toBe("scheduled-callback");
    expect(claimed.inputs).toEqual([]);
    expect(claimed.transitions.map((one) => one.output.type)).toEqual([
      "return",
    ]);
    expect(calleesOf(claimed)).toEqual(["notify"]);
    expect(calleesOf(parent)).toEqual(["jobs.later"]);
  });

  it("is internal code under an export, not a caller of it", async () => {
    const summaries = await summariesOf(IN_PLACE);

    expect(
      named(summaries, "enqueue").identity.boundaryBinding?.semantics,
    ).toEqual({
      name: "function-call",
      module: "store",
      exportName: "enqueue",
    });
    expect(
      named(summaries, "enqueue.jobs.later#0").identity.boundaryBinding,
    ).toEqual(REACHABLE);
  });

  it("is internal code under a route, not a client of it", async () => {
    const summaries = await summariesOf(
      [
        "from fastapi import FastAPI",
        ...HEADER,
        "app = FastAPI()",
        "",
        "",
        '@app.get("/later")',
        "def later():",
        "    jobs.later(lambda: notify())",
        "    return {}",
        "",
      ].join("\n"),
      [fastapiTestPack(), LATER_PACK],
    );
    const route = summaries.find((summary) => summary.kind === "handler");

    expect(route?.identity.boundaryBinding?.semantics).toMatchObject({
      name: "rest",
      method: "GET",
      path: "/later",
    });
    expect(
      named(summaries, `${route?.identity.name}.jobs.later#0`).identity
        .boundaryBinding,
    ).toEqual(REACHABLE);
  });

  it("is internal code under a parent that calls out", async () => {
    const caller: PythonPack = {
      ...LATER_PACK,
      requestRecognizers: HTTP_GET,
    };
    const {
      dir,
      files: [file = ""],
    } = projectOf(
      [
        "import httpclient",
        ...HEADER,
        "def fetch_orders():",
        '    httpclient.get("/orders")',
        "    jobs.later(lambda: notify())",
        "",
      ].join("\n"),
    );
    const { summaries } = await extractPythonProject({
      files: [file],
      roots: [dir],
      packs: [caller],
      workspaceRoot: dir,
      cacheDir: null,
    });

    expect(named(summaries, "fetch_orders").kind).toBe("client");
    expect(
      named(summaries, "fetch_orders.jobs.later#0").identity.boundaryBinding,
    ).toEqual(REACHABLE);
  });

  it("skips the file when suss throws an error on its lambda, and reads the others", async () => {
    const { dir, files, packages } = projectOf(
      sourceOf("def enqueue():", "    jobs.later(lambda: confusing())"),
      { other: IN_PLACE },
    );

    const { summaries, unread } = await extractPythonProject({
      files: [...files],
      roots: [dir],
      packs: [LATER_PACK],
      modules: packages.map((name) => ({ name, root: path.join(dir, name) })),
      workspaceRoot: dir,
      cacheDir: null,
      skipFailedFiles: true,
    });

    expect(unread.filesSkipped).toEqual([
      { file: files[0], cause: "threw", message: "cannot read this lambda" },
    ]);
    expect(
      summaries.map(({ location, identity }) => [location.file, identity.name]),
    ).toEqual([
      ["other/__init__.py", "enqueue"],
      ["other/__init__.py", "enqueue.jobs.later#0"],
    ]);
  });

  it("records a function passed by name and makes no summary for it", async () => {
    const summaries = await summariesOf(
      sourceOf("def enqueue():", "    jobs.later(notify)"),
    );
    const parent = named(summaries, "enqueue");

    expect(schedulesOf(parent)).toEqual([
      expect.objectContaining({
        interaction: expect.objectContaining({
          callbackRef: { type: "identifier", name: "notify" },
        }),
      }),
    ]);
    expect(
      summaries.filter((one) => one.kind === "scheduled-callback"),
    ).toEqual([]);
  });

  it("gives a claim written inside another claim to the outer parent", async () => {
    const summaries = await summariesOf(
      sourceOf(
        "def enqueue():",
        "    jobs.later(lambda: jobs.later(lambda: notify()))",
      ),
    );
    const parent = named(summaries, "enqueue");
    const outer = named(summaries, "enqueue.jobs.later#0");
    const inner = named(summaries, "enqueue.jobs.later#1");

    expect(calleesOf(parent)).toEqual(["jobs.later"]);
    expect(schedulesOf(parent)).toHaveLength(1);
    expect(calleesOf(outer)).toEqual(["jobs.later"]);
    expect(schedulesOf(outer)).toHaveLength(1);
    expect(calleesOf(inner)).toEqual(["notify"]);
  });

  it("claims in a function the call walk reached", async () => {
    const summaries = await summariesOf(
      sourceOf(
        "def _schedule():",
        "    jobs.later(lambda: notify())",
        "",
        "",
        "def enqueue():",
        "    _schedule()",
      ),
    );
    const reached = named(summaries, "_schedule");
    const claimed = named(summaries, "_schedule.jobs.later#0");

    expect(reached.identity.boundaryBinding?.recognition).toBe("reachable");
    expect(calleesOf(reached)).toEqual(["jobs.later"]);
    expect(calleesOf(claimed)).toEqual(["notify"]);
  });

  it("leaves the lambda in its parent when no pack claims it", async () => {
    const { subUnits: _subUnits, ...withoutHook } = LATER_PACK;
    const summaries = await summariesOf(IN_PLACE, [withoutHook]);

    expect(calleesOf(named(summaries, "enqueue"))).toEqual([
      "notify",
      "jobs.later",
    ]);
    expect(
      summaries.filter((one) => one.kind === "scheduled-callback"),
    ).toEqual([]);
  });

  it("keeps the first claim of a lambda two hooks claim, with what its hook adds", async () => {
    const tagged: PythonPack = {
      name: "tagged",
      protocol: "in-process",
      discovery: [],
      subUnits: (parent, ctx) =>
        (DECLARED.subUnits?.(parent, ctx) ?? []).map(
          (one): DiscoveredSubUnit => ({
            ...one,
            name: `${one.name}.tagged`,
            metadata: { tagged: true },
          }),
        ),
    };
    const summaries = await summariesOf(IN_PLACE, [tagged, LATER_PACK]);
    const claimed = summaries.filter(
      (one) => one.kind === "scheduled-callback",
    );

    expect(claimed.map((one) => one.identity.name)).toEqual([
      "enqueue.jobs.later#0.tagged",
    ]);
    expect(claimed[0]?.metadata).toEqual(
      expect.objectContaining({ tagged: true }),
    );
  });
});

describe("what a claimed lambda does besides calling", () => {
  it("goes on the claim and not on its parent", async () => {
    const summaries = await summariesOf(BUSY_CALLBACK, [
      BESIDE_JOBS_AND_REQUESTS,
    ]);
    const parent = summaries.find(
      (one) => one.identity.name === "enqueue" && one.kind === "library",
    );
    const claims = summaries.filter((one) => one.kind === "scheduled-callback");

    expect(interactionsOf(parent ?? named(summaries, "enqueue"))).toEqual([
      "schedule jobs.later",
    ]);
    expect(claims.map((one) => one.identity.name)).toEqual([
      "enqueue.jobs.later#0",
    ]);
    expect(interactionsOf(claims[0] ?? parent ?? summaries[0]!)).toEqual([
      'config-read os.environ["API_URL"]',
      "stream-write print",
      "message-send send.delay",
    ]);
  });

  it("makes the lambda the client of a request it makes, under the claim's name", async () => {
    const summaries = await summariesOf(BUSY_CALLBACK, [
      BESIDE_JOBS_AND_REQUESTS,
    ]);
    const clients = summaries.filter((one) => one.kind === "client");

    expect(
      clients.map((one) => [
        one.identity.name,
        one.identity.boundaryBinding?.semantics,
        one.location.range.start,
      ]),
    ).toEqual([
      [
        "enqueue.jobs.later#0",
        expect.objectContaining({
          name: "rest",
          method: "GET",
          path: "/orders",
        }),
        named(summaries, "enqueue.jobs.later#0").location.range.start,
      ],
    ]);
    expect(calleesOf(clients[0] ?? summaries[0]!)).toContain("httpclient.get");
  });
});

describe("a pack whose subUnits hook throws", () => {
  it("claims nothing, goes on the pack's tally, and the run goes on", async () => {
    const breaks: PythonPack = {
      name: "breaks",
      protocol: "in-process",
      discovery: [],
      subUnits: () => {
        throw new Error("cannot claim what I was handed");
      },
    };
    const project = projectOf(IN_PLACE);
    const reports: ExtractionReport[] = [];
    const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    let summaries: BehavioralSummary[];
    try {
      summaries = await extracted(project, {
        packs: [breaks],
        onExtractionReport: (report) => reports.push(report),
      });
    } finally {
      noise.mockRestore();
    }

    expect(calleesOf(named(summaries, "enqueue"))).toEqual([
      "notify",
      "jobs.later",
    ]);
    expect(
      reports[0]?.packs.find((funnel) => funnel.pack === "breaks")?.failures,
    ).toEqual([
      {
        hook: "subUnits",
        file: project.files[0],
        message: "cannot claim what I was handed",
      },
    ]);
  });
});

describe("a cached run with a pack that claims lambdas", () => {
  it("gives what a run without the cache gives, before and after an edit to another file", async () => {
    const project = projectOf(IN_PLACE, {
      other: sourceOf("def remind():", "    ping()"),
    });
    const cacheDir = path.join(project.dir, ".suss-cache");
    const diagnostics: CacheDiagnostic[] = [];
    const cached = async () =>
      JSON.stringify(
        await extracted(project, {
          cacheDir,
          onCacheDiagnostic: (one) => diagnostics.push(one),
        }),
      );
    const cold = async () => JSON.stringify(await extracted(project));

    expect(await cached()).toBe(await cold());
    expect(await cached()).toBe(await cold());
    fs.writeFileSync(
      project.files[1] ?? "",
      sourceOf("def remind():", "    jobs.later(lambda: ping())"),
    );
    const edited = await cached();

    expect(edited).toBe(await cold());
    expect(edited).toContain("enqueue.jobs.later#0");
    expect(edited).toContain("remind.jobs.later#0");
    expect(diagnostics.map((one) => one.kind)).toEqual(["miss", "hit", "miss"]);
    expect(diagnostics[2]?.missReason).toBe("files-changed");
  });
});
