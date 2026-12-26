import { describe, expect, it } from "vitest";

import { packUnderTest } from "@suss/pack-harness";
import { runExamples } from "@suss/recognize";

import { drizzleFramework } from "./index.js";

import type { Effect } from "@suss/behavioral-ir";

/**
 * A minimal `drizzle-orm`, so the recognizer's type check finds the
 * database symbol declared under `node_modules/drizzle-orm/`.
 */
const DRIZZLE_TYPES = `
      export interface SelectChain {
        from(table: unknown): SelectChain;
        where(condition: unknown): SelectChain;
        limit(n: number): SelectChain;
      }
      export interface InsertChain {
        values(v: unknown): InsertChain;
        returning(): Promise<unknown[]>;
      }
      export interface UpdateChain {
        set(v: unknown): UpdateChain;
        where(condition: unknown): UpdateChain;
      }
      export interface DeleteChain {
        where(condition: unknown): DeleteChain;
      }
      export interface QueryTable {
        findMany(args?: unknown): Promise<unknown[]>;
        findFirst(args?: unknown): Promise<unknown>;
      }
      export interface DrizzleDatabase<TSchema = Record<string, never>> {
        select(fields?: Record<string, unknown>): SelectChain;
        selectDistinct(fields?: Record<string, unknown>): SelectChain;
        insert(table: unknown): InsertChain;
        update(table: unknown): UpdateChain;
        delete(table: unknown): DeleteChain;
        transaction<T>(fn: (tx: DrizzleDatabase<TSchema>) => Promise<T>): Promise<T>;
        query: { [K in keyof TSchema]: QueryTable };
        execute(statement: unknown): Promise<unknown>;
      }
      export declare function drizzle<TSchema extends Record<string, unknown> = Record<string, never>>(
        client: unknown,
        config?: { schema?: TSchema },
      ): DrizzleDatabase<TSchema>;
      export declare function eq(a: unknown, b: unknown): unknown;
      export declare function and(...conditions: unknown[]): unknown;
      export declare function sql(strings: TemplateStringsArray, ...values: unknown[]): unknown;
`;

/** The table factories, which a project imports from its own dialect. */
const PG_CORE_TYPES = `
      export declare function pgTable(name: string, columns: Record<string, unknown>): Record<string, unknown>;
      export declare function serial(name: string): unknown;
      export declare function text(name: string): unknown;
      export declare function integer(name: string): unknown;
`;

/** A schema module declaring tables the way a Drizzle project does. */
const SCHEMA = `
      import { integer, pgTable, serial, text } from "drizzle-orm/pg-core";
      export const users = pgTable("users", {
        id: serial("id"),
        email: text("email"),
        name: text("name"),
      });
      export const orders = pgTable("orders", {
        id: serial("id"),
        userId: integer("user_id"),
        total: integer("total"),
      });
`;

const ENTRY = "/user.ts";

const drizzle = packUnderTest(drizzleFramework(), {
  library: {
    "drizzle-orm": DRIZZLE_TYPES,
    "drizzle-orm/pg-core": PG_CORE_TYPES,
  },
});

/** What the pack makes of a snippet, with the schema module beside it. */
function effectsIn(source: string): Effect[] {
  return drizzle.effectsAcross(
    { "/schema.ts": SCHEMA, [ENTRY]: source },
    ENTRY,
  );
}

function interactionOf(effect: Effect): Record<string, unknown> {
  if (effect.type !== "interaction") {
    throw new Error(`expected interaction, got ${effect.type}`);
  }
  return effect.interaction as unknown as Record<string, unknown>;
}

function tableOf(effect: Effect): string | null {
  if (effect.type !== "interaction") {
    throw new Error(`expected interaction, got ${effect.type}`);
  }
  const semantics = effect.binding.semantics;
  if (semantics.name !== "storage") {
    throw new Error(`expected storage, got ${semantics.name}`);
  }
  return semantics.container;
}

