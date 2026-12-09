import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  type CallExpression,
  Node,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  accessContextFor,
  invocationContextFor,
  ResolutionStore,
} from "@suss/adapter-typescript";
import { runExamples } from "@suss/recognize";
import { createFixtureProject, createTestProject } from "@suss/test-project";

import { prismaFramework } from "./index.js";

import type { Effect } from "@suss/behavioral-ir";
import type { PatternPack, StatedSlot } from "@suss/extractor";

const raise = (msg: string): never => {
  throw new Error(msg);
};

/**
 * Build an in-memory ts-morph Project with a minimal `@prisma/client`
 * .d.ts so the recognizer's type-resolution check finds the
 * PrismaClient symbol in the right source file. The fake type is
 * shaped enough that ts-morph can resolve `prisma.user.findUnique`
 * to the right delegate symbol.
 */
function makeProject(userSource: string): SourceFile {
  const project = createTestProject();

  // Minimal @prisma/client surface: enough to give the symbol a
  // declaration in a file path containing "/@prisma/client/".
  project.createSourceFile(
    "node_modules/@prisma/client/index.d.ts",
    `
      export interface FindUniqueArgs<T> { where: T; select?: Record<string, boolean>; include?: Record<string, unknown>; }
      export interface FindManyArgs<T> { where?: T; select?: Record<string, boolean>; include?: Record<string, unknown>; }
      export interface CreateArgs<T> { data: T; }
      export interface UpdateArgs<W, T> { where: W; data: T; }
      export interface UpsertArgs<W, C, U> { where: W; create: C; update: U; }
      export interface DeleteArgs<T> { where: T; }
      export interface UserDelegate {
        findUnique(args: FindUniqueArgs<{ id?: number; email?: string }>): Promise<unknown>;
        findFirst(args: FindManyArgs<unknown>): Promise<unknown>;
        findMany(args?: FindManyArgs<unknown>): Promise<unknown>;
        count(args?: { where?: unknown }): Promise<number>;
        create(args: CreateArgs<{ email: string; name?: string }>): Promise<unknown>;
        update(args: UpdateArgs<{ id: number }, { name?: string }>): Promise<unknown>;
        upsert(args: UpsertArgs<{ id: number }, unknown, unknown>): Promise<unknown>;
        delete(args: DeleteArgs<{ id: number }>): Promise<unknown>;
      }
      export interface PostDelegate {
        findUnique(args: FindUniqueArgs<{ id: number }>): Promise<unknown>;
        create(args: CreateArgs<{ title: string; authorId: number }>): Promise<unknown>;
      }
      export class PrismaClient {
        readonly user: UserDelegate;
        readonly post: PostDelegate;
        $queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
        $executeRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
        $queryRawUnsafe(sql: string, ...values: unknown[]): Promise<unknown>;
      }
    `,
  );

  return project.createSourceFile("user.ts", userSource);
}

type SlotsHeard = (effect: Effect, slots: readonly StatedSlot[]) => void;

/** The questions extraction lets a context ask of the run's store. */
function storeReads(store: ResolutionStore) {
  return {
    originatesFrom: (value: Node, module: string): boolean =>
      store.importOriginsOf(value, [module]).length > 0,
    anchors: (value: Node, matches: (call: Node) => boolean) =>
      store.anchorCallsOf(value, matches),
  };
}

/** The context extraction hands the recognizer for one call. */
function contextFor(
  call: CallExpression,
  store: ResolutionStore,
  statesSlots?: SlotsHeard,
) {
  const { originatesFrom, anchors } = storeReads(store);
  return invocationContextFor(
    call,
    store,
    originatesFrom,
    anchors,
    undefined,
    statesSlots === undefined ? undefined : { listen: statesSlots },
  );
}

function recognizeAll(
  sourceFile: SourceFile,
  statesSlots?: SlotsHeard,
  pack: PatternPack = prismaFramework(),
): Effect[] {
  const recognizer = pack.invocationRecognizers?.[0] ?? raise("no recognizer");
  const store = ResolutionStore.forPacks([pack]);
  const effects: Effect[] = [];
  sourceFile.forEachDescendant((node) => {
    if (!Node.isCallExpression(node)) {
      return;
    }
    const emitted = recognizer(node, contextFor(node, store, statesSlots));
    if (emitted !== null) {
      effects.push(...emitted);
    }
  });
  return effects;
}

/** Each slot the recognizer states in a file, with the operation of its effect. */
function slotsSaid(sourceFile: SourceFile): unknown[] {
  const said: unknown[] = [];
  recognizeAll(sourceFile, (effect, slots) => {
    const operation =
      effect.type === "interaction" &&
      effect.interaction.class === "storage-access"
        ? effect.interaction.operation
        : null;
    for (const one of slots) {
      said.push([operation, one.slot, one.name, one.value.asArg()]);
    }
  });
  return said;
}

const named = (name: string) => ({ kind: "identifier", name });

/** What the pack's access recognizers, the raw SQL ones, find in a file. */
function accessEffectsIn(sourceFile: SourceFile): Effect[] {
  const pack = prismaFramework();
  const recognizers = pack.accessRecognizers ?? [];
  const store = ResolutionStore.forPacks([pack]);
  const { originatesFrom, anchors } = storeReads(store);
  const effects: Effect[] = [];
  sourceFile.forEachDescendant((node) => {
    if (
      !Node.isCallExpression(node) &&
      !Node.isTaggedTemplateExpression(node)
    ) {
      return;
    }
    const ctx = accessContextFor(
      node,
      sourceFile,
      store,
      originatesFrom,
      anchors,
    );
    for (const recognizer of recognizers) {
      const emitted = recognizer(node, ctx);
      if (emitted !== null) {
        effects.push(...emitted);
      }
    }
  });
  return effects;
}

function storageEffectsOf(effects: Effect[]): Array<
  Extract<Effect, { type: "interaction" }> & {
    interaction: { class: "storage-access" };
  }
> {
  const out: Array<
    Extract<Effect, { type: "interaction" }> & {
      interaction: { class: "storage-access" };
    }
  > = [];
  for (const e of effects) {
    if (e.type === "interaction" && e.interaction.class === "storage-access") {
      out.push(
        e as Extract<Effect, { type: "interaction" }> & {
          interaction: { class: "storage-access" };
        },
      );
    }
  }
  return out;
}

