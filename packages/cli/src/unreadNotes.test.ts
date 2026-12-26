import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NOTHING_UNREAD } from "@suss/extractor";

import { formatManifestsUnread } from "./skippedLines.js";
import { unreadRecordIn } from "./summaryFolder.js";
import {
  contractUnreadPart,
  PROJECT_NOTE,
  placeNoteUnder,
  readFailedPart,
  unreadPartsOfRun,
  writeUnreadNote,
} from "./unreadNotes.js";

import type { UnreadSide } from "@suss/behavioral-ir";
import type { ReadPlace, ReadReturned } from "./unreadNotes.js";

let scratch: string;

beforeEach(() => {
  scratch = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-unread-notes-")),
  );
});

afterEach(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
});

const REST_PROVIDER: UnreadSide = { semantics: "rest", role: "provider" };
const REST_CONSUMER: UnreadSide = { semantics: "rest", role: "consumer" };
const STORAGE_CONSUMER: UnreadSide = { semantics: "storage", role: "consumer" };

const SIDES_OF_PACK: Record<string, readonly UnreadSide[]> = {
  gadgets: [REST_PROVIDER, REST_CONSUMER],
  ledger: [STORAGE_CONSUMER],
};

function returned(overrides: Partial<ReadReturned>): ReadReturned {
  return {
    packsNeedingConfig: [],
    packPathsMissing: [],
    tsconfigProblems: [],
    javascriptLeftOut: null,
    folderLeftOut: null,
    unread: NOTHING_UNREAD,
    unreadManifests: [],
    unreadFiles: [],
    testFilesLeftOut: 0,
    missingSubmodules: [],
    formats: [],
    packSides: (pack) => SIDES_OF_PACK[pack] ?? [],
    ...overrides,
  };
}

const PLACE: ReadPlace = {
  workspace: "@acme/gadget-api",
  directory: ".",
  language: "typescript",
  sides: [REST_PROVIDER, REST_CONSUMER, STORAGE_CONSUMER],
};