describe("drizzle recognizer — select chains", () => {
  it("recognizes select().from().where() once, with table, fields, selector", () => {
    const effects = effectsIn(`
      import { drizzle, eq } from "drizzle-orm";
      import { users } from "./schema.js";
      const db = drizzle({});
      export async function getUser(id: number) {
        return db.select({ id: users.id, email: users.email })
          .from(users)
          .where(eq(users.id, id));
      }
    `);
    expect(effects).toHaveLength(1);
    expect(tableOf(effects[0])).toBe("users");
    const interaction = interactionOf(effects[0]);
    expect(interaction.kind).toBe("read");
    expect(interaction.operation).toBe("select");
    expect(interaction.fields).toEqual(["id", "email"]);
    expect(interaction.selector).toEqual(["id"]);
  });

  it("bare select() reads the whole row and compound where unions columns", () => {
    const effects = effectsIn(`
      import { and, drizzle, eq } from "drizzle-orm";
      import { users } from "./schema.js";
      const db = drizzle({});
      export async function find(email: string, name: string) {
        return db.select().from(users)
          .where(and(eq(users.email, email), eq(users.name, name)));
      }
    `);
    expect(effects).toHaveLength(1);
    const interaction = interactionOf(effects[0]);
    expect(interaction.fields).toEqual(["*"]);
    expect(interaction.selector).toEqual(["email", "name"]);
  });

  it("reads the columns a condition reads off another name for the table", () => {
    const effects = effectsIn(`
      import { drizzle, eq } from "drizzle-orm";
      import { users } from "./schema.js";
      const db = drizzle({});
      export async function byAlias(id: number) {
        const u = users;
        return db.select().from(users).where(eq(u.id, id));
      }
    `);
    expect(effects).toHaveLength(1);
    expect(interactionOf(effects[0]).selector).toEqual(["id"]);
  });

  it("reads a select call kept in a name before `.from`", () => {
    const effects = effectsIn(`
      import { drizzle } from "drizzle-orm";
      import { orders } from "./schema.js";
      const db = drizzle({});
      export async function staged() {
        const query = db.select({ total: orders.total });
        return query.from(orders);
      }
    `);
    expect(effects).toHaveLength(1);
    expect(tableOf(effects[0])).toBe("orders");
    expect(interactionOf(effects[0])).toMatchObject({
      kind: "read",
      fields: ["total"],
      operation: "select",
    });
  });

  it("writes `operation` before `selector`, the order every storage access uses", () => {
    const effects = effectsIn(`
      import { drizzle, eq } from "drizzle-orm";
      import { users } from "./schema.js";
      const db = drizzle({});
      export async function rename(id: number, name: string) {
        return db.update(users).set({ name }).where(eq(users.id, id));
      }
    `);
    expect(Object.keys(interactionOf(effects[0]))).toEqual([
      "class",
      "kind",
      "fields",
      "operation",
      "selector",
    ]);
  });
});