describe("prisma recognizer: happy path", () => {
  it("recognizes findUnique with explicit select", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function getUser(id: number) {
        return await db.user.findUnique({
          where: { id },
          select: { id: true, email: true, name: true },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses).toHaveLength(1);
    const access = accesses[0] ?? raise("no access");
    expect(access.interaction).toMatchObject({
      class: "storage-access",
      kind: "read",
      operation: "findUnique",
      selector: ["id"],
    });
    expect(new Set(access.interaction.fields)).toEqual(
      new Set(["id", "email", "name"]),
    );
    expect(access.binding.semantics).toMatchObject({
      name: "storage",
      storageSystem: "postgresql",
      scope: "default",
      container: "User",
    });
  });

  it("capitalizes the first letter of the model name to match the schema", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function getPost() {
        return await db.post.findMany({});
      }
    `);
    const access =
      storageEffectsOf(recognizeAll(file))[0] ?? raise("no access");
    expect(access.binding.semantics).toMatchObject({ container: "Post" });
  });

  it("records default-shape (fields=['*']) when no select/include given", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function getUserByEmail(email: string) {
        return await db.user.findUnique({ where: { email } });
      }
    `);
    const access =
      storageEffectsOf(recognizeAll(file))[0] ?? raise("no access");
    expect(access.interaction).toMatchObject({
      kind: "read",
      fields: ["*"],
      selector: ["email"],
    });
  });

  it("reads findUniqueOrThrow and findFirstOrThrow the way it reads findUnique and findFirst", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function getUser(id: number, email: string) {
        await db.user.findUniqueOrThrow({ where: { id }, select: { name: true } });
        await db.user.findFirstOrThrow({ where: { email } });
      }
    `);
    expect(
      storageEffectsOf(recognizeAll(file)).map((one) => one.interaction),
    ).toEqual([
      {
        class: "storage-access",
        kind: "read",
        fields: ["name"],
        operation: "findUniqueOrThrow",
        selector: ["id"],
      },
      {
        class: "storage-access",
        kind: "read",
        fields: ["*"],
        operation: "findFirstOrThrow",
        selector: ["email"],
      },
    ]);
  });

  it("records the whole record when a query includes a relation", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function getArticle(slug: string) {
        return await db.article.findUnique({
          where: { slug },
          include: { author: true, tagList: true },
        });
      }
    `);
    const access =
      storageEffectsOf(recognizeAll(file))[0] ?? raise("no access");
    // Prisma returns every column of the article beside the relations,
    // so the columns are read even though nothing asks for them by name.
    expect(access.interaction).toMatchObject({
      kind: "read",
      fields: ["*"],
      selector: ["slug"],
    });
  });

  it("reads the model a nested select points at, through the relation", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function getComments(slug: string) {
        return await db.article.findUnique({
          where: { slug },
          include: {
            comments: { select: { id: true, body: true } },
          },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses).toHaveLength(2);
    expect(accesses[1]?.interaction).toMatchObject({
      kind: "read",
      fields: ["id", "body"],
      relationPath: ["comments"],
      operation: "findUnique",
    });
    // The relation says which field, and the contract says which model,
    // so the binding stays on the model the query addressed.
    expect(accesses[1]?.binding.semantics).toMatchObject({
      container: "Article",
    });
  });

  it("reads a relation asked for through another relation", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function getComments(slug: string) {
        return await db.article.findUnique({
          where: { slug },
          include: {
            comments: {
              select: {
                body: true,
                author: { select: { username: true } },
              },
            },
          },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses.map((a) => a.interaction.relationPath)).toEqual([
      undefined,
      ["comments"],
      ["comments", "author"],
    ]);
    expect(accesses[2]?.interaction.fields).toEqual(["username"]);
  });

  it("reads the whole related record when an include asks for no fields", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function getArticle(slug: string) {
        return await db.article.findUnique({
          where: { slug },
          include: { comments: true },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses).toHaveLength(2);
    expect(accesses[1]?.interaction).toMatchObject({
      kind: "read",
      fields: ["*"],
      relationPath: ["comments"],
    });
  });

  it("leaves a column asked for by name out of the relations", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function getUser(id: number) {
        return await db.user.findUnique({
          where: { id },
          select: { id: true, email: true },
        });
      }
    `);
    expect(storageEffectsOf(recognizeAll(file))).toHaveLength(1);
  });

  it("reads the relation a write asks for back", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function addComment(body: string) {
        return await db.comment.create({
          data: { body },
          include: { author: { select: { username: true } } },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses).toHaveLength(2);
    expect(accesses[0]?.interaction).toMatchObject({
      kind: "write",
      fields: ["body"],
    });
    expect(accesses[1]?.interaction).toMatchObject({
      kind: "read",
      fields: ["username"],
      relationPath: ["author"],
    });
  });

  it("writes the model a nested connectOrCreate inserts into", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function createArticle(title: string) {
        return await db.article.create({
          data: {
            title,
            tagList: {
              connectOrCreate: [{ create: { name: "ts" }, where: { name: "ts" } }],
            },
          },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses).toHaveLength(3);
    expect(accesses[1]?.interaction).toMatchObject({
      kind: "write",
      fields: ["name"],
      relationPath: ["tagList"],
      operation: "connectOrCreate",
    });
    expect(accesses[1]?.binding.semantics).toMatchObject({
      container: "Article",
    });
  });

  it("keeps a relation out of the columns the call itself writes", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function addComment(body: string, articleId: number) {
        return await db.comment.create({
          data: { body, article: { connect: { id: articleId } } },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses[0]?.interaction).toMatchObject({
      kind: "write",
      fields: ["body"],
      operation: "create",
    });
  });

  it("writes a relation's key, unnamed, for an operation that moves a join", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function favorite(slug: string, id: number) {
        await db.article.update({
          where: { slug },
          data: { favoritedBy: { connect: { id } } },
        });
        await db.article.update({
          where: { slug },
          data: { favoritedBy: { disconnect: { id } } },
        });
        await db.article.update({
          where: { slug },
          data: { tagList: { set: [] } },
        });
      }
    `);
    const moves = storageEffectsOf(recognizeAll(file)).filter(
      (access) => access.interaction.relationPath !== undefined,
    );
    // A connect and a disconnect also read the row they join by its `id`.
    expect(moves.map((access) => access.interaction)).toEqual([
      {
        class: "storage-access",
        kind: "read",
        fields: [],
        selector: ["id"],
        relationPath: ["favoritedBy"],
        operation: "connect",
      },
      {
        class: "storage-access",
        kind: "write",
        fields: [],
        relationPath: ["favoritedBy"],
        relationKey: true,
        operation: "connect",
      },
      {
        class: "storage-access",
        kind: "read",
        fields: [],
        selector: ["id"],
        relationPath: ["favoritedBy"],
        operation: "disconnect",
      },
      {
        class: "storage-access",
        kind: "write",
        fields: [],
        relationPath: ["favoritedBy"],
        relationKey: true,
        operation: "disconnect",
      },
      {
        class: "storage-access",
        kind: "write",
        fields: [],
        relationPath: ["tagList"],
        relationKey: true,
        operation: "set",
      },
    ]);
  });

  it("writes both the row a connectOrCreate inserts and the key it sets", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function createArticle(title: string) {
        return await db.article.create({
          data: {
            title,
            tagList: {
              connectOrCreate: [{ create: { name: "ts" }, where: { name: "ts" } }],
            },
          },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses[1]?.interaction).toMatchObject({
      kind: "write",
      fields: ["name"],
      selector: ["name"],
      relationPath: ["tagList"],
      operation: "connectOrCreate",
    });
    expect(accesses[2]?.interaction).toMatchObject({
      kind: "write",
      fields: [],
      relationPath: ["tagList"],
      relationKey: true,
      operation: "connectOrCreate",
    });
    expect(accesses[2]?.interaction.selector).toBeUndefined();
  });

  it("picks a nested update's and upsert's rows by their where, and a delete's by its payload", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function edit(id: number, commentId: number) {
        await db.article.update({
          where: { id },
          data: {
            comments: {
              update: { where: { id: commentId }, data: { body: "b" } },
              updateMany: { where: { draft: true }, data: { draft: false } },
              upsert: {
                where: { id: commentId },
                create: { body: "c" },
                update: { body: "u" },
              },
              delete: [{ id: commentId }, { slug: "s" }],
              deleteMany: {},
            },
            author: { update: { bio: "b" } },
          },
        });
      }
    `);
    const nested = storageEffectsOf(recognizeAll(file))
      .filter(
        (access) =>
          access.interaction.relationPath !== undefined &&
          access.interaction.relationKey !== true,
      )
      .map((access) => [
        access.interaction.operation,
        access.interaction.relationPath?.join("."),
        access.interaction.selector,
      ]);
    expect(nested).toEqual([
      ["update", "comments", ["id"]],
      ["updateMany", "comments", ["draft"]],
      ["upsert", "comments", ["id"]],
      ["delete", "comments", ["id", "slug"]],
      ["deleteMany", "comments", undefined],
      // A single relation's update passes the row itself, with no where.
      ["update", "author", undefined],
    ]);
  });

  it("looks nothing up for a set that joins no rows or a disconnect of a single relation", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function clear(id: number) {
        await db.article.update({
          where: { id },
          data: { tagList: { set: [] }, author: { disconnect: true } },
        });
      }
    `);
    expect(
      storageEffectsOf(recognizeAll(file))
        .filter((access) => access.interaction.relationPath !== undefined)
        .map((access) => access.interaction.kind),
    ).toEqual(["write", "write"]);
  });

  it("writes `operation` before `selector` and `relationPath`, the order every storage access uses", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function retag(id: number) {
        return await db.article.update({
          where: { id },
          data: { tagList: { connectOrCreate: [{ create: { name: "ts" } }] } },
          include: { author: true },
        });
      }
    `);
    expect(
      storageEffectsOf(recognizeAll(file)).map((access) =>
        Object.keys(access.interaction),
      ),
    ).toEqual([
      ["class", "kind", "fields", "operation", "selector"],
      ["class", "kind", "fields", "operation", "relationPath"],
      ["class", "kind", "fields", "operation", "relationPath"],
      ["class", "kind", "fields", "operation", "relationPath", "relationKey"],
    ]);
  });

  it("writes the columns a callback written at the call builds for each row", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function createArticle(title: string, tags: string[]) {
        return await db.article.create({
          data: {
            title,
            tagList: {
              connectOrCreate: tags.map((tag: string) => ({
                create: { name: tag },
                where: { name: tag },
              })),
            },
          },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses[1]?.interaction).toMatchObject({
      kind: "write",
      fields: ["name"],
      relationPath: ["tagList"],
    });
  });

  it("writes the whole row when the nested payload arrives as a parameter", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function createArticle(title: string, rows: unknown[]) {
        return await db.article.create({
          data: { title, tagList: { create: rows } },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses[1]?.interaction).toMatchObject({
      kind: "write",
      fields: ["*"],
      relationPath: ["tagList"],
      operation: "create",
    });
  });

  it("leaves a scalar written the long way to the contract as well", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function retitle(id: number) {
        await db.article.update({
          where: { id },
          data: { title: { set: "new" } },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses[0]?.interaction.fields).toEqual([]);
    expect(accesses[1]?.interaction).toMatchObject({
      fields: [],
      relationPath: ["title"],
      relationKey: true,
      operation: "set",
    });
  });

  it("states the value under `where` and under the payload for each column", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function rename(id: number, name: string) {
        await db.user.update({ where: { id }, data: { name, extra: 1 } });
      }
      async function lookUp(email: string) {
        await db.user.findUnique({ where: { email } });
      }
    `);
    expect(slotsSaid(file)).toEqual([
      ["update", "selector", "id", named("id")],
      ["update", "field", "name", named("name")],
      ["update", "field", "extra", { kind: "number", value: 1 }],
      ["findUnique", "selector", "email", named("email")],
    ]);
  });

  it("reads a relation filter as a read of the related rows, and leaves it out of the selector", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function list(tier: string, since: Date) {
        return await db.user.findMany({
          where: {
            tier,
            createdAt: { gte: since },
            status: { not: { in: ["banned"] } },
            profile: { verified: true },
            posts: { some: { published: true, author: { name: "a" } } },
            team: { is: { active: true } },
          },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses[0]?.interaction.selector).toEqual([
      "tier",
      "createdAt",
      "status",
    ]);
    expect(
      accesses
        .slice(1)
        .map((a) => [a.interaction.relationPath, a.interaction.fields]),
    ).toEqual([
      [["profile"], ["verified"]],
      [["posts"], ["published"]],
      [["posts", "author"], ["name"]],
      [["team"], ["active"]],
    ]);
  });

  it("picks an include's rows by its where, and reads a relation filter in it", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function owners(id: string) {
        return await db.project.findUnique({
          where: { id },
          include: {
            users: {
              where: { role: "owner", notificationPreference: { linkUsageSummary: true } },
            },
          },
        });
      }
    `);
    const nested = storageEffectsOf(recognizeAll(file))
      .slice(1)
      .map((a) => [
        a.interaction.relationPath,
        a.interaction.fields,
        a.interaction.selector,
      ]);
    expect(nested).toEqual([
      [["users"], ["*"], ["role"]],
      [["users", "notificationPreference"], ["linkUsageSummary"], undefined],
    ]);
  });

  it("reads AND, OR and NOT as the columns and relation filters they combine", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function list() {
        return await db.user.findMany({
          where: {
            OR: [{ tier: "pro" }, { profile: { verified: true } }],
            NOT: { banned: true },
            AND: [{ tier: "pro" }],
          },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(
      accesses.map((a) => [
        a.interaction.selector,
        a.interaction.relationPath,
        a.interaction.fields,
      ]),
    ).toEqual([
      [["tier", "banned"], undefined, ["*"]],
      [undefined, ["profile"], ["verified"]],
    ]);
  });

  it("reads a compound unique key with no schema as the columns its name spells", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function find(domain: string, key: string, userId: string, projectId: string) {
        await db.link.findUnique({ where: { domain_key: { domain, key } } });
        await db.projectUser.update({
          where: { userId_projectId: { projectId, userId } },
          data: { role: "owner" },
        });
        return await db.link.findMany({
          where: { owner_profile: { verified: true } },
        });
      }
    `);
    expect(
      storageEffectsOf(recognizeAll(file)).map((a) => [
        a.interaction.selector,
        a.interaction.relationPath,
        a.interaction.fields,
      ]),
    ).toEqual([
      [["domain", "key"], undefined, ["*"]],
      [["projectId", "userId"], undefined, ["role"]],
      // A relation whose name spells nothing under it stays a relation filter.
      [undefined, undefined, ["*"]],
      [undefined, ["owner_profile"], ["verified"]],
    ]);
  });

  it("reads AND, OR and NOT in a nested operation's where, and a relation filter there as a read", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function tidy(id: number, commentId: number) {
        await db.article.update({
          where: { id },
          data: {
            comments: {
              updateMany: {
                where: { OR: [{ draft: true }, { archived: true }] },
                data: { hidden: true },
              },
              deleteMany: { NOT: { pinned: true } },
              update: {
                where: { id: commentId, author: { banned: false } },
                data: { body: "b" },
              },
            },
          },
        });
      }
    `);
    expect(
      storageEffectsOf(recognizeAll(file))
        .filter((a) => a.interaction.relationPath !== undefined)
        .map((a) => [
          a.interaction.kind,
          a.interaction.operation,
          a.interaction.relationPath?.join("."),
          a.interaction.fields,
          a.interaction.selector,
        ]),
    ).toEqual([
      ["write", "updateMany", "comments", ["hidden"], ["draft", "archived"]],
      ["write", "deleteMany", "comments", ["*"], ["pinned"]],
      ["write", "update", "comments", ["body"], ["id"]],
      ["read", "update", "comments.author", ["banned"], undefined],
    ]);
  });

  it("states the value a name's object was written with, and none for a column a read selects", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function rename(id: number, name: string) {
        const where = { id };
        await db.user.update({ where, data: { name } });
        await db.user.findUnique({ where, select: { email: true } });
      }
    `);
    expect(slotsSaid(file)).toEqual([
      ["update", "selector", "id", named("id")],
      ["update", "field", "name", named("name")],
      ["findUnique", "selector", "id", named("id")],
    ]);
  });

  it("follows a name to the options and to each object written under them", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function listUsers(email: string) {
        const where = { email, deletedAt: null };
        const args = { where, select: { id: true, name: true } };
        return await db.user.findMany(args);
      }
    `);
    const access =
      storageEffectsOf(recognizeAll(file))[0] ?? raise("no access");
    expect(access.interaction).toMatchObject({
      fields: ["id", "name"],
      selector: ["email", "deletedAt"],
    });
  });

  it("reads a spread in the place the source writes it", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      const live = { deletedAt: null };
      const stamped = { updatedAt: "now" };
      async function rename(id: number, name: string) {
        return await db.user.update({
          where: { ...live, id },
          data: { ...stamped, name },
        });
      }
    `);
    const access =
      storageEffectsOf(recognizeAll(file))[0] ?? raise("no access");
    expect(access.interaction).toMatchObject({
      fields: ["updatedAt", "name"],
      selector: ["deletedAt", "id"],
    });
  });

  it("reads the object a project function returns", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      function liveUser(id: number) {
        return { id, deletedAt: null };
      }
      async function getUser(id: number) {
        return await db.user.findFirst({ where: liveUser(id) });
      }
    `);
    const access =
      storageEffectsOf(recognizeAll(file))[0] ?? raise("no access");
    expect(access.interaction.selector).toEqual(["id", "deletedAt"]);
  });

  it("writes the columns a callback passed by name builds for each row", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      const toTag = (name: string) => ({ name });
      async function createArticle(title: string, tags: string[]) {
        return await db.article.create({
          data: { title, tagList: { create: tags.map(toTag) } },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses[1]?.interaction).toMatchObject({
      fields: ["name"],
      relationPath: ["tagList"],
      operation: "create",
    });
  });

  it("reads a relation however deep the select nests it", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function deep(id: number) {
        return await db.user.findUnique({
          where: { id },
          select: {
            a: { select: { b: { select: { c: { select: {
              d: { select: { e: { select: { id: true } } } },
            } } } } } },
          },
        });
      }
    `);
    const deepest = storageEffectsOf(recognizeAll(file)).at(-1);
    expect(deepest?.interaction).toMatchObject({
      fields: ["id"],
      relationPath: ["a", "b", "c", "d", "e"],
    });
  });

  it("reads an empty select as a read of no column", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function exists(id: number) {
        return await db.user.findUnique({ where: { id }, select: {} });
      }
    `);
    const access =
      storageEffectsOf(recognizeAll(file))[0] ?? raise("no access");
    expect(access.interaction.fields).toEqual([]);
  });

  it("keeps a write whose payload nobody could read as the whole row", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function createArticle(payload: any) {
        return await db.article.create({ data: payload });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses[0]?.interaction).toMatchObject({
      kind: "write",
      fields: ["*"],
    });
  });

  it("writes a model reached through two nested creates", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function createUser(email: string) {
        return await db.user.create({
          data: {
            email,
            profile: {
              create: {
                bio: "hi",
                avatar: { create: { url: "u" } },
              },
            },
          },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file)).filter(
      (a) => a.interaction.relationKey !== true,
    );
    expect(accesses.map((a) => a.interaction.relationPath)).toEqual([
      undefined,
      ["profile"],
      ["profile", "avatar"],
    ]);
    expect(accesses[1]?.interaction.fields).toEqual(["bio", "avatar"]);
    expect(accesses[2]?.interaction.fields).toEqual(["url"]);
  });

  it("writes the key a nested create sets, as a connect does", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function createUser(email: string) {
        return await db.user.create({
          data: {
            email,
            posts: { createMany: { data: [{ title: "a" }] } },
            profile: { create: { bio: "hi" } },
            settings: { upsert: { create: { theme: "dark" }, update: {} } },
          },
        });
      }
    `);
    const keys = storageEffectsOf(recognizeAll(file))
      .filter((a) => a.interaction.relationKey === true)
      .map((a) => [
        a.interaction.relationPath?.join("."),
        a.interaction.operation,
      ]);
    expect(keys).toEqual([
      ["posts", "createMany"],
      ["profile", "create"],
      ["settings", "upsert"],
    ]);
  });

  it("takes a nested update's fields from its data, and an upsert's from both", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function editComments(id: number) {
        await db.article.update({
          where: { id },
          data: {
            comments: { update: { where: { id }, data: { body: "b" } } },
          },
        });
        await db.article.update({
          where: { id },
          data: {
            author: { upsert: { create: { email: "e" }, update: { bio: "b" } } },
          },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses[1]?.interaction).toMatchObject({
      fields: ["body"],
      relationPath: ["comments"],
      operation: "update",
    });
    expect(accesses[3]?.interaction).toMatchObject({
      fields: ["email", "bio"],
      relationPath: ["author"],
      operation: "upsert",
    });
  });

  it("takes a nested update against a single relation as the row itself", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function editAuthor(id: number) {
        await db.article.update({
          where: { id },
          data: { author: { update: { bio: "b" } } },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses[1]?.interaction).toMatchObject({
      fields: ["bio"],
      relationPath: ["author"],
      operation: "update",
    });
  });

  it("writes the whole row for a nested delete", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function dropComment(id: number, commentId: number) {
        await db.article.update({
          where: { id },
          data: { comments: { delete: { id: commentId } } },
        });
      }
    `);
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses[1]?.interaction).toMatchObject({
      kind: "write",
      fields: ["*"],
      relationPath: ["comments"],
      operation: "delete",
    });
  });

  it("records default-shape when the call takes no arguments (count)", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function countUsers() {
        return await db.user.count();
      }
    `);
    const access =
      storageEffectsOf(recognizeAll(file))[0] ?? raise("no access");
    expect(access.interaction).toMatchObject({
      kind: "read",
      fields: ["*"],
      operation: "count",
    });
    expect(access.interaction.selector).toBeUndefined();
  });

  it("recognizes create with data fields", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function createUser(email: string, name: string) {
        return await db.user.create({ data: { email, name } });
      }
    `);
    const access =
      storageEffectsOf(recognizeAll(file))[0] ?? raise("no access");
    expect(access.interaction).toMatchObject({
      kind: "write",
      operation: "create",
    });
    expect(new Set(access.interaction.fields)).toEqual(
      new Set(["email", "name"]),
    );
  });

  it("merges create + update fields for upsert", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function upsertUser(id: number, email: string, name: string) {
        return await db.user.upsert({
          where: { id },
          create: { email, name },
          update: { name },
        });
      }
    `);
    const access =
      storageEffectsOf(recognizeAll(file))[0] ?? raise("no access");
    expect(access.interaction.kind).toBe("write");
    expect(new Set(access.interaction.fields)).toEqual(
      new Set(["email", "name"]),
    );
    expect(access.interaction.selector).toEqual(["id"]);
  });

  it("handles deep receiver chains (ctx.prisma.user.findMany)", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const ctx = { prisma: new PrismaClient() };
      async function go() {
        return await ctx.prisma.user.findMany({});
      }
    `);
    const access =
      storageEffectsOf(recognizeAll(file))[0] ?? raise("no access");
    expect(access.binding.semantics).toMatchObject({ container: "User" });
    expect(access.interaction.operation).toBe("findMany");
  });

  it("recognizes a call through a project subclass of PrismaClient", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      class PrismaService extends PrismaClient {
        async onModuleInit() {}
      }
      class UserService {
        constructor(private readonly prismaService: PrismaService) {}
        async users() {
          return await this.prismaService.user.findMany({});
        }
      }
    `);
    const access =
      storageEffectsOf(recognizeAll(file))[0] ?? raise("no access");
    expect(access.binding.semantics).toMatchObject({ container: "User" });
    expect(access.interaction.operation).toBe("findMany");
  });

  it.each([
    ["an intersection", "PrismaClient & { tenant: string }"],
    ["an optional", "PrismaClient | undefined"],
    ["an alias of an intersection", "Db"],
    ["an alias of an optional", "MaybeDb"],
  ])("recognizes a client typed as %s", (_, typed) => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      type Db = PrismaClient & { tenant: string };
      type MaybeDb = Db | undefined;
      declare const db: ${typed};
      async function go() {
        return await db!.user.findMany({});
      }
    `);
    const access =
      storageEffectsOf(recognizeAll(file))[0] ?? raise("no access");
    expect(access.binding.semantics).toMatchObject({ container: "User" });
    expect(access.interaction.operation).toBe("findMany");
  });

  it("threads scope and storageSystem options into emitted effects", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function go() {
        return await db.user.findMany({});
      }
    `);
    const pack = prismaFramework({ scope: "tenants", storageSystem: "mysql" });
    const access =
      storageEffectsOf(recognizeAll(file, undefined, pack))[0] ??
      raise("no access");
    expect(access.binding.semantics).toMatchObject({
      storageSystem: "mysql",
      scope: "tenants",
    });
  });
});