describe("the parts of one read", () => {
  it("gives a tsconfig problem the read's sides, and none for an option name TypeScript doesn't know", () => {
    const roots = { read: scratch, run: scratch };
    const tsconfig = path.join(scratch, "tsconfig.json");

    const parts = unreadPartsOfRun(
      returned({
        tsconfigProblems: [
          {
            file: tsconfig,
            extends: "@acme/base/tsconfig.json",
            code: 6053,
            message: "File '@acme/base/tsconfig.json' not found.",
          },
          {
            file: tsconfig,
            code: 5023,
            message: "Unknown compiler option 'fancyNewOption'.",
          },
          {
            file: tsconfig,
            code: 5025,
            message:
              "Unknown compiler option 'strictNull'. Did you mean 'strictNullChecks'?",
          },
        ],
      }),
      PLACE,
      roots,
    );

    expect(parts.map((part) => part.sides)).toEqual([PLACE.sides, [], []]);
  });

  it("spells a file the way the read's summaries do, from the root they measure paths from", () => {
    const runRoot = path.join(scratch, "packages", "gadget-api");
    const readRoot = path.join(runRoot, "src");

    const parts = unreadPartsOfRun(
      returned({
        unread: {
          filesSkipped: [
            {
              file: path.join(readRoot, "orders.ts"),
              cause: "threw",
              message: "boom",
            },
          ],
          functionsUnread: [
            {
              file: path.join(readRoot, "refunds.ts"),
              line: 7,
              name: "refund",
              missing: "calls",
              message: "bang",
            },
          ],
          filesWithUnreadableExports: [path.join(readRoot, "barrel.ts")],
          failures: [
            {
              pack: "gadgets",
              hook: "discovery",
              file: path.join(readRoot, "routes.ts"),
              line: 12,
              message: "cannot read property 'name'",
            },
          ],
          helpersUnmatched: [{ pack: "gadgets", helper: "registerRoutes" }],
          registrationsUnread: [
            {
              pack: "gadgets",
              written: "app.register",
              file: path.join(readRoot, "routes.ts"),
              line: 7,
            },
          ],
          handlersNotFound: [
            {
              pack: "gadgets",
              manifest: path.join(runRoot, "template.yaml"),
              line: 9,
              written: "src/orders.handler",
              reason: "noFunction",
              file: path.join(readRoot, "orders.ts"),
              sides: [REST_PROVIDER],
            },
          ],
          manifestsUnread: [],
          loadedFilesLeftOut: [
            {
              file: path.join(readRoot, "app.ts"),
              folder: path.join(runRoot, "plugins"),
              count: 2,
              example: path.join(runRoot, "plugins", "cors.ts"),
              tsconfig: path.join(runRoot, "tsconfig.json"),
            },
          ],
        },
        formats: [{ directory: ".", format: ".vue", count: 2 }],
      }),
      PLACE,
      { read: readRoot, run: runRoot },
    );

    expect(parts).toEqual([
      {
        kind: "fileSkipped",
        workspace: "@acme/gadget-api",
        directory: ".",
        language: "typescript",
        files: ["src/orders.ts"],
        sides: PLACE.sides,
        cause: "threw",
        message: "boom",
      },
      {
        kind: "functionThrew",
        workspace: "@acme/gadget-api",
        directory: ".",
        language: "typescript",
        files: ["src/refunds.ts"],
        sides: PLACE.sides,
        name: "refund",
        line: 7,
        missing: "calls",
        message: "bang",
      },
      {
        kind: "exportsUnread",
        workspace: "@acme/gadget-api",
        directory: ".",
        language: "typescript",
        files: ["src/barrel.ts"],
        sides: PLACE.sides,
      },
      {
        kind: "packThrew",
        workspace: "@acme/gadget-api",
        directory: ".",
        language: "typescript",
        files: ["src/routes.ts"],
        sides: [REST_PROVIDER, REST_CONSUMER],
        pack: "gadgets",
        hook: "discovery",
        line: 12,
        message: "cannot read property 'name'",
      },
      {
        kind: "helperUnmatched",
        workspace: "@acme/gadget-api",
        directory: ".",
        language: "typescript",
        sides: [REST_PROVIDER],
        pack: "gadgets",
        helper: "registerRoutes",
      },
      {
        kind: "registrationUnread",
        workspace: "@acme/gadget-api",
        directory: ".",
        language: "typescript",
        files: ["src/routes.ts"],
        sides: [REST_PROVIDER],
        pack: "gadgets",
        written: "app.register",
        line: 7,
      },
      {
        kind: "handlerNotFound",
        directory: "..",
        files: ["src/orders.ts"],
        sides: [REST_PROVIDER],
        pack: "gadgets",
        manifest: "template.yaml",
        line: 9,
        handler: "src/orders.handler",
        reason: "noFunction",
      },
      {
        kind: "loadedFilesLeftOut",
        workspace: "@acme/gadget-api",
        directory: ".",
        language: "typescript",
        files: ["src/app.ts"],
        sides: PLACE.sides,
        folder: "plugins",
        count: 2,
        example: "plugins/cors.ts",
        tsconfig: "tsconfig.json",
      },
      {
        kind: "formatNotRead",
        workspace: "@acme/gadget-api",
        directory: ".",
        sides: [
          { semantics: "rest", role: "consumer" },
          { semantics: "graphql-operation", role: "consumer" },
        ],
        format: ".vue",
        count: 2,
      },
    ]);
  });

  it("covers the read's sides with a submodule it reads, and nothing with one in a folder it skips", () => {
    const repo = scratch;
    const readRoot = path.join(repo, "services", "orders");

    const parts = unreadPartsOfRun(
      returned({
        missingSubmodules: [
          path.join(readRoot, "vendor-sdk"),
          path.join(repo, "libs", "shared"),
          path.join(readRoot, ".github", "actions", "release"),
        ],
      }),
      { ...PLACE, workspace: "orders" },
      { read: readRoot, run: readRoot },
    );

    expect(parts).toEqual([
      {
        kind: "submoduleNotCheckedOut",
        directory: "vendor-sdk",
        sides: PLACE.sides,
      },
      {
        kind: "submoduleNotCheckedOut",
        directory: "../../libs/shared",
        sides: [],
      },
      {
        kind: "submoduleNotCheckedOut",
        directory: ".github/actions/release",
        sides: [],
      },
    ]);
  });

  it("gives a pack left out for want of an option that pack's sides", () => {
    const parts = unreadPartsOfRun(
      returned({
        packsNeedingConfig: [
          {
            pack: "ledger",
            option: "storageSystem",
            example: '{"storageSystem":"postgresql"}',
          },
        ],
      }),
      PLACE,
      { read: scratch, run: scratch },
    );

    expect(parts.map((part) => part.sides)).toEqual([[STORAGE_CONSUMER]]);
  });

  it("covers all of the read's sides when its tsconfig doesn't include any file in its folder", () => {
    const reason =
      "an extract here reads through ../shop/tsconfig.json, which doesn't include any file in this folder";

    const parts = unreadPartsOfRun(
      returned({ folderLeftOut: { packs: ["gadgets", "ledger"], reason } }),
      PLACE,
      { read: scratch, run: scratch },
    );

    expect(parts).toEqual([
      {
        kind: "folderLeftOut",
        ...PLACE,
        packs: ["gadgets", "ledger"],
        reason,
      },
    ]);
  });

  it("covers the read's sides with a source file it couldn't read, and nothing with the tests it left out", () => {
    const parts = unreadPartsOfRun(
      returned({
        unreadFiles: [
          {
            path: path.join(scratch, "store", "orders.go"),
            reason: "permission denied",
          },
        ],
        testFilesLeftOut: 4,
      }),
      { directory: ".", language: "go", sides: PLACE.sides },
      { read: scratch, run: scratch },
    );

    expect(parts).toEqual([
      {
        kind: "sourceNotRead",
        directory: ".",
        language: "go",
        files: ["store/orders.go"],
        sides: PLACE.sides,
        reason: "permission denied",
      },
      {
        kind: "testFilesNotRead",
        directory: ".",
        language: "go",
        sides: [],
        count: 4,
      },
    ]);
  });
});