describe("drizzle recognizer — mutations", () => {
  it("insert().values() is a write with the value keys as fields", () => {
    const effects = effectsIn(`
      import { drizzle } from "drizzle-orm";
      import { users } from "./schema.js";
      const db = drizzle({});
      export async function createUser(email: string) {
        return db.insert(users).values({ email, name: "new" }).returning();
      }
    `);
    expect(effects).toHaveLength(1);
    expect(tableOf(effects[0])).toBe("users");
    const interaction = interactionOf(effects[0]);
    expect(interaction.kind).toBe("write");
    expect(interaction.operation).toBe("insert");
    expect(interaction.fields).toEqual(["email", "name"]);
  });

  it("reads the value keys off a row named beside the call", () => {
    const effects = effectsIn(`
      import { drizzle } from "drizzle-orm";
      import { users } from "./schema.js";
      const db = drizzle({});
      export async function createUser(email: string) {
        const defaults = { name: "new" };
        const row = { email, ...defaults };
        return db.insert(users).values(row).returning();
      }
    `);
    expect(effects).toHaveLength(1);
    const interaction = interactionOf(effects[0]);
    expect(interaction.fields).toEqual(["email", "name"]);
  });

  it("names a table declared under a factory the schema aliases", () => {
    const effects = drizzle.effectsAcross(
      {
        "/schema.ts": `
          import { pgTable as table, serial } from "drizzle-orm/pg-core";
          const NAME = "audit" + "_log";
          export const auditLog = table(NAME, { id: serial("id") });
        `,
        [ENTRY]: `
          import { drizzle } from "drizzle-orm";
          import { auditLog } from "./schema.js";
          const db = drizzle({});
          export async function recent() {
            return db.select().from(auditLog);
          }
        `,
      },
      ENTRY,
    );
    expect(effects).toHaveLength(1);
    expect(tableOf(effects[0])).toBe("audit_log");
  });

  it("update().set().where() carries set keys and where columns", () => {
    const effects = effectsIn(`
      import { drizzle, eq } from "drizzle-orm";
      import { users } from "./schema.js";
      const db = drizzle({});
      export async function rename(id: number, name: string) {
        return db.update(users).set({ name }).where(eq(users.id, id));
      }
    `);
    expect(effects).toHaveLength(1);
    const interaction = interactionOf(effects[0]);
    expect(interaction.kind).toBe("write");
    expect(interaction.operation).toBe("update");
    expect(interaction.fields).toEqual(["name"]);
    expect(interaction.selector).toEqual(["id"]);
  });

  it("delete().where() is a whole-row write with a selector", () => {
    const effects = effectsIn(`
      import { drizzle, eq } from "drizzle-orm";
      import { orders } from "./schema.js";
      const db = drizzle({});
      export async function drop(id: number) {
        return db.delete(orders).where(eq(orders.id, id));
      }
    `);
    expect(effects).toHaveLength(1);
    expect(tableOf(effects[0])).toBe("orders");
    const interaction = interactionOf(effects[0]);
    expect(interaction.kind).toBe("write");
    expect(interaction.operation).toBe("delete");
    expect(interaction.fields).toEqual(["*"]);
    expect(interaction.selector).toEqual(["id"]);
  });

  it("recognizes calls on a transaction handle", () => {
    const effects = effectsIn(`
      import { drizzle } from "drizzle-orm";
      import { orders, users } from "./schema.js";
      const db = drizzle({});
      export async function place(email: string, total: number) {
        return db.transaction(async (tx) => {
          await tx.insert(users).values({ email });
          await tx.insert(orders).values({ total });
        });
      }
    `);
    expect(effects.map(tableOf).sort()).toEqual(["orders", "users"]);
  });
});

describe("drizzle recognizer — relational query API", () => {
  it("query.<table>.findMany resolves the schema export's SQL name", () => {
    const effects = effectsIn(`
      import { drizzle } from "drizzle-orm";
      import * as schema from "./schema.js";
      const db = drizzle({}, { schema });
      export async function list() {
        return db.query.users.findMany({
          columns: { id: true, email: true },
          with: { orders: true },
        });
      }
    `);
    expect(effects).toHaveLength(1);
    expect(tableOf(effects[0])).toBe("users");
    const interaction = interactionOf(effects[0]);
    expect(interaction.kind).toBe("read");
    expect(interaction.operation).toBe("findMany");
    expect(interaction.fields).toEqual(["id", "email", "orders"]);
  });

  it("findFirst without options reads the whole row", () => {
    const effects = effectsIn(`
      import { drizzle } from "drizzle-orm";
      import * as schema from "./schema.js";
      const db = drizzle({}, { schema });
      export async function first() {
        return db.query.orders.findFirst();
      }
    `);
    expect(effects).toHaveLength(1);
    expect(tableOf(effects[0])).toBe("orders");
    const interaction = interactionOf(effects[0]);
    expect(interaction.operation).toBe("findFirst");
    expect(interaction.fields).toEqual(["*"]);
  });

  it("reads a query table kept in a local before the call", () => {
    const effects = effectsIn(`
      import { drizzle } from "drizzle-orm";
      import * as schema from "./schema.js";
      const db = drizzle({}, { schema });
      export async function list() {
        const table = db.query.users;
        return table.findMany();
      }
    `);
    expect(effects).toHaveLength(1);
    expect(tableOf(effects[0])).toBe("users");
    expect(interactionOf(effects[0]).operation).toBe("findMany");
  });

  it("follows a database made in another file, over a schema spread from modules", () => {
    const effects = drizzle.effectsAcross(
      {
        "/accounts.ts": `
          import { pgTable, serial } from "drizzle-orm/pg-core";
          export const accountDim = pgTable("dim_account", { id: serial("id") });
        `,
        "/db.ts": `
          import { drizzle } from "drizzle-orm";
          import * as accounts from "./accounts.js";
          import * as core from "./schema.js";
          export const db = drizzle({}, { schema: { ...core, ...accounts } });
        `,
        [ENTRY]: `
          import { db } from "./db.js";
          export async function accountsFor() {
            return db.query.accountDim.findMany();
          }
        `,
        "/schema.ts": SCHEMA,
      },
      ENTRY,
    );
    expect(effects).toHaveLength(1);
    expect(tableOf(effects[0])).toBe("dim_account");
  });

  it("does not take the query key as the table when the database has no schema", () => {
    // `orders` is a table in the schema module, so a guess from the key
    // would pair this read with it.
    const effects = effectsIn(`
      import { drizzle } from "drizzle-orm";
      const db = drizzle({});
      export async function first() {
        return db.query.orders.findFirst();
      }
    `);
    expect(effects).toHaveLength(1);
    expect(tableOf(effects[0])).toBeNull();
  });

  it("does not take the query key as the table when the schema lacks it", () => {
    const effects = effectsIn(`
      import { drizzle } from "drizzle-orm";
      import * as schema from "./schema.js";
      const db = drizzle({}, { schema });
      export async function list() {
        return db.query.dim_account.findMany();
      }
    `);
    expect(effects).toHaveLength(1);
    expect(tableOf(effects[0])).toBeNull();
  });

  it("does not take a key from a schema written as an object literal", () => {
    const effects = effectsIn(`
      import { drizzle } from "drizzle-orm";
      import { orders } from "./schema.js";
      const db = drizzle({}, { schema: { ledger: orders } });
      export async function ledger() {
        return db.query.ledger.findMany();
      }
    `);
    expect(effects).toHaveLength(1);
    expect(tableOf(effects[0])).toBeNull();
  });
});