describe("prisma recognizer: rejection cases", () => {
  it("ignores calls on non-PrismaClient receivers", () => {
    const file = makeProject(`
      // Locally-defined type that LOOKS like Prisma but isn't from @prisma/client
      class FakeClient {
        user = {
          findMany: async (_args: unknown) => ({}),
        };
      }
      const db = new FakeClient();
      async function go() {
        return await db.user.findMany({});
      }
    `);
    expect(storageEffectsOf(recognizeAll(file))).toEqual([]);
  });

  it("ignores Prisma calls whose method isn't a known operation", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function go() {
        // .then exists on every Promise but isn't a Prisma op
        return await db.user.findMany({}).then((rs) => rs);
      }
    `);
    // Only the findMany should match; .then doesn't.
    const accesses = storageEffectsOf(recognizeAll(file));
    expect(accesses).toHaveLength(1);
    expect(accesses[0]?.interaction.operation).toBe("findMany");
  });

  it("ignores chains shorter than 3 segments (no delegate)", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function go() {
        // Hypothetical short chain: doesn't match the shape
        return await (db as unknown as { findMany: () => Promise<unknown> }).findMany();
      }
    `);
    expect(storageEffectsOf(recognizeAll(file))).toEqual([]);
  });
});

describe("prisma pack metadata", () => {
  it("declares correct pack identity (no discovery, no terminals, recognizer present)", () => {
    const pack = prismaFramework();
    expect(pack.name).toBe("prisma");
    expect(pack.protocol).toBe("in-process");
    expect(pack.discovery).toEqual([]);
    expect(pack.terminals).toEqual([]);
    expect(pack.invocationRecognizers).toHaveLength(1);
  });

  it("says which package its generator writes and which file it leaves beside a client", () => {
    expect(prismaFramework().generatedModules).toMatchObject({
      of: "@prisma/client",
      markers: ["schema.prisma"],
    });
  });
});

