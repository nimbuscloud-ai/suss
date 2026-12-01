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

const failures = (name: keyof typeof FILES = "reports.py") => [
  {
    pack: "breaks",
    hook: "invocationRecognizers",
    file: at(name),
    line: 2,
    message: "cannot read this call",
  },
];

interface Run {
  unread: RunUnread;
  kind: CacheDiagnostic["kind"];
}

async function run(
  packs: PythonPack[] = [ENTRIES, BREAKS],
  cache: string | null = cacheDir,
): Promise<Run> {
  const reported: RunUnread[] = [];
  const diagnostics: CacheDiagnostic[] = [];
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    await extractPythonProject({
      files: Object.keys(FILES).map(at),
      packs,
      roots: [root],
      projectRoot: root,
      workspaceRoot: root,
      cacheDir: cache,
      onRunUnread: (unread) => reported.push(unread),
      onCacheDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
  } finally {
    noise.mockRestore();
  }
  expect(reported).toHaveLength(1);
  return {
    unread: reported[0] as RunUnread,
    kind: diagnostics.at(-1)?.kind ?? "miss",
  };
}

function edit(name: keyof typeof FILES, text: string): void {
  fs.writeFileSync(at(name), text);
}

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

    const partial = await run();

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await run(undefined, null)).unread);
    expect(partial.unread.failures).toEqual(failures());
  });

  it("is dropped by a partial run once the hook reads the file it threw on", async () => {
    await run();
    broken = false;
    edit("orders.py", `${FILES["orders.py"]}\n\ndef more():\n    return 2\n`);

    const partial = await run();

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await run(undefined, null)).unread);
    expect(partial.unread.failures).toEqual([]);
  });

  it("leaves a partial run with a full run's list after an edit that fixes the throw", async () => {
    await run();
    edit("reports.py", FILES["orders.py"]);

    const partial = await run();

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await run(undefined, null)).unread);
    expect(partial.unread.failures).toEqual([]);
  });

  it("leaves a partial run with a full run's list after an edit that fixes one throw of two", async () => {
    edit("orders.py", FILES["reports.py"]);
    expect((await run()).unread.failures).toEqual([
      ...failures("orders.py"),
      ...failures("reports.py"),
    ]);
    edit("orders.py", FILES["orders.py"]);

    const partial = await run();

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await run(undefined, null)).unread);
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

    const partial = await run();

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await run(undefined, null)).unread);
    expect(partial.unread.failures).toEqual(failures("reports.py"));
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