describe("drizzle recognizer — negatives", () => {
  it("ignores fluent chains on non-drizzle receivers", () => {
    const effects = effectsIn(`
      const qb = {
        select: () => ({ from: (t: unknown) => ({ where: (c: unknown) => [] }) }),
        insert: (t: unknown) => ({ values: (v: unknown) => [] }),
      };
      export function lookalike() {
        qb.select().from("users");
        qb.insert("users").values({ a: 1 });
      }
    `);
    expect(effects).toHaveLength(0);
  });

  it("does not name a table when the declaration is opaque", () => {
    // The identifier's own text is not the table name. Reporting it
    // would pair this query against a schema table that spells the
    // same way, so the query keeps its effect without a table.
    const effects = effectsIn(`
      import { drizzle } from "drizzle-orm";
      const db = drizzle({});
      declare const mystery: Record<string, unknown>;
      export async function readMystery() {
        return db.select().from(mystery);
      }
    `);
    expect(effects).toHaveLength(1);
    expect(tableOf(effects[0])).toBeNull();
  });
});

describe("drizzle recognizer, however the database is typed", () => {
  // Current drizzle-orm types `drizzle()` as the database class joined
  // with `{ $client }`, and a project often keeps it optional or aliased.
  const typings = [
    ["an intersection", "DrizzleDatabase & { $client: unknown }"],
    ["an optional", "DrizzleDatabase | undefined"],
    ["an alias of an intersection", "Db"],
    ["an alias of an optional", "MaybeDb"],
    ["a project's own extension", "ReportDb"],
  ] as const;

  it.each(typings)("recognizes a database typed as %s", (_, typed) => {
    const effects = effectsIn(`
      import type { DrizzleDatabase } from "drizzle-orm";
      import { users } from "./schema.js";
      type Db = DrizzleDatabase & { $client: unknown };
      type MaybeDb = Db | undefined;
      interface ReportDb extends DrizzleDatabase { region: string }
      declare const db: ${typed};
      export async function listUsers() {
        return db!.select().from(users);
      }
      export async function addUser(email: string) {
        return db!.insert(users).values({ email });
      }
    `);
    expect(effects.map(tableOf)).toEqual(["users", "users"]);
    expect(effects.map((effect) => interactionOf(effect).kind)).toEqual([
      "read",
      "write",
    ]);
  });
});