describe("the ops a call is read with", () => {
  it("are the ops over the store's facts, which follow a name to its object", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      const db = new PrismaClient();
      async function getUser(id: number) {
        const where = { id };
        return await db.user.findUnique({ where });
      }
    `);
    const call =
      file
        .getDescendantsOfKind(SyntaxKind.CallExpression)
        .find(
          (node) => node.getExpression().getText() === "db.user.findUnique",
        ) ?? raise("no call");
    const store = ResolutionStore.forPacks([prismaFramework()]);
    const where = contextFor(call, store).ops.valueAt(0)?.property("where");

    expect(where?.object).toBeTypeOf("function");
    expect(
      where
        ?.object?.()
        ?.entries("nothing")
        .map((entry) => entry.key),
    ).toEqual(["id"]);
  });
});

describe("a client a generator wrote into the project", () => {
  // The schema beside the client is a file on disk, so this cannot be
  // an in-memory project.
  let root: string;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-prisma-generated-"));
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.mkdirSync(path.join(root, "generated/client"), { recursive: true });
    fs.writeFileSync(path.join(root, "generated/client/schema.prisma"), "");
    fs.writeFileSync(
      path.join(root, "generated/client/index.d.ts"),
      `export interface UserDelegate {
         findUnique(args: { where: { id?: number }; select?: Record<string, boolean> }): Promise<unknown>;
       }
       export declare class PrismaClient { readonly user: UserDelegate; }`,
    );
    fs.writeFileSync(
      path.join(root, "src/api.ts"),
      `import { PrismaClient } from "../generated/client/index.js";
       const db = new PrismaClient();
       export const read = () => db.user.findUnique({ where: { id: 1 }, select: { id: true } });`,
    );
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("recognizes a read through the client the generator wrote", () => {
    const project = createFixtureProject(root, "src/*.ts");
    const sourceFile = project.getSourceFileOrThrow(
      path.join(root, "src/api.ts"),
    );
    const effects = recognizeAll(sourceFile);

    expect(effects).toHaveLength(1);
    const effect = effects[0] as Effect;
    if (effect.type !== "interaction") {
      throw new Error(`expected an interaction, got ${effect.type}`);
    }
    expect(effect.binding.semantics).toMatchObject({ container: "User" });
    expect(effect.interaction).toMatchObject({ kind: "read", fields: ["id"] });
  });
});

describe("the storage system a project's schema declares", () => {
  let root: string;

  const CLIENT_TYPES = `
    export interface AccountDelegate {
      findUnique(args: { where: { id?: number }; select?: Record<string, boolean> }): Promise<unknown>;
    }
    export declare class PrismaClient {
      readonly account: AccountDelegate;
      $queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
    }`;

  const CALLER = `
    import { PrismaClient } from "@prisma/client";
    const db = new PrismaClient();
    export const read = () => db.account.findUnique({ where: { id: 1 }, select: { id: true } });
    export const raw = () => db.$queryRaw\`SELECT id FROM accounts\`;`;

  function writeProject(dir: string, schema: string | null): void {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "node_modules/@prisma/client"), {
      recursive: true,
    });
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    fs.writeFileSync(
      path.join(dir, "node_modules/@prisma/client/index.d.ts"),
      CLIENT_TYPES,
    );
    fs.writeFileSync(path.join(dir, "src/api.ts"), CALLER);
    if (schema !== null) {
      fs.mkdirSync(path.join(dir, "prisma"), { recursive: true });
      fs.writeFileSync(path.join(dir, "prisma/schema.prisma"), schema);
    }
  }

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-prisma-datasource-"));
    writeProject(
      path.join(root, "example"),
      `datasource db {
         provider = "sqlite"
         url      = "file:./dev.db"
       }
       model Account {
         id Int @id
       }`,
    );
    writeProject(path.join(root, "unschemed"), null);

    // A schema folder that package.json points at, with a subfolder whose
    // name ends in .prisma beside the file that has the datasource.
    const split = path.join(root, "split");
    writeProject(split, null);
    fs.writeFileSync(
      path.join(split, "package.json"),
      JSON.stringify({ prisma: { schema: "db" } }),
    );
    fs.mkdirSync(path.join(split, "db/archive.prisma"), { recursive: true });
    fs.writeFileSync(
      path.join(split, "db/main.prisma"),
      `datasource db {\n  provider = "mysql"\n}`,
    );

    // A schema folder Prisma does not look in, which only the project's
    // `prisma generate` script points at.
    const scripted = path.join(root, "scripted");
    writeProject(scripted, null);
    fs.writeFileSync(
      path.join(scripted, "package.json"),
      JSON.stringify({
        scripts: {
          "prisma:generate":
            "dotenv-flow -e .env -- prisma generate --schema=./prisma/schema",
        },
      }),
    );
    fs.mkdirSync(path.join(scripted, "prisma/schema"), { recursive: true });
    fs.writeFileSync(
      path.join(scripted, "prisma/schema/schema.prisma"),
      `datasource db {\n  provider = "mysql"\n}`,
    );
    fs.writeFileSync(
      path.join(scripted, "prisma/schema/account.prisma"),
      "model Account {\n  id Int @id\n}",
    );
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function systemsIn(project: string): (string | null)[] {
    const fixture = createFixtureProject(path.join(root, project), "src/*.ts");
    const sourceFile = fixture.getSourceFileOrThrow(
      path.join(root, project, "src/api.ts"),
    );
    const effects = [
      ...recognizeAll(sourceFile),
      ...accessEffectsIn(sourceFile),
    ];
    return effects.map((effect) =>
      effect.type === "interaction" &&
      effect.binding.semantics.name === "storage"
        ? effect.binding.semantics.storageSystem
        : "none",
    );
  }

  it("binds typed and raw calls to the datasource the schema declares", () => {
    expect(systemsIn("example")).toEqual(["sqlite", "sqlite"]);
  });

  it("falls back to postgresql in a project with no schema", () => {
    expect(systemsIn("unschemed")).toEqual(["postgresql", "postgresql"]);
  });

  it("reads the datasource out of a schema folder, past an entry it cannot read", () => {
    expect(systemsIn("split")).toEqual(["mysql", "mysql"]);
  });

  it("finds the schema folder a prisma generate script passes with --schema", () => {
    expect(systemsIn("scripted")).toEqual(["mysql", "mysql"]);
  });
});

