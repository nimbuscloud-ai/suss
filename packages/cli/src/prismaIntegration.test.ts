// Prisma integration test: end-to-end relational-storage pairing
// with REAL extracted code (not hand-built summaries).
//
// Pipeline:
//   1. Extract code summaries from fixtures/prisma/src via the
//      TypeScript adapter, with @suss/framework-prisma in the pack
//      list so the recognizer fires on db.<model>.<method>(...) calls.
//   2. Read schema.prisma via @suss/contract-prisma → provider summaries.
//   3. Run checkAll over the union; assert findings.
//
// Four fixture cases, the first two deliberately typo'd:
//   - get-user-by-email: reads User.emial (typo) → storageReadFieldUnknown
//   - create-post: writes Post.bdoy (typo) → storageWriteFieldUnknown
//   - create-post-with-tags: writes Tag and Label through relations
//     whose payloads array callbacks build
//   - delete-posts-by-author: reads Post.authorId only in its where
//
// The schema declares User.deletedAt, no fixture reads it, so it
// surfaces as storageFieldUnused. Post.title is written but never
// read → storageWriteOnlyField.

import { execSync } from "node:child_process";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { checkAll, groundStorageAccesses } from "@suss/checker";
import { prismaSchemaFileToSummaries } from "@suss/contract-prisma";
import { prismaFramework } from "@suss/framework-prisma";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

const repoRoot = path.resolve(__dirname, "../../..");
const fixtureRoot = path.join(repoRoot, "fixtures/prisma");
const schemaPath = path.join(fixtureRoot, "schema.prisma");

// `prisma generate` produces node_modules/.prisma/client from the
// fixture's schema.prisma. The recognizer's type-resolution check
// matches the type's declaration file path against `/@prisma/client/`
// or `/.prisma/client/`: without the GENERATED client, ts-morph
// can't resolve `db.user.findUnique(...)` to anything Prisma-typed
// and the recognizer silently emits zero interactions.
//
// Subtle: a fresh `npm ci` ships a STUB at node_modules/.prisma/client/
// whose index.d.ts declares `PrismaClient: any`. So we can't gate on
// the directory's existence, the stub's `any` type passes the
// existsSync check but fails the recognizer's type resolution. Always
// regenerate. Idempotent: ~50ms when the generated client is current,
// ~5s cold.
function ensurePrismaClientGenerated(): void {
  execSync(`npx prisma generate --schema=${schemaPath} --no-hints`, {
    cwd: repoRoot,
    stdio: "inherit",
  });
}

const lambdaHandlerPack: PatternPack = {
  name: "lambda-handler",
  protocol: "in-process",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: { type: "namedExport", names: ["handler"] },
      requiresImport: [],
    },
  ],
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
  ],
  inputMapping: {
    type: "positionalParams",
    params: [{ position: 0, role: "event" }],
  },
};

