import { describe, expect, it } from "vitest";

import { sqlAccesses } from "./sqlAccesses.js";

const WRITE =
  'INSERT INTO "orders" ("title", "slug") VALUES (?, ?) RETURNING "id"';

function stays(statements: readonly string[]): boolean[] {
  return sqlAccesses(statements).map((one) => one.stays);
}

describe("sqlAccesses", () => {
  it("reads the columns an INSERT and an UPDATE set, and the ones a WHERE tests", () => {
    expect(
      sqlAccesses([
        WRITE,
        'UPDATE "orders" SET "title" = ? WHERE "orders"."status" = ?',
        "DELETE FROM orders WHERE orders.id = %s",
      ]),
    ).toEqual([
      {
        table: "orders",
        access: "write",
        columns: ["slug", "title"],
        filters: [],
        stays: true,
      },
      {
        table: "orders",
        access: "write",
        columns: ["title"],
        filters: ["status"],
        stays: true,
      },
      {
        table: "orders",
        access: "write",
        columns: [],
        filters: ["id"],
        stays: true,
      },
    ]);
  });

  it.each(["?", "$1", "%s", "%(id)s", ":id"])(
    "takes %s for a bound value",
    (bound) => {
      expect(
        sqlAccesses([
          `SELECT "members".* FROM "members" WHERE "members"."id" = ${bound} LIMIT ${bound}`,
        ]),
      ).toEqual([
        {
          table: "members",
          access: "read",
          columns: [],
          filters: ["id"],
          stays: true,
        },
      ]);
    },
  );

  it("leaves out a column that an INSERT fills with NULL in every row", () => {
    expect(
      sqlAccesses([
        'INSERT INTO "refunds"("id", "amount", "note") VALUES (NULL, 5, NULL), (NULL, ?, ?)',
        "SELECT last_insert_rowid()",
      ]),
    ).toMatchObject([{ table: "refunds", columns: ["amount", "note"] }]);
  });

  it("reads a quoted column without its table", () => {
    expect(
      sqlAccesses([
        'UPDATE "orders" SET "title" = ? WHERE "slug" = ? AND "id" IN (1)',
      ]),
    ).toMatchObject([{ columns: ["title"], filters: ["id", "slug"] }]);
  });

  it("leaves a quoted question mark alone", () => {
    expect(
      sqlAccesses(['SELECT "o"."what?" FROM orders o WHERE o.name = \'a ?\'']),
    ).toMatchObject([
      { table: "orders", columns: ["what?"], filters: ["name"] },
    ]);
  });

  it("gives each joined table its own columns", () => {
    expect(
      sqlAccesses([
        "SELECT o.title, l.sku FROM orders o LEFT JOIN order_lines l ON l.order_id = o.id WHERE o.id = ?",
      ]),
    ).toMatchObject([
      { table: "orders", columns: ["title"], filters: ["id"] },
      { table: "order_lines", columns: ["sku"], filters: [] },
    ]);
  });

  it("says that a write stays unless its transaction is rolled back", () => {
    expect(stays([WRITE])).toEqual([true]);
    expect(
      stays(["BEGIN immediate TRANSACTION", WRITE, "COMMIT TRANSACTION"]),
    ).toEqual([true]);
    expect(stays(["BEGIN", WRITE, "ROLLBACK TRANSACTION", WRITE])).toEqual([
      false,
      true,
    ]);
  });

  it("undoes the writes since a savepoint, and no others", () => {
    expect(
      stays([
        "BEGIN",
        WRITE,
        "SAVEPOINT active_record_1",
        WRITE,
        "ROLLBACK TO SAVEPOINT active_record_1",
        "RELEASE SAVEPOINT active_record_1",
        "COMMIT",
      ]),
    ).toEqual([true, false]);
  });

  it("undoes a released savepoint with the transaction around it", () => {
    expect(
      stays(["BEGIN", "SAVEPOINT a", WRITE, "RELEASE SAVEPOINT a", "ROLLBACK"]),
    ).toEqual([false]);
  });

  it("stops at a statement it has no rule for", () => {
    expect(() => sqlAccesses(["DROP TABLE orders"])).toThrow(
      "No rule for this kind of statement: DROP TABLE orders",
    );
    expect(() =>
      sqlAccesses(["SELECT a.x FROM (SELECT x FROM orders) a"]),
    ).toThrow("This reads from something that isn't a table");
  });
});