describe("the compound unique keys a project's schema declares", () => {
  let root: string;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-prisma-compound-"));
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.mkdirSync(path.join(root, "prisma"), { recursive: true });
    fs.mkdirSync(path.join(root, "node_modules/@prisma/client"), {
      recursive: true,
    });
    fs.writeFileSync(path.join(root, "package.json"), "{}");
    fs.writeFileSync(
      path.join(root, "node_modules/@prisma/client/index.d.ts"),
      `export declare class PrismaClient {
         readonly link: any;
         readonly project: any;
       }`,
    );
    fs.writeFileSync(
      path.join(root, "prisma/schema.prisma"),
      `datasource db {
         provider = "postgresql"
         url      = env("DATABASE_URL")
       }
       model Link {
         id         String  @id
         domain     String
         key        String
         projectId  String
         externalId String
         project    Project @relation(fields: [projectId], references: [id])

         @@unique([domain, key])
         @@unique([projectId, externalId], name: "byExternal")
       }
       model Project {
         id    String        @id
         links Link[]
         users ProjectUser[]
       }
       model ProjectUser {
         userId    String
         projectId String
         project   Project @relation(fields: [projectId], references: [id])

         @@id([userId, projectId])
       }`,
    );
    fs.writeFileSync(
      path.join(root, "src/api.ts"),
      `import { PrismaClient } from "@prisma/client";
       const db = new PrismaClient();
       export async function run(lookup: { domain: string; key: string }, projectId: string, externalId: string, userId: string) {
         await db.link.findUnique({ where: { domain_key: lookup } });
         await db.link.findUnique({ where: { byExternal: { projectId, externalId } } });
         await db.project.update({
           where: { id: projectId },
           data: { users: { connect: { userId_projectId: { userId, projectId } } } },
         });
       }`,
    );
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("reads a key by the fields the schema gives it, under a name of its own or through a relation", () => {
    const fixture = createFixtureProject(root, "src/*.ts");
    const sourceFile = fixture.getSourceFileOrThrow(
      path.join(root, "src/api.ts"),
    );
    expect(
      storageEffectsOf(recognizeAll(sourceFile)).map((a) => [
        a.interaction.operation,
        a.interaction.selector,
        a.interaction.relationPath,
      ]),
    ).toEqual([
      // The schema says which fields a key combines when the value under
      // it cannot be read.
      ["findUnique", ["domain", "key"], undefined],
      ["findUnique", ["projectId", "externalId"], undefined],
      ["update", ["id"], undefined],
      ["connect", ["userId", "projectId"], ["users"]],
      ["connect", undefined, ["users"]],
    ]);
  });
});

