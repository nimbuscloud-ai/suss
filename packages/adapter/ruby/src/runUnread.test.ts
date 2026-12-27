/**
 * What a run could not read comes back from every run: one that reads
 * every file, one the cache serves whole, and one that reads only what
 * changed, which says what a full run would. A run from source declines
 * to cache, so `./version.js` is mocked here to let a cache directory
 * through.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

/** One step of a run that throws on each file with a call to `confusing`, as a bug in suss would. */
const bug = vi.hoisted(() => {
  const textOf = (arg: unknown): string =>
    typeof arg === "string"
      ? arg
      : ((arg as { text?: string } | undefined)?.text ?? "");
  const state = { in: "" };
  return {
    state,
    couldBeIn<M extends object>(actual: M, name: keyof M & string): M {
      const work = actual[name] as (...args: unknown[]) => unknown;
      const throwing = (...args: unknown[]): unknown => {
        const isIt = args.some((arg) => textOf(arg).includes("confusing("));
        if (state.in === name && isIt) {
          throw new TypeError("cannot read this file\nand more");
        }
        return work(...args);
      };
      return { ...actual, [name]: throwing };
    },
  };
});

vi.mock("./parser.js", async (importOriginal) =>
  bug.couldBeIn(
    await importOriginal<typeof import("./parser.js")>(),
    "parseRuby",
  ),
);
vi.mock("./facts/values.js", async (importOriginal) =>
  bug.couldBeIn(
    await importOriginal<typeof import("./facts/values.js")>(),
    "emitValueFacts",
  ),
);
vi.mock("./facts.js", async (importOriginal) =>
  bug.couldBeIn(
    await importOriginal<typeof import("./facts.js")>(),
    "emitRequireFacts",
  ),
);
vi.mock("./discovery.js", async (importOriginal) =>
  bug.couldBeIn(
    await importOriginal<typeof import("./discovery.js")>(),
    "discoverUnits",
  ),
);
vi.mock("./stdlib/dispatch.js", async (importOriginal) =>
  bug.couldBeIn(
    await importOriginal<typeof import("./stdlib/dispatch.js")>(),
    "stdlibReads",
  ),
);
vi.mock("./reach/resolveCallee.js", async (importOriginal) =>
  bug.couldBeIn(
    await importOriginal<typeof import("./reach/resolveCallee.js")>(),
    "resolveCallee",
  ),
);
vi.mock("./flags.js", async (importOriginal) =>
  bug.couldBeIn(
    await importOriginal<typeof import("./flags.js")>(),
    "optionParserFlagReads",
  ),
);
vi.mock("./exits.js", async (importOriginal) =>
  bug.couldBeIn(
    await importOriginal<typeof import("./exits.js")>(),
    "exitSites",
  ),
);

import { railsTestPack } from "./__fixtures__/railsControllerPattern.js";
import { extractRubyProject } from "./project.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";
import type {
  CacheDiagnostic,
  RunUnread,
  UnreadFunction,
} from "@suss/extractor";
import type { RubyPack } from "./pack.js";

const FILES = {
  "orders.rb":
    "def handler(event:, context:)\n  total(event)\nend\n\ndef total(event)\n  event\nend\n",
  "reports.rb":
    "def handler(event:, context:)\n  unreadable(event)\nend\n\ndef unreadable(event)\n  event\nend\n",
  "shared.rb": "",
};

let root: string;
let cacheDir: string;

const at = (name: string): string => path.join(root, name);

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "suss-rb-un-")));
  cacheDir = path.join(root, ".suss", "cache");
  for (const [name, text] of Object.entries(FILES)) {
    fs.writeFileSync(at(name), text);
  }
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** Makes each file's `handler` a unit, so the run has something to walk. */
const ENTRIES: RubyPack = {
  name: "entries",
  protocol: "http",
  discovery: [],
  declaredDiscovery: [
    {
      kind: "handler",
      match: {
        type: "manifest",
        entries: (file) => [
          {
            path: ["handler"],
            units: [{ kind: "handler", name: path.basename(file, ".rb") }],
          },
        ],
      },
    },
  ],
};