describe("drizzle recognizer, with no drizzle-orm installed", () => {
  // A clone read before anyone installs its dependencies: nothing is
  // typed, so the database counts by the `drizzle(...)` call that made it.
  const untyped = packUnderTest(drizzleFramework());

  it("reads the builder calls on a database made by `drizzle(...)`", () => {
    const effects = untyped.effectsAcross(
      {
        "/schema.ts": SCHEMA,
        [ENTRY]: `
          import { drizzle } from "drizzle-orm/postgres-js";
          import { eq } from "drizzle-orm";
          import { orders, users } from "./schema.js";
          const db = drizzle({});
          export async function work(id: number, name: string) {
            await db.select({ id: users.id }).from(users).where(eq(users.id, id));
            await db.update(users).set({ name }).where(eq(users.id, id));
            await db.insert(orders).values({ total: 1 });
          }
        `,
      },
      ENTRY,
    );

    expect(
      effects.map((effect) => ({
        table: tableOf(effect),
        interaction: interactionOf(effect),
      })),
    ).toEqual([
      {
        table: "users",
        interaction: {
          class: "storage-access",
          kind: "read",
          fields: ["id"],
          operation: "select",
          selector: ["id"],
        },
      },
      {
        table: "users",
        interaction: {
          class: "storage-access",
          kind: "write",
          fields: ["name"],
          operation: "update",
          selector: ["id"],
        },
      },
      {
        table: "orders",
        interaction: {
          class: "storage-access",
          kind: "write",
          fields: ["total"],
          operation: "insert",
        },
      },
    ]);
  });

  it("leaves a database some other module's `drizzle` made alone", () => {
    const effects = untyped.effectsAcross(
      {
        "/schema.ts": SCHEMA,
        "/mine.ts": "export function drizzle(_: unknown) { return {} as any; }",
        [ENTRY]: `
          import { drizzle } from "./mine.js";
          import { users } from "./schema.js";
          const db = drizzle({});
          export async function list() {
            return db.select().from(users);
          }
        `,
      },
      ENTRY,
    );

    expect(effects).toEqual([]);
  });
});