describe("prisma raw SQL", () => {
  function rawEffects(source: string): Effect[] {
    return accessEffectsIn(makeProject(source));
  }

  function storageOf(effect: Effect) {
    if (effect.type !== "interaction") {
      throw new Error(`expected an interaction, got ${effect.type}`);
    }
    const semantics = effect.binding.semantics;
    if (semantics.name !== "storage") {
      throw new Error(`expected storage, got ${semantics.name}`);
    }
    return { semantics, interaction: effect.interaction };
  }

  it("reads a query the client takes as a tagged template", () => {
    const effects = rawEffects(`
      import { PrismaClient } from "@prisma/client";
      const prisma = new PrismaClient();
      export async function activeUsers(tenant: string) {
        return prisma.$queryRaw\`SELECT id, email FROM users WHERE tenant_id = \${tenant}\`;
      }
    `);

    expect(effects).toHaveLength(1);
    const { semantics, interaction } = storageOf(effects[0]);
    expect(semantics).toMatchObject({ container: "users" });
    expect(interaction).toMatchObject({
      kind: "read",
      fields: ["id", "email"],
      selector: ["tenant_id"],
      operation: "$queryRaw",
    });
  });

  it("reads a write the client takes as a tagged template", () => {
    const effects = rawEffects(`
      import { PrismaClient } from "@prisma/client";
      const prisma = new PrismaClient();
      export async function touch(id: number) {
        return prisma.$executeRaw\`UPDATE users SET last_seen = NOW() WHERE id = \${id}\`;
      }
    `);

    expect(storageOf(effects[0]).interaction).toMatchObject({
      kind: "write",
      fields: ["last_seen"],
      selector: ["id"],
    });
  });

  it("reads the unsafe form, which takes the query as a string", () => {
    const effects = rawEffects(`
      import { PrismaClient } from "@prisma/client";
      const prisma = new PrismaClient();
      export async function all() {
        return prisma.$queryRawUnsafe("SELECT id FROM users");
      }
    `);

    expect(storageOf(effects[0]).semantics).toMatchObject({
      container: "users",
    });
  });

  it("leaves a tagged template that is not the client's alone", () => {
    expect(
      rawEffects(`
        import { PrismaClient } from "@prisma/client";
        const prisma = new PrismaClient();
        const other = { $queryRaw: (s: TemplateStringsArray) => s };
        export function get() {
          return other.$queryRaw\`SELECT id FROM users\`;
        }
      `),
    ).toEqual([]);
  });

  it("reads one statement that touches two tables as two effects", () => {
    const effects = rawEffects(`
      import { PrismaClient } from "@prisma/client";
      const prisma = new PrismaClient();
      export async function report() {
        return prisma.$queryRawUnsafe(
          "SELECT u.email, o.total FROM users u JOIN orders o ON o.user_id = u.id"
        );
      }
    `);

    expect(effects).toHaveLength(2);
    expect(
      effects.map((effect) => storageOf(effect).semantics.container),
    ).toEqual(["users", "orders"]);
  });

  it("prices both chains: the readers of a call's options and the store per project are code, and the rest is data", () => {
    expect(prismaFramework().declarations?.declarations).toEqual([
      {
        name: "postgresql",
        dataLinks: 4,
        functionLinks: ["relations", "selector", "fields", "system"],
        astLinks: [],
        example:
          "prisma.user.findMany({ where: { id: 1 }, select: { email: true } })",
      },
      {
        name: "postgresql",
        dataLinks: 2,
        functionLinks: ["system", "dialect"],
        astLinks: [],
        example: 'prisma.$queryRawUnsafe("SELECT id, email FROM users")',
      },
    ]);
  });

  it("states one store, the option, when it is given, and so reads no rule for it", () => {
    const stated = prismaFramework({ storageSystem: "mysql" });
    expect(
      stated.declarations?.declarations.map((one) => one.functionLinks),
    ).toEqual([["relations", "selector", "fields"], []]);
  });

  it("emits the effects its examples say they do", () => {
    const ran = runExamples(prismaFramework(), (code) => {
      const file = makeProject(`
        import { PrismaClient } from "@prisma/client";
        const prisma = new PrismaClient();
        export async function example() {
          return ${code};
        }
      `);
      return [...recognizeAll(file), ...accessEffectsIn(file)];
    });

    expect(
      ran.map(({ effects }) =>
        effects.map((effect) => {
          const { semantics, interaction } = storageOf(effect);
          return { container: semantics.container, interaction };
        }),
      ),
    ).toMatchObject([
      [
        {
          container: "User",
          interaction: {
            kind: "read",
            fields: ["email"],
            selector: ["id"],
            operation: "findMany",
          },
        },
      ],
      [
        {
          container: "users",
          interaction: {
            kind: "read",
            fields: ["id", "email"],
            operation: "$queryRawUnsafe",
          },
        },
      ],
    ]);
  });
});

