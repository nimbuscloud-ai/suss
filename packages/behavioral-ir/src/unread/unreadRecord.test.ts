import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  distinctUnreadParts,
  distinctUnreadSides,
  UnreadNoteSchema,
  type UnreadPart,
  UnreadPartSchema,
  unreadPartsOfNote,
} from "./unreadRecord.js";

const VUE_FILES: UnreadPart = {
  kind: "formatNotRead",
  directory: "web/client",
  sides: [{ semantics: "rest", role: "consumer" }],
  format: ".vue",
  count: 3,
};

describe("unreadPartsOfNote", () => {
  it("reads the parts a note this suss wrote lists", () => {
    expect(
      unreadPartsOfNote({
        schemaVersion: 7,
        read: { directory: "." },
        unread: [VUE_FILES],
      }),
    ).toEqual([VUE_FILES]);
  });

  it("keeps a part about a language this suss does not read", () => {
    const part = { ...VUE_FILES, language: "elixir" };
    expect(unreadPartsOfNote({ unread: [part] })).toEqual([part]);
  });

  it("leaves out a part of a kind it does not know, as a newer suss may write", () => {
    expect(
      unreadPartsOfNote({
        unread: [
          { kind: "somethingNewer", directory: ".", sides: [] },
          VUE_FILES,
        ],
      }),
    ).toEqual([VUE_FILES]);
  });

  it("leaves out a part that only the checker works out", () => {
    const derived: UnreadPart = {
      kind: "packStatesNothing",
      directory: ".",
      sides: [],
      pack: "hono",
    };
    expect(UnreadPartSchema.parse(derived)).toEqual(derived);
    expect(unreadPartsOfNote({ unread: [derived] })).toEqual([]);
  });

  it("turns each field of a note an older suss wrote into a part that does not cover a side", () => {
    const at = { directory: ".", sides: [] };
    expect(
      unreadPartsOfNote({
        schemaVersion: 7,
        packsNeedingConfig: [
          { pack: "sqlalchemy", option: "storageSystem", example: "{}" },
        ],
        packPathsMissing: [
          {
            pack: "prisma",
            option: "schemaPath",
            value: "./schema.prisma",
            configFile: "/cfg.json",
            resolved: "/schema.prisma",
          },
        ],
        tsconfigProblems: [
          {
            file: "/app/tsconfig.json",
            extends: "./base.json",
            message: "Cannot read file '/app/base.json'.",
          },
        ],
        readFailed: { command: "suss extract", reason: "stopped" },
        filesWithUnreadableExports: ["src/barrel.ts"],
        submodulesNotCheckedOut: ["vendor/lib"],
      }),
    ).toEqual([
      {
        kind: "readFailed",
        ...at,
        command: "suss extract",
        reason: "stopped",
      },
      {
        kind: "packNeedsConfig",
        ...at,
        pack: "sqlalchemy",
        option: "storageSystem",
        example: "{}",
      },
      {
        kind: "packPathMissing",
        ...at,
        pack: "prisma",
        option: "schemaPath",
        value: "./schema.prisma",
        configFile: "/cfg.json",
        resolved: "/schema.prisma",
      },
      {
        kind: "tsconfigPartlyRead",
        ...at,
        file: "/app/tsconfig.json",
        extends: "./base.json",
        message: "Cannot read file '/app/base.json'.",
      },
      { kind: "exportsUnread", ...at, files: ["src/barrel.ts"] },
      { kind: "submoduleNotCheckedOut", directory: "vendor/lib", sides: [] },
    ]);
  });

  it("keeps the rest of an older note when one of its fields does not parse", () => {
    expect(
      unreadPartsOfNote({
        readFailed: "the read stopped",
        submodulesNotCheckedOut: ["vendor/lib"],
      }),
    ).toEqual([
      { kind: "submoduleNotCheckedOut", directory: "vendor/lib", sides: [] },
    ]);
  });

  it("gives an empty list for a note that is not an object", () => {
    expect(unreadPartsOfNote(null)).toEqual([]);
    expect(unreadPartsOfNote("note")).toEqual([]);
    expect(unreadPartsOfNote({ unread: "everything" })).toEqual([]);
  });
});

describe("distinctUnreadParts", () => {
  it("lists a part two reads both wrote once, covering the sides of both", () => {
    const at = {
      kind: "tsconfigPartlyRead" as const,
      directory: ".",
      file: "/repo/tsconfig.base.json",
      message: "Unknown compiler option 'x'.",
    };
    expect(
      distinctUnreadParts([
        { ...at, sides: [{ semantics: "rest", role: "provider" }] },
        { ...at, sides: [{ semantics: "storage", role: "consumer" }] },
        { ...at, sides: [{ semantics: "rest", role: "provider" }] },
      ]),
    ).toEqual([
      {
        ...at,
        sides: [
          { semantics: "rest", role: "provider" },
          { semantics: "storage", role: "consumer" },
        ],
      },
    ]);
  });

  it("lists a part once whatever order its fields were written in", () => {
    expect(
      distinctUnreadParts([
        VUE_FILES,
        {
          count: 3,
          format: ".vue",
          sides: [],
          directory: "web/client",
          kind: "formatNotRead",
        },
      ]),
    ).toEqual([VUE_FILES]);
  });

  it("keeps two parts that differ in one fact", () => {
    const other: UnreadPart = { ...VUE_FILES, directory: "web/admin" };
    expect(distinctUnreadParts([VUE_FILES, other])).toEqual([VUE_FILES, other]);
  });
});

describe("distinctUnreadSides", () => {
  it("lists a side once, and keeps another system or another request", () => {
    const rest = { semantics: "rest", role: "provider" as const };
    const sides = [
      rest,
      { ...rest, request: { methods: ["GET"], path: "/orders" } },
      { ...rest, request: { path: "/orders", methods: ["GET"] } },
      { role: "provider" as const, semantics: "rest" },
      { semantics: "storage", role: "consumer" as const, system: "redis" },
    ];
    expect(distinctUnreadSides(sides)).toEqual([sides[0], sides[1], sides[4]]);
  });
});

describe("the published schema of a note", () => {
  it("lists the kinds a read writes and leaves out the ones the checker works out", () => {
    const published = JSON.parse(
      fs.readFileSync(
        path.join(__dirname, "../../schema/unread-note.schema.json"),
        "utf8",
      ),
    ) as {
      properties: {
        unread: {
          items: { oneOf: Array<{ properties: { kind: { const: string } } }> };
        };
      };
    };
    expect(
      published.properties.unread.items.oneOf.map(
        (one) => one.properties.kind.const,
      ),
    ).toEqual(
      UnreadNoteSchema.shape.unread.element.options.map(
        (one) => one.shape.kind.value,
      ),
    );
  });
});