describe("drizzle raw SQL", () => {
  it("reads the tables a statement touches, and what it picks rows by", () => {
    const effects = effectsIn(`
      import { drizzle, sql } from "drizzle-orm";
      const db = drizzle({} as never);
      export async function activeUsers(tenant: string) {
        return db.execute(sql\`SELECT id, email FROM users WHERE tenant_id = \${tenant}\`);
      }
    `);

    expect(effects).toHaveLength(1);
    const effect = effects[0];
    if (effect?.type !== "interaction") {
      throw new Error("expected an interaction");
    }
    expect(effect.binding.semantics).toMatchObject({ container: "users" });
    expect(effect.interaction).toMatchObject({
      kind: "read",
      fields: ["id", "email"],
      selector: ["tenant_id"],
    });
  });

  it("gives a join one effect per table, which the query builder path never did", () => {
    const effects = effectsIn(`
      import { drizzle, sql } from "drizzle-orm";
      const db = drizzle({} as never);
      export async function ordersFor(id: string) {
        return db.execute(sql\`SELECT u.email, o.total FROM users u JOIN orders o ON o.user_id = u.id WHERE u.id = \${id}\`);
      }
    `);

    expect(
      effects.map((effect) =>
        effect.type === "interaction" &&
        effect.binding.semantics.name === "storage"
          ? effect.binding.semantics.container
          : null,
      ),
    ).toEqual(["users", "orders"]);
  });

  it("reads a write as a write", () => {
    const effects = effectsIn(`
      import { drizzle, sql } from "drizzle-orm";
      const db = drizzle({} as never);
      export async function touch(id: string) {
        return db.execute(sql\`UPDATE users SET last_seen = NOW() WHERE id = \${id}\`);
      }
    `);

    const effect = effects[0];
    if (effect?.type !== "interaction") {
      throw new Error("expected an interaction");
    }
    expect(effect.interaction).toMatchObject({
      kind: "write",
      fields: ["last_seen"],
      selector: ["id"],
    });
  });

  it("reads a statement that interpolates the table object, which is how a schema is written", () => {
    const effects = effectsIn(`
      import { drizzle, sql } from "drizzle-orm";
      import { users } from "./schema";
      const db = drizzle({} as never);
      export async function touch(id: string) {
        return db.execute(sql\`UPDATE \${users} SET name = \${id} WHERE id = \${id}\`);
      }
    `);

    expect(effects).toHaveLength(1);
    const effect = effects[0];
    if (effect?.type !== "interaction") {
      throw new Error("expected an interaction");
    }
    expect(effect.binding.semantics).toMatchObject({ container: "users" });
    expect(effect.interaction).toMatchObject({
      kind: "write",
      fields: ["name"],
      selector: ["id"],
    });
  });

  it("says nothing about a statement it cannot read", () => {
    expect(
      effectsIn(`
        import { drizzle, sql } from "drizzle-orm";
        const db = drizzle({} as never);
        export async function mystery() {
          return db.execute(sql\`REFRESH EVERYTHING\`);
        }
      `),
    ).toEqual([]);
  });

  it("keeps a read of a table a caller passes, under the parameter's name", () => {
    const [effect] = effectsIn(`
      import { drizzle, sql } from "drizzle-orm";
      const db = drizzle({} as never);
      export async function mystery(table: string) {
        return db.execute(sql\`SELECT * FROM \${table}\`);
      }
    `);

    expect(tableOf(effect)).toBe("{table}");
    expect(interactionOf(effect)).toMatchObject({
      kind: "read",
      fields: ["*"],
    });
  });

  it("reads a statement the source wrote as a plain string", () => {
    const effects = effectsIn(`
      import { drizzle } from "drizzle-orm";
      const db = drizzle({} as never);
      export async function everyone() {
        return db.execute("SELECT id, email FROM users");
      }
    `);

    expect(effects).toHaveLength(1);
    expect(tableOf(effects[0])).toBe("users");
    expect(interactionOf(effects[0]).fields).toEqual(["id", "email"]);
  });

  it("leaves the same method on somebody else's client alone", () => {
    expect(
      effectsIn(`
        const shell = { execute: (statement: string) => [statement] };
        export function run() {
          return shell.execute("SELECT id FROM users");
        }
      `),
    ).toEqual([]);
  });

  it("runs the line each declaration says it matches", () => {
    const ran = runExamples(drizzleFramework(), (code) =>
      effectsIn(`
        import { drizzle, eq, sql } from "drizzle-orm";
        import * as schema from "./schema.js";
        import { users } from "./schema.js";
        const db = drizzle({} as never, { schema });
        export async function example(id: number, name: string) {
          return ${code};
        }
      `),
    );

    expect(
      ran.map(({ effects }) => ({
        table: tableOf(effects[0]),
        interaction: interactionOf(effects[0]),
      })),
    ).toEqual([
      {
        table: "users",
        interaction: {
          class: "storage-access",
          kind: "read",
          fields: ["id"],
          operation: "select",
          selector: ["id"],
        },
      },
      {
        table: "users",
        interaction: {
          class: "storage-access",
          kind: "write",
          fields: ["name"],
          operation: "update",
          selector: ["id"],
        },
      },
      {
        table: "users",
        interaction: {
          class: "storage-access",
          kind: "read",
          fields: ["id", "orders"],
          operation: "findMany",
        },
      },
      {
        table: "users",
        interaction: {
          class: "storage-access",
          kind: "read",
          fields: ["id", "email"],
          operation: "execute",
        },
      },
    ]);
  });
});

describe("what the pack declares", () => {
  it("declares every path as data with an example, the statements on the access walk", () => {
    const pack = drizzleFramework();

    expect(pack.invocationRecognizers).toHaveLength(3);
    expect(pack.accessRecognizers).toHaveLength(1);
    expect(pack.version).toBe("2");
    expect(
      pack.declarations?.declarations.map((declared) => ({
        dataLinks: declared.dataLinks,
        functionLinks: declared.functionLinks,
        astLinks: declared.astLinks,
      })),
    ).toEqual([
      { dataLinks: 5, functionLinks: [], astLinks: [] },
      { dataLinks: 4, functionLinks: [], astLinks: [] },
      { dataLinks: 4, functionLinks: [], astLinks: [] },
      { dataLinks: 3, functionLinks: [], astLinks: [] },
    ]);
  });
});