describe("a note a read of the whole project moves under the read's folder", () => {
  it("prefixes a Python read's folder and manifests, keeps its files as its summaries spell them, and records the command", () => {
    const note = path.join(scratch, "0-extract.incomplete.json");
    const place: ReadPlace = {
      directory: ".",
      language: "python",
      sides: [REST_PROVIDER],
    };
    writeUnreadNote(note, { directory: "." }, [
      readFailedPart({ command: "unused", reason: "unused" }, place),
      {
        kind: "packThrew",
        directory: ".",
        language: "python",
        files: ["app/billing.py"],
        sides: [REST_PROVIDER],
        pack: "gadgets",
        hook: "declaredDiscovery",
        message: "no manifest",
      },
      {
        kind: "manifestReadInPart",
        directory: ".",
        language: "python",
        sides: [],
        manifest: "pyproject.toml",
        reason: "it isn't valid TOML",
      },
    ]);

    placeNoteUnder(note, {
      command: "suss extract --lang python --dir services/api -f gadgets",
      directory: "services/api",
    });

    const written = JSON.parse(fs.readFileSync(note, "utf8"));
    expect(written.read).toEqual({
      command: "suss extract --lang python --dir services/api -f gadgets",
      directory: "services/api",
    });
    expect(
      unreadRecordIn(scratch).map((part) => ({
        kind: part.kind,
        directory: part.directory,
        files: part.files,
        manifest: "manifest" in part ? part.manifest : undefined,
      })),
    ).toEqual([
      {
        kind: "readFailed",
        directory: "services/api",
        files: undefined,
        manifest: undefined,
      },
      {
        kind: "packThrew",
        directory: "services/api",
        files: ["app/billing.py"],
        manifest: undefined,
      },
      {
        kind: "manifestReadInPart",
        directory: "services/api",
        files: undefined,
        manifest: "services/api/pyproject.toml",
      },
    ]);
  });

  it("replaces a link that has the note's name", () => {
    const outside = path.join(scratch, "notes.txt");
    const note = path.join(scratch, "0-extract.incomplete.json");
    fs.writeFileSync(outside, "mine");
    fs.symlinkSync(outside, note);

    writeUnreadNote(note, { directory: "." }, [
      contractUnreadPart("openapi", "docs/api.yaml", "it is empty"),
    ]);

    expect(fs.readFileSync(outside, "utf8")).toBe("mine");
    expect(fs.lstatSync(note).isSymbolicLink()).toBe(false);
  });

  it("removes a note an earlier read left when this read read everything", () => {
    const note = path.join(scratch, "0-extract.incomplete.json");
    writeUnreadNote(note, { directory: "." }, [
      contractUnreadPart("openapi", "docs/api.yaml", "it is empty"),
    ]);
    expect(fs.existsSync(note)).toBe(true);

    writeUnreadNote(note, { directory: "." }, []);

    expect(fs.existsSync(note)).toBe(false);
  });
});