describe("a run with no store", () => {
  it("reads a client by its type, and leaves alone one only the store could trace", () => {
    const file = makeProject(`
      import { PrismaClient } from "@prisma/client";
      class FakeClient {
        user = { findMany: async (_args: unknown) => ({}) };
      }
      const db = new PrismaClient();
      const fake = new FakeClient();
      declare const untyped: any;
      async function go() {
        await db.user.findMany({});
        await fake.user.findMany({});
        await untyped.user.findMany({});
      }
    `);
    const recognizer =
      prismaFramework().invocationRecognizers?.[0] ?? raise("no recognizer");
    const callees = file
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .flatMap((call) => recognizer(call, invocationContextFor(call)) ?? [])
      .map((effect) => (effect.type === "interaction" ? effect.callee : null));

    expect(callees).toEqual(["db.user.findMany"]);
  });
});

describe("the client a transaction hands its callback, with the client not installed", () => {
  /** The callee of every Prisma call the recognizer reads in `/jobs.ts`. */
  function calleesIn(source: string): (string | undefined)[] {
    const file = createTestProject().createSourceFile("/jobs.ts", source);
    return storageEffectsOf(recognizeAll(file)).map((effect) => effect.callee);
  }

  const CLIENT = `
    import { PrismaClient } from "@prisma/client";
    const db = new PrismaClient();
  `;

  it("reads the client an arrow written at the call is handed", () => {
    expect(
      calleesIn(`${CLIENT}
        export async function pause(id: string) {
          await db.$transaction(async (tx) => {
            await tx.campaign.update({ where: { id }, data: { status: "paused" } });
          });
        }
      `),
    ).toEqual(["tx.campaign.update"]);
  });

  it("reads the client a function expression is handed", () => {
    expect(
      calleesIn(`${CLIENT}
        export async function pause(id: string) {
          await db.$transaction(async function (tx) {
            return tx.campaign.findUnique({ where: { id } });
          });
        }
      `),
    ).toEqual(["tx.campaign.findUnique"]);
  });

  it("reads the client a callback passed by name is handed", () => {
    expect(
      calleesIn(`${CLIENT}
        async function pauseAll(tx) {
          await tx.campaign.updateMany({ data: { status: "paused" } });
        }
        const resumeAll = async (tx) => tx.campaign.updateMany({ data: { status: "active" } });
        export async function cycle() {
          await db.$transaction(pauseAll);
          await db.$transaction(resumeAll);
        }
      `),
    ).toEqual(["tx.campaign.updateMany", "tx.campaign.updateMany"]);
  });

  it("reads each call an array of calls passes on its own receiver", () => {
    expect(
      calleesIn(`${CLIENT}
        export async function swap(id: string) {
          await db.$transaction([
            db.campaign.delete({ where: { id } }),
            db.campaign.create({ data: { name: "next" } }),
          ]);
        }
      `),
    ).toEqual(["db.campaign.delete", "db.campaign.create"]);
  });

  it("leaves a callback alone when the transaction is not on a client, or the name is not its first parameter", () => {
    expect(
      calleesIn(`${CLIENT}
        const other = { $transaction: async (run) => run({}) };
        export async function go(id: string) {
          await other.$transaction(async (tx) => tx.campaign.findMany({}));
          await db.$transaction(async (tx, extra) => extra.campaign.findMany({}));
        }
      `),
    ).toEqual([]);
  });
});

