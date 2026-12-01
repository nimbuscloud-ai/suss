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

import { extractPythonProject } from "./project.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";
import type { CacheDiagnostic, RunUnread } from "@suss/extractor";
import type { PythonPack } from "./pack.js";

const FILES = {
  "orders.py":
    "def handler(event, context):\n    return total()\n\n\ndef total():\n    return 1\n",
  "reports.py":
    "def handler(event, context):\n    return unreadable()\n\n\ndef unreadable():\n    return 1\n",
  "shared.py": "",
};

let root: string;
let cacheDir: string;

const at = (name: string): string => path.join(root, name);

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "suss-py-un-")));
  cacheDir = path.join(root, ".suss", "cache");
  for (const [name, text] of Object.entries(FILES)) {
    fs.writeFileSync(at(name), text);
  }
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** Makes each file's `handler` a unit, so the run has something to walk. */
const ENTRIES: PythonPack = {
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
            units: [{ kind: "handler", name: path.basename(file, ".py") }],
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

const BREAKS: PythonPack = {
  name: "breaks",
  protocol: "in-process",
  discovery: [],
  invocationRecognizers: [throwsOnUnreadable],
};

const failures = (name = "reports.py") => [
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
  packs: PythonPack[] = [ENTRIES, BREAKS],
  cache: string | null = cacheDir,
): Promise<Run> {
  const reported: RunUnread[] = [];
  const diagnostics: CacheDiagnostic[] = [];
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  let summaries: BehavioralSummary[];
  try {
    ({ summaries } = await extractPythonProject({
      files: fs
        .readdirSync(root)
        .filter((name) => name.endsWith(".py"))
        .sort()
        .map(at),
      packs,
      roots: [root],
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
async function rerun(packs?: PythonPack[]): Promise<Run> {
  const cached = await run(packs);
  const full = await run(packs, null);
  expect(cached.unread).toEqual(full.unread);
  expect(cached.summaries).toEqual(full.summaries);
  return cached;
}

async function partialRun(packs?: PythonPack[]): Promise<Run> {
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

describe("a Python pack hook that throws on one file", () => {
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
    edit("orders.py", FILES["orders.py"]);

    const second = await run();

    expect(second.kind).toBe("hit");
    expect(second.unread.failures).toEqual(failures());
  });

  it("is reported by a partial run the way a full run reports it", async () => {
    await run();
    edit("orders.py", `${FILES["orders.py"]}\n\ndef more():\n    return 2\n`);

    const partial = await partialRun();

    expect(partial.unread.failures).toEqual(failures());
  });

  it("is dropped by a partial run once the hook reads the file it threw on", async () => {
    await run();
    broken = false;
    edit("orders.py", `${FILES["orders.py"]}\n\ndef more():\n    return 2\n`);

    const partial = await partialRun();

    expect(partial.unread.failures).toEqual([]);
  });

  it("leaves a partial run with a full run's list after an edit that fixes the throw", async () => {
    await run();
    edit("reports.py", FILES["orders.py"]);

    const partial = await partialRun();

    expect(partial.unread.failures).toEqual([]);
  });

  it("leaves a partial run with a full run's list after an edit that fixes one throw of two", async () => {
    edit("orders.py", FILES["reports.py"]);
    expect((await run()).unread.failures).toEqual([
      ...failures("orders.py"),
      ...failures("reports.py"),
    ]);
    edit("orders.py", FILES["orders.py"]);

    const partial = await partialRun();

    expect(partial.unread.failures).toEqual(failures("reports.py"));
    // The list a hit gives back is the one the partial run stored.
    const hit = await run();
    expect(hit.kind).toBe("hit");
    expect(hit.unread).toEqual(partial.unread);
  });

  it("is reported when a file reaches it through a call into another file", async () => {
    edit(
      "orders.py",
      "from reports import total\n\n\ndef handler(event, context):\n    return total()\n",
    );
    edit(
      "reports.py",
      "def total():\n    return unreadable()\n\n\ndef unreadable():\n    return 1\n",
    );
    edit("shared.py", "UNRELATED = 1\n");
    expect((await run()).unread.failures).toEqual(failures("reports.py"));
    edit("shared.py", "UNRELATED = 2\n");

    const partial = await partialRun();

    expect(partial.unread.failures).toEqual(failures("reports.py"));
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
  /** A line of another file that the hook throws on. */
  elsewhere: string;
}

const handlerReturning = (value: string): string =>
  `def handler(event, context):\n    return ${value}\n`;

const SHARED_THROWS: Record<string, SharedThrow> = {
  "a function two handlers reach": {
    files: {
      "shared.py":
        "from deep import deep\n\n\ndef shared():\n    return deep()\n",
      "deep.py": "def deep():\n    return unreadable()\n",
      "a1.py": `from shared import shared\n\n\n${handlerReturning("shared()")}`,
      "a2.py": `from deep import deep\n\n\n${handlerReturning("deep()")}`,
    },
    first: "a1.py",
    thrower: "deep.py",
    unreadable: "unreadable()",
    readable: "readable()",
    elsewhere: "unreadable()",
  },
  "a method two classes inherit": {
    files: {
      "base.py":
        "class Base:\n    def run(self):\n        unreadable()\n        return self.step()\n\n    def step(self):\n        return 1\n",
      "a1.py": `from base import Base\n\n\nclass One(Base):\n    def step(self):\n        return 2\n\n\n${handlerReturning("One().run()")}`,
      "a2.py": `from base import Base\n\n\nclass Two(Base):\n    def step(self):\n        return 3\n\n\n${handlerReturning("Two().run()")}`,
    },
    first: "a1.py",
    thrower: "base.py",
    unreadable: "unreadable()",
    readable: "readable()",
    elsewhere: "unreadable()",
  },
  "a request two handlers reach": {
    files: {
      "calls.py": "def call():\n    return unsendable()\n",
      "a1.py": `from calls import call\n\n\n${handlerReturning("call()")}`,
      "a2.py": `from calls import call\n\n\n${handlerReturning("[call()]")}`,
    },
    first: "a1.py",
    thrower: "calls.py",
    unreadable: "unsendable()",
    readable: "sendable()",
    elsewhere: "unsendable()",
  },
  "the discovery of a file two others call": {
    files: {
      "found.py": `# undiscoverable\n${handlerReturning("1")}`,
      "a1.py": `from found import handler as found\n\n\n${handlerReturning("found(event, context)")}`,
      "a2.py": `from found import handler as found\n\n\n${handlerReturning("[found(event, context)]")}`,
    },
    first: "a1.py",
    thrower: "found.py",
    unreadable: "# undiscoverable",
    readable: "# discoverable",
    elsewhere: "1  # undiscoverable",
  },
  "the sub-units of a function two handlers reach": {
    files: {
      "claimed.py": "def claimed():\n    return unclaimable()\n",
      "a1.py": `from claimed import claimed\n\n\n${handlerReturning("claimed()")}`,
      "a2.py": `from claimed import claimed\n\n\n${handlerReturning("[claimed()]")}`,
    },
    first: "a1.py",
    thrower: "claimed.py",
    unreadable: "unclaimable()",
    readable: "claimable()",
    elsewhere: "unclaimable()",
  },
};

function testSharedThrow(shared: SharedThrow): void {
  const throwsOn = (word: string, text: string): void => {
    if (broken && text.includes(word)) {
      throw new Error("cannot read this");
    }
  };
  const packs: PythonPack[] = [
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
                    { kind: "handler", name: path.basename(file, ".py") },
                  ],
                },
              ];
            },
          },
        },
      ],
    },
    {
      name: "breaks",
      protocol: "in-process",
      discovery: [],
      invocationRecognizers: [
        (node) => {
          const { text } = node as { text: string };
          throwsOn("unreadable(", text);
          return text === "readable()" ? [readEffect(text)] : null;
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
  ];
  // A run whose packs claim sub-units keeps only its whole result, so
  // only the files that need the claims are read with a pack that makes them.
  const claims = shared.unreadable === "unclaimable()";
  if (claims) {
    packs.push({
      name: "claims",
      protocol: "in-process",
      discovery: [],
      subUnits: (parent) => {
        throwsOn("unclaimable(", (parent.func as { text: string }).text);
        return [];
      },
    });
  }
  const rerunOf = claims ? rerun : partialRun;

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
      "other.py": handlerReturning("1"),
      "unrelated.py": handlerReturning("1"),
    };
    for (const [name, text] of Object.entries({ ...shared.files, ...others })) {
      edit(name, text);
    }
  });

  const STEPS: Record<string, () => void> = {
    "something else is edited": () => touch("unrelated.py"),
    "the first file to ask is edited": () => touch(shared.first),
    "the first file to ask is removed": () => fs.rmSync(at(shared.first)),
    "the file it threw on is edited": () => touch(shared.thrower),
    "an edit fixes the throw": () =>
      rewrite(shared.thrower, shared.unreadable, shared.readable),
    "the hook reads it now": () => {
      broken = false;
      touch("unrelated.py");
    },
    "it throws in another file as well": () =>
      edit("other.py", handlerReturning(shared.elsewhere)),
  };
  const FIXES = new Set(["an edit fixes the throw", "the hook reads it now"]);

  for (const [step, take] of Object.entries(STEPS)) {
    it(`gives the next run what a full run gives when ${step}`, async () => {
      const cold = await run(packs);
      expect(cold.unread.failures).not.toEqual([]);

      take();
      const next = await rerunOf(packs);

      expect(next.unread.failures.length > 0).toBe(!FIXES.has(step));
      // The records that run wrote are the next one's to reuse.
      touch("unrelated.py");
      await rerunOf(packs);
    });
  }

  it("gives the next run what a full run gives when an edit makes it throw", async () => {
    rewrite(shared.thrower, shared.unreadable, shared.readable);
    await run(packs);
    rewrite(shared.thrower, shared.readable, shared.unreadable);

    const next = await rerunOf(packs);

    expect(next.unread.failures).not.toEqual([]);
    touch("unrelated.py");
    await rerunOf(packs);
  });
}

for (const [what, shared] of Object.entries(SHARED_THROWS)) {
  describe(`a Python hook that throws in ${what}`, () =>
    testSharedThrow(shared));
}

describe("a partial Python run after a hook threw in one function of a file", () => {
  it("walks that function again and replays every file but the edited one", async () => {
    broken = true;
    edit(
      "shared.py",
      "def one():\n    return unreadable()\n\n\ndef two():\n    return 2\n",
    );
    edit(
      "orders.py",
      `from shared import one\n\n\n${handlerReturning("one()")}`,
    );
    edit(
      "reports.py",
      `from shared import two\n\n\n${handlerReturning("two()")}`,
    );
    edit("other.py", handlerReturning("1"));
    await run();
    edit("other.py", handlerReturning("2"));

    const partial = await partialRun();

    expect(partial.unread.failures).toEqual(failures("shared.py"));
    expect(partial.readAgain).toBe(1);
  });
});

describe("a Python request hook that throws", () => {
  it("is recorded under the file's absolute path, as every other hook is", async () => {
    broken = true;
    const requests: PythonPack = {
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
        file: at("reports.py"),
        line: 2,
        message: "cannot read this call",
      },
    ]);
  });
});