/** Whether the hook throws, so a test can fix it without editing a file. */
let broken = true;

function throwsOnUnreadable(node: unknown): null {
  const call = node as { text: string };
  if (broken && call.text.startsWith("unreadable")) {
    throw new Error("cannot read this call");
  }
  return null;
}

const BREAKS: RubyPack = {
  name: "breaks",
  protocol: "in-process",
  discovery: [],
  invocationRecognizers: [throwsOnUnreadable],
};

const failures = (name = "reports.rb") => [
  {
    pack: "breaks",
    hook: "invocationRecognizers",
    file: at(name),
    line: 2,
    message: "cannot read this call",
  },
];

interface Run {
  summaries: BehavioralSummary[];
  unread: RunUnread;
  kind: CacheDiagnostic["kind"];
  /** How many files a partial run read again. */
  readAgain: number | undefined;
}

/** Whether a run goes on without a file suss throws an error on, as the CLI asks. */
let skipFailedFiles = false;

async function run(
  packs: RubyPack[] = [ENTRIES, BREAKS],
  cache: string | null = cacheDir,
): Promise<Run> {
  const diagnostics: CacheDiagnostic[] = [];
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const { summaries, unread } = await extractRubyProject({
      files: fs
        .readdirSync(root)
        .filter((name) => name.endsWith(".rb"))
        .sort()
        .map(at),
      packs,
      projectRoot: root,
      workspaceRoot: root,
      cacheDir: cache,
      skipFailedFiles,
      onCacheDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    return {
      summaries,
      unread,
      kind: diagnostics.at(-1)?.kind ?? "miss",
      readAgain: diagnostics.at(-1)?.partial?.rootsReextracted,
    };
  } finally {
    noise.mockRestore();
  }
}

function edit(name: string, text: string): void {
  fs.writeFileSync(at(name), text);
}

/** A run over the cache after an edit, checked against a run that reads every file. */
async function rerun(packs?: RubyPack[]): Promise<Run> {
  const cached = await run(packs);
  const full = await run(packs, null);
  expect(cached.unread).toEqual(full.unread);
  expect(cached.summaries).toEqual(full.summaries);
  return cached;
}

async function partialRun(packs?: RubyPack[]): Promise<Run> {
  const partial = await rerun(packs);
  expect(partial.kind).toBe("partial");
  return partial;
}

/** What a hook makes of a call it can read, which the summary then shows. */
const readEffect = (name: string): Effect => ({
  type: "interaction",
  binding: {
    transport: "process-env",
    semantics: {
      name: "runtime-config",
      deploymentTarget: "container",
      instanceName: "probe",
    },
    recognition: "breaks",
  },
  callee: name,
  interaction: { class: "config-read", name, defaulted: false },
});

const WITH_MORE = `${FILES["orders.rb"]}\ndef more\n  2\nend\n`;

describe("a Ruby pack hook that throws on one file", () => {
  beforeEach(() => {
    broken = true;
  });

  it("is reported again by a run the cache serves whole", async () => {
    expect((await run()).unread.failures).toEqual(failures());

    const second = await run();

    expect(second.kind).toBe("hit");
    expect(second.unread.failures).toEqual(failures());
  });

  it("is reported again after a file is written with the same content", async () => {
    await run();
    await new Promise((done) => setTimeout(done, 20));
    edit("orders.rb", FILES["orders.rb"]);

    const second = await run();

    expect(second.kind).toBe("hit");
    expect(second.unread.failures).toEqual(failures());
  });

  it("is reported by a partial run the way a full run reports it", async () => {
    await run();
    edit("orders.rb", WITH_MORE);

    const partial = await partialRun();

    expect(partial.unread.failures).toEqual(failures());
  });

  it("is dropped by a partial run once the hook reads the file it threw on", async () => {
    await run();
    broken = false;
    edit("orders.rb", WITH_MORE);

    const partial = await partialRun();

    expect(partial.unread.failures).toEqual([]);
  });

  it("leaves a partial run with a full run's list after an edit that fixes the throw", async () => {
    await run();
    edit("reports.rb", FILES["orders.rb"]);

    const partial = await partialRun();

    expect(partial.unread.failures).toEqual([]);
  });

  it("leaves a partial run with a full run's list after an edit that fixes one throw of two", async () => {
    edit("orders.rb", FILES["reports.rb"]);
    expect((await run()).unread.failures).toEqual([
      ...failures("orders.rb"),
      ...failures("reports.rb"),
    ]);
    edit("orders.rb", FILES["orders.rb"]);

    const partial = await partialRun();

    expect(partial.unread.failures).toEqual(failures("reports.rb"));
    // The list a hit gives back is the one the partial run stored.
    const hit = await run();
    expect(hit.kind).toBe("hit");
    expect(hit.unread).toEqual(partial.unread);
  });

  it("is reported when a file reaches it through a call into another file", async () => {
    edit(
      "orders.rb",
      "def handler(event:, context:)\n  Reports.total(event)\nend\n",
    );
    edit(
      "reports.rb",
      "class Reports\n  def self.total(event) = unreadable(event)\n\n  def self.unreadable(event)\n    event\n  end\nend\n",
    );
    edit("shared.rb", "UNRELATED = 1\n");
    expect((await run()).unread.failures).toEqual(failures("reports.rb"));
    edit("shared.rb", "UNRELATED = 2\n");

    const partial = await partialRun();

    expect(partial.unread.failures).toEqual(failures("reports.rb"));
  });
});

/** One throw that several files' records are made from. */
interface SharedThrow {
  files: Record<string, string>;
  /** The first file to ask for what the hook threw in. */
  first: string;
  /** The file with the text the hook throws on, and the text it reads. */
  thrower: string;
  unreadable: string;
  readable: string;
  /** The whole of another file the hook throws on. */
  elsewhere: string;
}

const handlerReturning = (value: string): string =>
  `def handler(event:, context:)\n  ${value}\nend\n`;

const SHARED_THROWS: Record<string, SharedThrow> = {
  "a method two handlers reach": {
    files: {
      "shared.rb":
        "class Shared\n  def self.call(x)\n    Deep.call(x)\n  end\nend\n",
      "deep.rb":
        "class Deep\n  def self.call(x)\n    unreadable(x)\n  end\nend\n",
      "a1.rb": handlerReturning("Shared.call(event)"),
      "a2.rb": handlerReturning("Deep.call(event)"),
    },
    first: "a1.rb",
    thrower: "deep.rb",
    unreadable: "unreadable(x)",
    readable: "readable(x)",
    elsewhere: handlerReturning("unreadable(event)"),
  },
  "a method two classes inherit": {
    files: {
      "base.rb":
        "class Base\n  def run\n    unreadable(1)\n    step\n  end\n\n  def step\n    1\n  end\nend\n",
      "a1.rb": `class One < Base\n  def step\n    2\n  end\nend\n\n${handlerReturning("One.new.run")}`,
      "a2.rb": `class Two < Base\n  def step\n    3\n  end\nend\n\n${handlerReturning("Two.new.run")}`,
    },
    first: "a1.rb",
    thrower: "base.rb",
    unreadable: "unreadable(1)",
    readable: "readable(1)",
    elsewhere: handlerReturning("unreadable(event)"),
  },
  "a request two handlers reach": {
    files: {
      "calls.rb":
        "class Calls\n  def self.call(x)\n    unsendable(x)\n  end\nend\n",
      "a1.rb": handlerReturning("Calls.call(event)"),
      "a2.rb": handlerReturning("[Calls.call(event)]"),
    },
    first: "a1.rb",
    thrower: "calls.rb",
    unreadable: "unsendable(x)",
    readable: "sendable(x)",
    elsewhere: handlerReturning("unsendable(event)"),
  },
  "the discovery of a file two others call": {
    files: {
      "found.rb":
        "# undiscoverable\nclass Found\n  def self.call(x)\n    x\n  end\nend\n",
      "a1.rb": handlerReturning("Found.call(event)"),
      "a2.rb": handlerReturning("[Found.call(event)]"),
    },
    first: "a1.rb",
    thrower: "found.rb",
    unreadable: "# undiscoverable",
    readable: "# discoverable",
    elsewhere: `# undiscoverable\n${handlerReturning("1")}`,
  },
  "the routes of an action two controllers inherit": {
    files: {
      "application_controller.rb":
        "class ApplicationController < ActionController::Base\n  def unroutable\n    render json: 1\n  end\nend\n",
      "a1_controller.rb":
        "class A1Controller < ApplicationController\n  def index\n    render json: 1\n  end\nend\n",
      "a2_controller.rb":
        "class A2Controller < ApplicationController\n  def index\n    render json: 2\n  end\nend\n",
    },
    first: "a1_controller.rb",
    thrower: "application_controller.rb",
    unreadable: "def unroutable",
    readable: "def routable",
    elsewhere:
      "class OtherController < ApplicationController\n  def unroutable\n    render json: 3\n  end\nend\n",
  },
  "the sub-units of a method two handlers reach": {
    files: {
      "claimed.rb":
        "class Claimed\n  def self.call(x)\n    unclaimable(x)\n  end\nend\n",
      "a1.rb": handlerReturning("Claimed.call(event)"),
      "a2.rb": handlerReturning("[Claimed.call(event)]"),
    },
    first: "a1.rb",
    thrower: "claimed.rb",
    unreadable: "unclaimable(x)",
    readable: "claimable(x)",
    elsewhere: handlerReturning("unclaimable(event)"),
  },
};

function testSharedThrow(shared: SharedThrow): void {
  const throwsOn = (word: string, text: string): void => {
    if (broken && text.includes(word)) {
      throw new Error("cannot read this");
    }
  };
  const packsOf = (): RubyPack[] => [
    {
      name: "entries",
      protocol: "http",
      discovery: [],
      declaredDiscovery: [
        {
          kind: "handler",
          match: {
            type: "manifest",
            entries: (file) => {
              throwsOn("undiscoverable", fs.readFileSync(file, "utf8"));
              return [
                {
                  path: ["handler"],
                  units: [
                    { kind: "handler", name: path.basename(file, ".rb") },
                  ],
                },
              ];
            },
          },
        },
      ],
    },
    railsTestPack({
      root,
      routesFor: (_controller, action) => {
        throwsOn("unroutable", action);
        return [{ method: "GET", path: `/${action}` }];
      },
    }),
    {
      name: "breaks",
      protocol: "in-process",
      discovery: [],
      invocationRecognizers: [
        (node) => {
          const { text } = node as { text: string };
          throwsOn("unreadable(", text);
          return text.startsWith("readable(") ? [readEffect(text)] : null;
        },
      ],
    },
    {
      name: "requests",
      protocol: "http",
      discovery: [],
      requestRecognizers: [
        Object.assign(
          (call: unknown) => {
            throwsOn("unsendable(", (call as { text: string }).text);
            return null;
          },
          {
            entries: [],
            response: {
              body: ["data"],
              failureDelivery: "response" as const,
              redirectDelivery: "followed" as const,
            },
          },
        ),
      ],
    },
    // A run whose packs claim sub-units keeps only its whole result, so
    // only the files that need the claims get a pack that makes them.
    ...(claims ? [CLAIMS] : []),
  ];
  const claims = shared.unreadable === "unclaimable(x)";
  const CLAIMS: RubyPack = {
    name: "claims",
    protocol: "in-process",
    discovery: [],
    subUnits: (parent) => {
      throwsOn("unclaimable(", (parent.func as { text: string }).text);
      return [];
    },
  };
  const next = (): Promise<Run> =>
    claims ? rerun(packsOf()) : partialRun(packsOf());

  const touch = (name: string): void =>
    fs.appendFileSync(at(name), "# edited\n");
  const rewrite = (name: string, from: string, to: string): void => {
    const text = fs.readFileSync(at(name), "utf8");
    expect(text).toContain(from);
    edit(name, text.replace(from, to));
  };

  beforeEach(() => {
    broken = true;
    for (const name of Object.keys(FILES)) {
      fs.rmSync(at(name));
    }

    const others = {
      "other.rb": handlerReturning("1"),
      "unrelated.rb": handlerReturning("1"),
    };
    for (const [name, text] of Object.entries({ ...shared.files, ...others })) {
      edit(name, text);
    }
  });

  const STEPS: Record<string, () => void> = {
    "something else is edited": () => touch("unrelated.rb"),
    "the first file to ask is edited": () => touch(shared.first),
    "the first file to ask is removed": () => fs.rmSync(at(shared.first)),
    "the file it threw on is edited": () => touch(shared.thrower),
    "an edit fixes the throw": () =>
      rewrite(shared.thrower, shared.unreadable, shared.readable),
    "the hook reads it now": () => {
      broken = false;
      touch("unrelated.rb");
    },
    "it throws in another file as well": () =>
      edit("other.rb", shared.elsewhere),
  };
  const FIXES = new Set(["an edit fixes the throw", "the hook reads it now"]);

  for (const [step, take] of Object.entries(STEPS)) {
    it(`gives the next run what a full run gives when ${step}`, async () => {
      const cold = await run(packsOf());
      expect(cold.unread.failures).not.toEqual([]);

      take();
      const second = await next();

      expect(second.unread.failures.length > 0).toBe(!FIXES.has(step));
      // The records that run wrote are the next one's to reuse.
      touch("unrelated.rb");
      await next();
    });
  }

  it("gives the next run what a full run gives when an edit makes it throw", async () => {
    rewrite(shared.thrower, shared.unreadable, shared.readable);
    await run(packsOf());
    rewrite(shared.thrower, shared.readable, shared.unreadable);

    const second = await next();

    expect(second.unread.failures).not.toEqual([]);
    touch("unrelated.rb");
    await next();
  });
}

for (const [what, shared] of Object.entries(SHARED_THROWS)) {
  describe(`a Ruby hook that throws in ${what}`, () => testSharedThrow(shared));
}

describe("a partial Ruby run after a hook threw in one method of a file", () => {
  it("walks that method again and replays every file but the edited one", async () => {
    broken = true;
    edit(
      "shared.rb",
      "class Shared\n  def self.one = unreadable(1)\n\n  def self.two\n    2\n  end\nend\n",
    );
    edit("orders.rb", handlerReturning("Shared.one"));
    edit("reports.rb", handlerReturning("Shared.two"));
    edit("other.rb", handlerReturning("1"));
    await run();
    edit("other.rb", handlerReturning("2"));

    const partial = await partialRun();

    expect(partial.unread.failures).toEqual(failures("shared.rb"));
    expect(partial.readAgain).toBe(1);
  });
});

const CONFUSING =
  "def handler(event:, context:)\n  Reports.total(event)\nend\n\nclass Reports\n  def self.total(event)\n    confusing(event)\n  end\n\n  def self.confusing(event)\n    event\n  end\nend\n";
const READABLE = CONFUSING.replaceAll("confusing", "readable");

/** Files that reach the one suss throws on, and one that has nothing to do with it. */
const AROUND_IT = {
  "orders.rb": handlerReturning("Shared.base(event)"),
  "shared.rb":
    "class Shared\n  def self.base(event)\n    Reports.total(event)\n  end\nend\n",
  "unrelated.rb": handlerReturning("1"),
};

/** The function that throws, for each step of a run that reads one file at a time. */
const STEPS_THAT_THROW: Record<string, string> = {
  "it is parsed": "parseRuby",
  "its facts are stated": "emitValueFacts",
  "its requires are stated": "emitRequireFacts",
  "its units are found": "discoverUnits",
  "its reads at load time are listed": "stdlibReads",
  "a call in it is followed": "resolveCallee",
  "a method in it gets a summary of its own": "optionParserFlagReads",
  "its exits are listed": "exitSites",
};

describe.each(Object.entries(STEPS_THAT_THROW))(
  "a Ruby file suss throws an error on while %s",
  (_when, step) => {
    const packs = [ENTRIES];
    const skipped = () => [
      {
        file: at("reports.rb"),
        cause: "threw",
        message: "cannot read this file",
      },
    ];
    const filesIn = ({ summaries }: Run): string[] => [
      ...new Set(summaries.map((one) => one.location.file)),
    ];

    beforeEach(() => {
      bug.state.in = step;
      skipFailedFiles = true;
      edit("reports.rb", CONFUSING);
      for (const [name, text] of Object.entries(AROUND_IT)) {
        edit(name, text);
      }
    });

    afterEach(() => {
      bug.state.in = "";
      skipFailedFiles = false;
    });

    it("is skipped and reported, and the other files are read", async () => {
      const read = await run(packs, null);

      expect(read.unread.filesSkipped).toEqual(skipped());
      expect(filesIn(read)).toEqual(
        expect.arrayContaining(["orders.rb", "shared.rb", "unrelated.rb"]),
      );
      expect(filesIn(read)).not.toContain("reports.rb");

      bug.state.in = "";
      const healthy = await run(packs, null);
      const ofUnrelated = ({ summaries }: Run) =>
        summaries.filter(({ location }) => location.file === "unrelated.rb");
      expect(healthy.unread.filesSkipped).toEqual([]);
      expect(filesIn(healthy)).toContain("reports.rb");
      expect(ofUnrelated(read)).toEqual(ofUnrelated(healthy));
    });

    it("is tried again by the next run, which reuses every other file", async () => {
      await run(packs);
      const second = await partialRun(packs);
      expect(second.unread.filesSkipped).toEqual(skipped());
      // A file that throws before the rules run isn't counted as read.
      expect(second.readAgain).toBeLessThanOrEqual(1);

      bug.state.in = "";
      const third = await partialRun(packs);

      expect(third.unread.filesSkipped).toEqual([]);
      expect(filesIn(third)).toContain("reports.rb");
      expect((await run(packs)).kind).toBe("hit");
    });

    it("leaves the next run with a full run's summaries after another file is edited", async () => {
      await run(packs);
      edit("unrelated.rb", handlerReturning("2"));

      expect((await partialRun(packs)).unread.filesSkipped).toEqual(skipped());
    });

    it("leaves the next run with a full run's summaries after the file is deleted", async () => {
      await run(packs);
      fs.rmSync(at("reports.rb"));

      expect((await rerun(packs)).unread.filesSkipped).toEqual([]);
    });

    it("leaves the next run with a full run's summaries after an edit makes suss throw on it", async () => {
      edit("reports.rb", READABLE);
      await run(packs);
      edit("reports.rb", CONFUSING);

      const second = await partialRun(packs);

      expect(second.unread.filesSkipped).toEqual(skipped());
      edit("reports.rb", READABLE);
      expect((await partialRun(packs)).unread.filesSkipped).toEqual([]);
    });

    it("ends the run when the caller doesn't ask to skip files", async () => {
      skipFailedFiles = false;

      await expect(run(packs, null)).rejects.toThrow("cannot read this file");
    });
  },
);

/** Root can open a file whatever its permissions are. */
const isRoot = process.getuid?.() === 0;

describe("a Ruby file whose permissions don't let suss open it", () => {
  beforeEach(() => {
    skipFailedFiles = true;
    edit("reports.rb", READABLE);
    edit("unrelated.rb", handlerReturning("1"));
    fs.chmodSync(at("reports.rb"), 0o000);
  });

  afterEach(() => {
    skipFailedFiles = false;
  });

  it.skipIf(isRoot)(
    "is skipped with the system's reason, and read once suss can open it",
    async () => {
      const first = await run([ENTRIES]);
      expect(first.unread.filesSkipped).toEqual([
        {
          file: at("reports.rb"),
          cause: "notOpened",
          message: "permission denied",
        },
      ]);
      const filesIn = ({ summaries }: Run): string[] =>
        summaries.map(({ location }) => location.file);
      expect(filesIn(first)).toContain("unrelated.rb");
      expect(filesIn(first)).not.toContain("reports.rb");

      fs.chmodSync(at("reports.rb"), 0o644);
      const second = await partialRun([ENTRIES]);

      expect(second.unread.filesSkipped).toEqual([]);
      expect(filesIn(second)).toContain("reports.rb");
    },
  );

  it.skipIf(isRoot)(
    "ends the run when the caller doesn't ask to skip files",
    async () => {
      skipFailedFiles = false;

      await expect(run([ENTRIES], null)).rejects.toThrow(
        `suss couldn't open ${at("reports.rb")}: permission denied.`,
      );
    },
  );
});

describe("a Ruby base class in a file suss throws an error on after it stated its facts", () => {
  it("still makes another file's class a controller", async () => {
    bug.state.in = "resolveCallee";
    skipFailedFiles = true;
    edit(
      "base_controller.rb",
      "class BaseController < ActionController::Base\n  def shared\n    confusing(1)\n  end\n\n  def confusing(value)\n    value\n  end\nend\n",
    );
    edit(
      "orders_controller.rb",
      "class OrdersController < BaseController\n  def index\n    render json: 1\n  end\nend\n",
    );
    try {
      const { summaries, unread } = await run(
        [
          railsTestPack({
            root,
            routesFor: (_controller, action) => [
              { method: "GET", path: `/${action}` },
            ],
          }),
        ],
        null,
      );

      expect(unread.filesSkipped.map(({ file }) => file)).toEqual([
        at("base_controller.rb"),
      ]);
      expect(
        summaries.map(({ identity }) => identity.boundaryBinding?.semantics),
      ).toContainEqual(expect.objectContaining({ path: "/index" }));
    } finally {
      bug.state.in = "";
      skipFailedFiles = false;
    }
  });
});

describe("a Ruby request hook that throws", () => {
  it("is recorded under the file's absolute path, as every other hook is", async () => {
    broken = true;
    const requests: RubyPack = {
      name: "requests",
      protocol: "http",
      discovery: [],
      requestRecognizers: [
        Object.assign((call: unknown) => throwsOnUnreadable(call), {
          entries: [],
          response: {
            body: ["data"],
            failureDelivery: "response" as const,
            redirectDelivery: "followed" as const,
          },
        }),
      ],
    };

    const { unread } = await run([ENTRIES, requests]);

    expect(unread.failures).toEqual([
      {
        pack: "requests",
        hook: "requestRecognizers",
        file: at("reports.rb"),
        line: 2,
        message: "cannot read this call",
      },
    ]);
  });
});

it("lists a routes file with a loop that suss threw an error on, also when the cache serves the run", async () => {
  const entry: UnreadFunction = {
    file: at("routes.rb"),
    line: 1,
    name: "routes.rb",
    missing: "calls",
    message: "Maximum call stack size exceeded",
  };
  const routed = railsTestPack({
    root,
    routingReads: () => ({
      files: new Set(),
      listings: new Map(),
      functionsUnread: [entry],
    }),
  });

  const first = await run([ENTRIES, routed]);
  const second = await run([ENTRIES, routed]);

  expect(first.unread.functionsUnread).toEqual([entry]);
  expect(second.kind).toBe("hit");
  expect(second.unread.functionsUnread).toEqual([entry]);
});