describe("the record of a folder of summaries", () => {
  it("reads a note an older suss wrote, and lists a part two reads both wrote once, with both reads' sides", () => {
    fs.writeFileSync(
      path.join(scratch, "0-extract.incomplete.json"),
      JSON.stringify({
        schemaVersion: 6,
        packsNeedingConfig: [
          {
            pack: "ledger",
            option: "storageSystem",
            example: '{"storageSystem":"postgresql"}',
          },
        ],
      }),
    );
    const shared = {
      kind: "submoduleNotCheckedOut" as const,
      directory: "libs/shared",
    };
    writeUnreadNote(path.join(scratch, "1-extract.incomplete.json"), null, [
      { ...shared, sides: [REST_PROVIDER] },
    ]);
    writeUnreadNote(path.join(scratch, PROJECT_NOTE), null, [
      { ...shared, sides: [STORAGE_CONSUMER] },
    ]);
    fs.writeFileSync(path.join(scratch, "2-extract.incomplete.json"), "{ not");

    expect(unreadRecordIn(scratch)).toEqual([
      {
        kind: "packNeedsConfig",
        directory: ".",
        sides: [],
        pack: "ledger",
        option: "storageSystem",
        example: '{"storageSystem":"postgresql"}',
      },
      { ...shared, sides: [REST_PROVIDER, STORAGE_CONSUMER] },
    ]);
  });

  it("records and formats unresolved package manifest entries as manifestReadInPart", () => {
    const readRoot = path.join(scratch, "packages/lib");
    const manifest = path.join(readRoot, "package.json");
    const reason =
      'suss found no source file for the "./body" entry ("./dist/body.js")';

    const parts = unreadPartsOfRun(
      returned({
        unread: {
          ...NOTHING_UNREAD,
          manifestsUnread: [{ manifest, reason }],
        },
      }),
      PLACE,
      { read: readRoot, run: scratch },
    );

    expect(parts).toEqual([
      {
        kind: "manifestReadInPart",
        workspace: "@acme/gadget-api",
        directory: ".",
        language: "typescript",
        sides: [{ semantics: "function-call", role: "provider" }],
        manifest: "package.json",
        reason,
      },
    ]);
    expect(formatManifestsUnread([{ manifest, reason }], scratch)).toBe(
      `Not read: packages/lib/package.json: part of it, because ${reason}.\n`,
    );
  });
});
