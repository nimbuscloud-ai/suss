/**
 * What a run could not read is reported on every run: one that reads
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

import { railsTestPack } from "./__fixtures__/railsControllerPattern.js";
import { extractRubyProject } from "./project.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";
import type { CacheDiagnostic, RunUnread } from "@suss/extractor";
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

async function run(
  packs: RubyPack[] = [ENTRIES, BREAKS],
  cache: string | null = cacheDir,
): Promise<Run> {
  const reported: RunUnread[] = [];
  const diagnostics: CacheDiagnostic[] = [];
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  let summaries: BehavioralSummary[];
  try {
    ({ summaries } = await extractRubyProject({
      files: fs
        .readdirSync(root)
        .filter((name) => name.endsWith(".rb"))
        .sort()
        .map(at),
      packs,
      projectRoot: root,
      workspaceRoot: root,
      cacheDir: cache,
      onRunUnread: (unread) => reported.push(unread),
      onCacheDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    }));
  } finally {
    noise.mockRestore();
  }
  expect(reported).toHaveLength(1);
  return {
    summaries,
    unread: reported[0] as RunUnread,
    kind: diagnostics.at(-1)?.kind ?? "miss",
    readAgain: diagnostics.at(-1)?.partial?.rootsReextracted,
  };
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