describe("prisma integration", () => {
  beforeAll(() => {
    ensurePrismaClientGenerated();
  });

  it("emits the expected provider summary count (4 models + 2 implicit join tables)", () => {
    const providers = prismaSchemaFileToSummaries(schemaPath);
    expect(providers).toHaveLength(6);
    expect(providers.map((p) => p.identity.name).sort()).toEqual([
      "Label",
      "Post",
      "Tag",
      "User",
      "_LabelToPost",
      "_PostToTag",
    ]);
  });

  it("emits storage-access interactions for db.<model>.<method>() calls", async () => {
    const code = await extractCode();
    const accesses = collectStorageAccesses(code);
    // get-user-by-email's findUnique + create-post's create.
    expect(accesses.length).toBeGreaterThanOrEqual(2);
    const tables = accesses
      .map((a) => readTable(a))
      .filter((t): t is string => t !== null)
      .sort();
    expect(tables).toContain("User");
    expect(tables).toContain("Post");
  });

  it("records that the where clause picks the user by the email the event carries", async () => {
    const code = await extractCode();
    const lookup = code.find((summary) =>
      summary.location.file.includes("get-user-by-email"),
    );
    const [transition] = lookup?.transitions ?? [];
    const access = transition?.effects.findIndex(
      (effect) =>
        effect.type === "interaction" &&
        effect.interaction.class === "storage-access",
    );
    expect(transition?.provenance).toEqual([
      {
        at: { slot: "selector", effect: access, name: "email" },
        from: [{ type: "input", inputRef: "event", path: ["email"] }],
      },
    ]);
  });

  it("flags storageReadFieldUnknown when code reads User.emial (typo)", async () => {
    const findings = await runPipeline();
    const f = findings.find(
      (f) =>
        f.kind === "boundaryFieldUnknown" &&
        f.aspect === "read" &&
        f.description.includes("emial"),
    );
    expect(f).toBeDefined();
    expect(f?.severity).toBe("error");
    expect(f?.description).toContain("User");
  });

  it("flags storageWriteFieldUnknown when code writes Post.bdoy (typo)", async () => {
    const findings = await runPipeline();
    const f = findings.find(
      (f) =>
        f.kind === "boundaryFieldUnknown" &&
        f.aspect === "write" &&
        f.description.includes("bdoy"),
    );
    expect(f).toBeDefined();
    expect(f?.severity).toBe("error");
    expect(f?.description).toContain("Post");
  });

  it("flags storageFieldUnused for User.deletedAt (declared, never read)", async () => {
    const findings = await runPipeline();
    const f = findings.find(
      (f) =>
        f.kind === "boundaryFieldUnused" &&
        f.aspect === undefined &&
        f.description.includes("deletedAt"),
    );
    expect(f).toBeDefined();
    expect(f?.description).toContain("User");
  });

  it("writes the column a map callback sets on the relation it goes through", async () => {
    const code = await extractCode();
    const write = relationWrite(code, "tags");
    expect(write?.interaction.fields).toEqual(["name"]);
  });

  it.each(["tags", "labels"])(
    "picks the row the %s connectOrCreate joins by the column its where filters on",
    async (relation) => {
      const code = await extractCode();
      const write = relationWrite(code, relation);
      expect(write?.interaction.selector).toEqual(["name"]);
    },
  );

  it("writes the column a map callback passed by name sets", async () => {
    const code = await extractCode();
    const write = relationWrite(code, "labels");
    expect(write?.interaction.fields).toEqual(["name"]);
  });

  it("routes a many-to-many connectOrCreate's join write to the implicit join table", async () => {
    const code = await extractCode();
    const providers = prismaSchemaFileToSummaries(schemaPath);
    const { accesses } = groundStorageAccesses([...providers, ...code]);
    const joinWrites = accesses.filter(
      (access) => access.kind === "write" && access.container === "_PostToTag",
    );
    expect(joinWrites.length).toBeGreaterThan(0);
  });

  it("counts a column a where clause filters on as read, and still reports one nothing reads", async () => {
    const findings = await runPipeline();
    const writeOnly = (column: string) =>
      findings.filter(
        (f) =>
          f.kind === "boundaryFieldUnused" &&
          f.aspect === "read" &&
          f.description.includes(`Post declares "${column}"`),
      );
    // delete-posts-by-author picks rows by authorId and selects nothing.
    expect(writeOnly("authorId")).toEqual([]);
    expect(writeOnly("title")).toHaveLength(1);
  });

  it("counts the include of tags as a read of the join table it goes through", async () => {
    const findings = await runPipeline();
    const writeOnly = (table: string) =>
      ["A", "B"].filter((column) =>
        findings.some(
          (f) =>
            f.kind === "boundaryFieldUnused" &&
            f.aspect === "read" &&
            f.description.includes(`${table} declares "${column}"`),
        ),
      );
    expect(writeOnly("_PostToTag")).toEqual([]);
    // Nothing here reads a post's labels back.
    expect(writeOnly("_LabelToPost")).toEqual(["A", "B"]);
  });

  it.each(["Tag", "Label"])(
    "leaves %s.id to the database rather than claiming code writes it",
    async (model) => {
      const findings = await runPipeline();
      const f = findings.find(
        (f) =>
          f.kind === "boundaryFieldUnused" &&
          f.description.includes(`${model} declares "id"`),
      );
      expect(f).toBeDefined();
      // `aspect: "read"` is the write-only finding, which is what a
      // wildcard write produced before the callback could be read (#537).
      expect(f?.aspect).toBeUndefined();
    },
  );

  it("does not flag declared-and-used columns (User.id, User.email, User.name)", async () => {
    const findings = await runPipeline();
    const storageish = findings.filter((f) => f.kind.startsWith("storage"));
    for (const col of ["User.id", "User.email", "User.name"]) {
      const false_positive = storageish.find((f) =>
        f.description.includes(col),
      );
      if (false_positive !== undefined) {
        throw new Error(
          `Unexpected finding for ${col}: ${false_positive.kind} — ${false_positive.description}`,
        );
      }
    }
  });
});

