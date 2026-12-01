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

import { extractRubyProject } from "./project.js";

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

const failures = (name: keyof typeof FILES = "reports.rb") => [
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
  packs: RubyPack[] = [ENTRIES, BREAKS],
  cache: string | null = cacheDir,
): Promise<Run> {
  const reported: RunUnread[] = [];
  const diagnostics: CacheDiagnostic[] = [];
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    await extractRubyProject({
      files: Object.keys(FILES).map(at),
      packs,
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

    const partial = await run();

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await run(undefined, null)).unread);
    expect(partial.unread.failures).toEqual(failures());
  });

  it("is dropped by a partial run once the hook reads the file it threw on", async () => {
    await run();
    broken = false;
    edit("orders.rb", WITH_MORE);

    const partial = await run();

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await run(undefined, null)).unread);
    expect(partial.unread.failures).toEqual([]);
  });

  it("leaves a partial run with a full run's list after an edit that fixes the throw", async () => {
    await run();
    edit("reports.rb", FILES["orders.rb"]);

    const partial = await run();

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await run(undefined, null)).unread);
    expect(partial.unread.failures).toEqual([]);
  });

  it("leaves a partial run with a full run's list after an edit that fixes one throw of two", async () => {
    edit("orders.rb", FILES["reports.rb"]);
    expect((await run()).unread.failures).toEqual([
      ...failures("orders.rb"),
      ...failures("reports.rb"),
    ]);
    edit("orders.rb", FILES["orders.rb"]);

    const partial = await run();

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await run(undefined, null)).unread);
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

    const partial = await run();

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await run(undefined, null)).unread);
    expect(partial.unread.failures).toEqual(failures("reports.rb"));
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