describe("a client class the project extends, with the client not installed", () => {
  /** The containers the Prisma calls in `/users.ts` reach, with `/db.ts` as the client class. */
  function containersReached(db: string): Array<string | null> {
    const project = createTestProject();
    project.createSourceFile("/db.ts", db);
    const users = project.createSourceFile(
      "/users.ts",
      `
        import { Db } from "./db";
        export class Users {
          constructor(private readonly db: Db) {}
          list() { return this.db.user.findMany(); }
        }
      `,
    );
    const store = new ResolutionStore();
    const recognizer =
      prismaFramework().invocationRecognizers?.[0] ?? raise("no recognizer");
    return users
      .getDescendants()
      .filter((node): node is CallExpression => Node.isCallExpression(node))
      .flatMap(
        (call) => recognizer(call, invocationContextFor(call, store)) ?? [],
      )
      .map((effect) =>
        effect.type === "interaction" &&
        effect.binding.semantics.name === "storage"
          ? effect.binding.semantics.container
          : null,
      );
  }

  it("reads a call through a class that extends PrismaClient", () => {
    expect(
      containersReached(`
        import { PrismaClient } from "@prisma/client";
        export class Db extends PrismaClient {}
      `),
    ).toEqual(["User"]);
  });

  it("leaves a class alone that extends another library's client", () => {
    expect(
      containersReached(`
        import { PrismaClient } from "./fake";
        export class Db extends PrismaClient {}
      `),
    ).toEqual([]);
  });
});