let extraction: Promise<BehavioralSummary[]> | undefined;

/** The fixture's summaries, extracted once, as a copy each test may change. */
async function extractCode(): Promise<BehavioralSummary[]> {
  extraction ??= extractFixture();
  return structuredClone(await extraction);
}

async function extractFixture(): Promise<BehavioralSummary[]> {
  const adapter = createTypeScriptAdapter({
    tsConfigFilePath: path.join(fixtureRoot, "tsconfig.json"),
    frameworks: [lambdaHandlerPack, prismaFramework()],
    cacheDir: null,
  });
  const codeSummaries = await adapter.extractAll();
  for (const s of codeSummaries) {
    s.location.file = path.relative(fixtureRoot, s.location.file);
  }
  return codeSummaries;
}

async function runPipeline(): Promise<
  Awaited<ReturnType<typeof checkAll>>["findings"]
> {
  const code = await extractCode();
  const providers = prismaSchemaFileToSummaries(schemaPath);
  const { findings } = checkAll([...providers, ...code]);
  return findings;
}

interface StorageAccess {
  type: "interaction";
  binding: { semantics: { name: string; container?: string } };
  interaction: { class: string };
}

function collectStorageAccesses(
  summaries: BehavioralSummary[],
): StorageAccess[] {
  const out: StorageAccess[] = [];
  for (const summary of summaries) {
    for (const t of summary.transitions) {
      for (const e of t.effects) {
        if (
          e.type === "interaction" &&
          e.interaction.class === "storage-access"
        ) {
          out.push(e as unknown as StorageAccess);
        }
      }
    }
  }
  return out;
}

function readTable(a: StorageAccess): string | null {
  return a.binding.semantics.container ?? null;
}

interface RelationWrite {
  interaction: {
    kind: string;
    fields: string[];
    selector?: string[];
    relationPath?: string[];
    relationKey?: true;
  };
}

/**
 * The write a nested operation states through `relation`, skipping the
 * one that only moves which row is joined, since that sets the foreign
 * key rather than the columns the call states.
 */
function relationWrite(
  summaries: BehavioralSummary[],
  relation: string,
): RelationWrite | undefined {
  const writes: RelationWrite[] = [];
  for (const summary of summaries) {
    for (const t of summary.transitions) {
      for (const e of t.effects) {
        if (
          e.type !== "interaction" ||
          e.interaction.class !== "storage-access"
        ) {
          continue;
        }
        const found = e as unknown as RelationWrite;
        if (
          found.interaction.kind === "write" &&
          found.interaction.relationKey !== true &&
          found.interaction.relationPath?.at(-1) === relation
        ) {
          writes.push(found);
        }
      }
    }
  }
  return writes[0];
}

describe("prisma with nothing discovering units", () => {
  // A recognized effect is never invisible for want of a unit (#644).
  // With no discovery pack in the run, the gated files' exports join
  // the reachable walk as roots, so the same accesses come out on
  // library summaries instead of not at all.
  it("still describes what the code does to the store", async () => {
    const adapter = createTypeScriptAdapter({
      tsConfigFilePath: path.join(fixtureRoot, "tsconfig.json"),
      frameworks: [prismaFramework()],
      cacheDir: null,
    });
    const summaries = await adapter.extractAll();
    const accesses = collectStorageAccesses(summaries);

    expect(accesses.length).toBeGreaterThanOrEqual(2);
    const tables = accesses
      .map((a) => readTable(a))
      .filter((t): t is string => t !== null);
    expect(tables).toContain("User");
    expect(tables).toContain("Post");
    for (const summary of summaries.filter((s) => s.kind === "library")) {
      expect(summary.identity.boundaryBinding?.recognition).toBe("reachable");
    }
  });
});
