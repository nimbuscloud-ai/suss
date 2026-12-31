import { describe, expect, it } from "vitest";

import { readSqlAccess, splitQualifiedTable, sqlFromParts } from "./index.js";

/** The dialects the package reads, and the parameter each one writes. */
const DIALECTS = [
  { dialect: "postgresql", hole: "$1" },
  { dialect: "mysql", hole: "?" },
  { dialect: "sqlite", hole: "?" },
  { dialect: "bigquery", hole: "@a" },
];

/** What a statement touches, as one line per access. */
function touched(sql: string, dialect: string): string[] {
  return readSqlAccess(sql, { dialect }).map(
    (access) =>
      `${access.kind} ${access.table}` +
      ` fields=${access.fields.join()} selector=${access.selector.join()}`,
  );
}

function tablesIn(sql: string, dialect = "postgresql"): (string | null)[] {
  return readSqlAccess(sql, { dialect }).map((access) => access.table);
}

describe("what a statement touches", () => {
  it("reads the table, the fields, and what a select picks rows by", () => {
    expect(
      readSqlAccess(
        "SELECT id, email FROM users WHERE tenant_id = $1 AND status = 'active'",
      ),
    ).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["id", "email"],
        selector: ["tenant_id", "status"],
      },
    ]);
  });

  it("reads a whole row as the wildcard the pairing pass takes", () => {
    expect(readSqlAccess("SELECT * FROM users")).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["*"],
        selector: [],
      },
    ]);
  });

  it("gives a join one access per table, each with its own fields", () => {
    expect(
      readSqlAccess(
        "SELECT u.id, o.total FROM users u JOIN orders o ON o.user_id = u.id WHERE o.status = $1",
      ),
    ).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: [],
      },
      {
        table: "orders",
        qualifier: [],
        kind: "read",
        fields: ["total", "user_id"],
        selector: ["status"],
      },
    ]);
  });

  it("leaves an unqualified field out of a join, since nothing says which table it is on", () => {
    const [users, orders] = readSqlAccess(
      "SELECT total FROM users u JOIN orders o ON o.user_id = u.id",
    );
    expect(users.fields).toEqual(["id"]);
    expect(orders.fields).toEqual(["user_id"]);
  });

  it.each(["postgresql", "mysql", "sqlite"])(
    "reads the tables of a join in parentheses in %s",
    (dialect) => {
      expect(
        touched(
          "SELECT o.id, t.name FROM orders o LEFT OUTER JOIN (order_tags AS ot JOIN tags AS t ON t.id = ot.tag_id) ON o.id = ot.order_id WHERE ot.kind = 'x'",
          dialect,
        ),
      ).toEqual([
        "read orders fields=id selector=",
        "read order_tags fields=order_id,tag_id selector=kind",
        "read tags fields=name,id selector=",
      ]);
      expect(
        tablesIn(
          "SELECT a.id FROM (a JOIN b ON a.id = b.a_id) JOIN c ON c.id = a.id JOIN (SELECT id FROM d) e ON e.id = a.id",
          dialect,
        ),
      ).toEqual(["a", "b", "c", "d"]);
      expect(
        tablesIn("SELECT a.id FROM (a JOIN b ON a.id = b.a_id), c", dialect),
      ).toEqual(["a", "b", "c"]);
    },
  );

  it("reads the columns an insert writes", () => {
    expect(
      readSqlAccess("INSERT INTO users (id, email) VALUES ($1, $2)"),
    ).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "write",
        fields: ["id", "email"],
        selector: [],
      },
    ]);
  });

  it("reads what an update sets and what it picks rows by", () => {
    expect(readSqlAccess("UPDATE users SET email = $1 WHERE id = $2")).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "write",
        fields: ["email"],
        selector: ["id"],
      },
    ]);
  });

  it("reads a delete as a write that states no fields", () => {
    expect(
      readSqlAccess("DELETE FROM sessions WHERE expires_at < NOW()"),
    ).toEqual([
      {
        table: "sessions",
        qualifier: [],
        kind: "write",
        fields: [],
        selector: ["expires_at"],
      },
    ]);
  });

  it("reads each statement of a script", () => {
    expect(
      readSqlAccess("SELECT id FROM users; DELETE FROM sessions").map(
        (access) => access.table,
      ),
    ).toEqual(["users", "sessions"]);
  });

  it("reads the tables inside a WITH clause, not the names it gives them", () => {
    expect(
      readSqlAccess(
        "WITH recent AS (SELECT id, tenant_id FROM searchable WHERE tenant_id = $1) SELECT r.id FROM recent r",
      ),
    ).toEqual([
      {
        table: "searchable",
        qualifier: [],
        kind: "read",
        fields: ["id", "tenant_id"],
        selector: ["tenant_id"],
      },
    ]);
  });

  it("reads every table a WITH clause of several queries touches", () => {
    expect(
      readSqlAccess(
        "WITH terms AS (SELECT q FROM queries), rows AS (SELECT id FROM searchable) SELECT r.id FROM rows r, terms t",
      ).map((access) => access.table),
    ).toEqual(["queries", "searchable"]);
  });

  it("reads a WITH clause beside a table the outer query reads itself", () => {
    expect(
      readSqlAccess(
        "WITH recent AS (SELECT id FROM searchable) SELECT r.id, u.email FROM recent r JOIN users u ON u.id = r.id",
      ).map((access) => access.table),
    ).toEqual(["users", "searchable"]);
  });

  it("reads a WITH clause that feeds another one", () => {
    expect(
      readSqlAccess(
        "WITH a AS (SELECT id FROM searchable), b AS (SELECT id FROM a) SELECT id FROM b",
      ).map((access) => access.table),
    ).toEqual(["searchable"]);
  });

  it("does not report a select that reads from nothing", () => {
    expect(readSqlAccess("SELECT 1")).toEqual([]);
    expect(readSqlAccess("SELECT NOW()")).toEqual([]);
  });

  it("reads an insert without a column list as a write that states no fields", () => {
    expect(readSqlAccess("INSERT INTO users VALUES ($1, $2)")).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "write",
        fields: [],
        selector: [],
      },
    ]);
  });

  it("does not report a select whose FROM is a subquery", () => {
    expect(
      readSqlAccess("SELECT total FROM (SELECT 1 AS total) recent"),
    ).toEqual([]);
  });

  it("says nothing about a statement it cannot read", () => {
    expect(readSqlAccess("this is not sql")).toEqual([]);
    expect(readSqlAccess("SELECT FROM WHERE")).toEqual([]);
  });

  it("says nothing about a dialect it does not read", () => {
    expect(
      readSqlAccess("SELECT id FROM users", { dialect: "cassandra" }),
    ).toEqual([]);
  });
});

describe("which placeholder gives a column its value", () => {
  /** Each column given a placeholder, as `clause field=placeholder`. */
  function bound(sql: string): string[] {
    return readSqlAccess(sql, { placeholders: true }).flatMap((access) =>
      (access.placeholders ?? []).map(
        (one) =>
          `${access.table} ${one.clause} ${one.field}=${one.placeholder}`,
      ),
    );
  }

  it("reads a comparison written either way round, and a named parameter", () => {
    expect(
      bound(
        "SELECT id FROM orders WHERE $1 = tenant_id AND status = :status AND total > $2",
      ),
    ).toEqual(["orders selector tenant_id=1", "orders selector status=status"]);
  });

  it("reads every row of an insert, and leaves a literal out", () => {
    expect(
      bound(
        "INSERT INTO audit_log (actor_id, action) VALUES ($1, 'x'), ($2, $3)",
      ),
    ).toEqual([
      "audit_log fields actor_id=1",
      "audit_log fields actor_id=2",
      "audit_log fields action=3",
    ]);
  });

  it("puts a qualified column on the table its alias names", () => {
    expect(
      bound(
        "SELECT o.id FROM orders o JOIN tenants t ON t.id = o.tenant_id WHERE o.tenant_id = $1",
      ),
    ).toEqual(["orders selector tenant_id=1"]);
  });

  it("reads an update's assignments and its condition", () => {
    expect(
      bound("UPDATE users SET email = $1, name = 'x' WHERE id = $2"),
    ).toEqual(["users fields email=1", "users selector id=2"]);
  });

  it("says nothing unless the caller asks", () => {
    expect(
      readSqlAccess("SELECT id FROM orders WHERE tenant_id = $1")[0],
    ).not.toHaveProperty("placeholders");
  });

  it("counts a dialect's bare ? binds in the order the statement writes them", () => {
    const bound = (sql: string) =>
      readSqlAccess(sql, { dialect: "sqlite", placeholders: true }).flatMap(
        (access) =>
          (access.placeholders ?? []).map(
            (one) => `${one.clause} ${one.field}=${one.placeholder}`,
          ),
      );
    expect(
      bound("UPDATE users SET email = ?, note = '?' WHERE id = ? /* or ? */"),
    ).toEqual(["fields email=1", "selector id=2"]);
  });

  it.each(["mysql", "sqlite"])(
    "reads LIMIT ? and OFFSET ? in %s while keeping later placeholder numbers right",
    (dialect) => {
      expect(
        readSqlAccess(
          "SELECT id FROM orders WHERE status = ? LIMIT ? OFFSET ?",
          { dialect, placeholders: true },
        ),
      ).toEqual([
        {
          table: "orders",
          qualifier: [],
          kind: "read",
          fields: ["id"],
          selector: ["status"],
          placeholders: [
            { field: "status", clause: "selector", placeholder: 1 },
          ],
        },
      ]);

      expect(
        readSqlAccess(
          "SELECT o.id FROM orders o WHERE o.a = ? AND o.id IN (SELECT i.order_id FROM items i WHERE i.state = ? LIMIT ? OFFSET ?) AND o.b = ? LIMIT ?, ?",
          { dialect, placeholders: true },
        ),
      ).toEqual([
        {
          table: "orders",
          qualifier: [],
          kind: "read",
          fields: ["id"],
          selector: ["a", "id", "b"],
          placeholders: [
            { field: "a", clause: "selector", placeholder: 1 },
            { field: "b", clause: "selector", placeholder: 5 },
          ],
        },
        {
          table: "items",
          qualifier: [],
          kind: "read",
          fields: ["order_id"],
          selector: ["state"],
          placeholders: [
            { field: "state", clause: "selector", placeholder: 2 },
          ],
        },
      ]);

      expect(
        touched("SELECT id FROM orders WHERE status = ? LIMIT 10, ?", dialect),
      ).toEqual(["read orders fields=id selector=status"]);
    },
  );

  it.each(["postgresql", "mysql", "sqlite"])(
    "reads %%s and %%(name)s binds in %s, leaving '%%s' inside quotes as text",
    (dialect) => {
      expect(
        readSqlAccess(
          "SELECT id FROM orders WHERE name LIKE '%s' AND tenant_id = %s AND status = %s LIMIT %s",
          { dialect, placeholders: true },
        ),
      ).toEqual([
        {
          table: "orders",
          qualifier: [],
          kind: "read",
          fields: ["id"],
          selector: ["name", "tenant_id", "status"],
          placeholders: [
            { field: "tenant_id", clause: "selector", placeholder: 1 },
            { field: "status", clause: "selector", placeholder: 2 },
          ],
        },
      ]);

      expect(
        readSqlAccess(
          "SELECT id FROM orders WHERE label LIKE '%(skip)s' AND status = %(status)s AND total %% 2 = 0 LIMIT %(lim)s",
          { dialect, placeholders: true },
        ),
      ).toEqual([
        {
          table: "orders",
          qualifier: [],
          kind: "read",
          fields: ["id"],
          selector: ["label", "status", "total"],
          placeholders: [
            { field: "status", clause: "selector", placeholder: "status" },
          ],
        },
      ]);

      expect(
        touched(
          "SELECT id FROM orders WHERE total%s = 0 AND a % s = 0",
          dialect,
        ),
      ).toEqual(["read orders fields=id selector=total,s,a"]);
    },
  );

  it("finds no placeholder in an insert that copies rows from a query", () => {
    expect(
      bound("INSERT INTO archive (id) SELECT id FROM orders WHERE total > $1"),
    ).toEqual([]);
  });

  it("leaves an unqualified column out of a join, as the selector does", () => {
    expect(
      bound(
        "SELECT o.id FROM orders o JOIN tenants t ON t.id = o.tenant_id WHERE tenant_id = $1",
      ),
    ).toEqual([]);
  });
});

describe("a parameter written with the type it is read as", () => {
  it("reads the table either side of a cast", () => {
    expect(
      readSqlAccess(
        "UPDATE dim_account SET status = $1::text WHERE id = $2::integer",
      ),
    ).toEqual([
      {
        table: "dim_account",
        qualifier: [],
        kind: "write",
        fields: ["status"],
        selector: ["id"],
      },
    ]);
  });

  it("reads a cast to an array type", () => {
    expect(
      readSqlAccess("SELECT id FROM dim_account WHERE id = ANY($1::int[])"),
    ).toEqual([
      {
        table: "dim_account",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: ["id"],
      },
    ]);
  });

  it("reads a cast to a type the standard spells in several words", () => {
    expect(
      readSqlAccess(
        "SELECT id FROM dim_account WHERE seen_at = $1::timestamp with time zone",
      )[0]?.selector,
    ).toEqual(["seen_at"]);
  });

  it("reads a cast to a type a schema states, and one given a width", () => {
    expect(
      readSqlAccess("SELECT id FROM dim_account WHERE s = $1::public.state")[0]
        ?.table,
    ).toBe("dim_account");
    expect(
      readSqlAccess("SELECT id FROM dim_account WHERE s = $1::varchar(20)")[0]
        ?.table,
    ).toBe("dim_account");
  });

  it("reads a cast whose type the statement quotes", () => {
    expect(
      readSqlAccess('SELECT id FROM dim_account WHERE id = $1::"AccountId"')[0]
        ?.table,
    ).toBe("dim_account");
  });

  it("leaves a cast written inside a quoted name alone", () => {
    expect(
      readSqlAccess('SELECT id FROM "dim$1::text" WHERE id = $2::integer')[0]
        ?.table,
    ).toBe("dim$1::text");
  });
});

describe("a select that locks the rows it picks", () => {
  it("reads one that waits for the rows", () => {
    expect(
      readSqlAccess("SELECT id FROM jobs WHERE run_at < now() FOR UPDATE"),
    ).toEqual([
      {
        table: "jobs",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: ["run_at"],
      },
    ]);
  });

  it("reads one that steps over a row somebody else took", () => {
    expect(
      readSqlAccess("SELECT id FROM jobs FOR UPDATE SKIP LOCKED")[0]?.table,
    ).toBe("jobs");
    expect(
      readSqlAccess("SELECT id FROM jobs FOR SHARE NOWAIT")[0]?.table,
    ).toBe("jobs");
  });

  it("reads one that says which table it locks", () => {
    expect(
      readSqlAccess(
        "SELECT j.id FROM jobs j JOIN queues q ON q.id = j.queue_id FOR NO KEY UPDATE OF j",
      ).map((access) => access.table),
    ).toEqual(["jobs", "queues"]);
  });
});

describe("a WITH clause in front of a write", () => {
  it("reads the insert and the tables the clause feeds it from", () => {
    expect(
      readSqlAccess(
        "WITH due AS (SELECT id FROM jobs WHERE run_at < now() FOR UPDATE SKIP LOCKED) INSERT INTO job_runs (job_id) SELECT id FROM due",
      ),
    ).toEqual([
      {
        table: "job_runs",
        qualifier: [],
        kind: "write",
        fields: ["job_id"],
        selector: [],
      },
      {
        table: "jobs",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: ["run_at"],
      },
    ]);
  });

  it("reads the same clause in front of a delete", () => {
    expect(
      readSqlAccess(
        "WITH stale AS (SELECT id FROM jobs) DELETE FROM job_runs WHERE id IN (SELECT id FROM stale)",
      ).map((access) => access.table),
    ).toEqual(["job_runs", "jobs"]);
  });

  it("reads the same clause in front of an update", () => {
    expect(
      readSqlAccess(
        "WITH due AS (SELECT id FROM jobs) UPDATE job_runs SET state = $1 FROM due WHERE job_runs.id = due.id",
      ).map((access) => access.table),
    ).toEqual(["job_runs", "jobs"]);
  });

  it("does not report a name the clause gives one of its own queries", () => {
    expect(
      readSqlAccess(
        "WITH a AS (SELECT id FROM orders), b AS (SELECT id FROM a) INSERT INTO job_runs (job_id) SELECT id FROM b",
      ).map((access) => access.table),
    ).toEqual(["job_runs", "orders"]);
  });

  it("reads a clause that says how it is evaluated, or names its columns", () => {
    expect(
      readSqlAccess(
        "WITH due AS MATERIALIZED (SELECT id FROM jobs) INSERT INTO job_runs (job_id) SELECT id FROM due",
      ).map((access) => access.table),
    ).toEqual(["job_runs", "jobs"]);
    expect(
      readSqlAccess(
        "WITH due (job_id) AS (SELECT id FROM jobs) INSERT INTO job_runs (job_id) SELECT job_id FROM due",
      ).map((access) => access.table),
    ).toEqual(["job_runs", "jobs"]);
  });

  it("reads a clause when the text ends before the statement after it", () => {
    expect(
      readSqlAccess("WITH due AS (SELECT id FROM jobs)").map(
        (access) => access.table,
      ),
    ).toEqual(["jobs"]);
  });

  it("reads a clause whose name the statement quotes", () => {
    expect(
      readSqlAccess(
        'WITH "due rows" AS (SELECT id FROM jobs) INSERT INTO job_runs (job_id) SELECT id FROM "due rows"',
      ).map((access) => access.table),
    ).toEqual(["job_runs", "jobs"]);
  });

  it("reads a parenthesis inside a literal as text rather than as the end of the clause", () => {
    expect(
      readSqlAccess(
        "WITH due AS (SELECT id FROM jobs WHERE note = ')') INSERT INTO job_runs (job_id) SELECT id FROM due",
      ).map((access) => access.table),
    ).toEqual(["job_runs", "jobs"]);
  });

  it("reads a clause a comment runs through", () => {
    expect(
      readSqlAccess(
        "WITH due AS ( -- the ones that are ready\n SELECT id FROM jobs) INSERT INTO job_runs (job_id) SELECT id FROM due",
      ).map((access) => access.table),
    ).toEqual(["job_runs", "jobs"]);
  });

  it("reads a recursive clause", () => {
    expect(
      readSqlAccess(
        "WITH RECURSIVE tree AS (SELECT id FROM jobs) INSERT INTO job_runs (job_id) SELECT id FROM tree",
      ).map((access) => access.table),
    ).toEqual(["job_runs", "jobs"]);
  });

  it("reads a parenthesis inside a dollar-quoted literal as text too", () => {
    expect(
      readSqlAccess(
        "WITH due AS (SELECT id FROM jobs WHERE note = $tag$ ) $tag$) INSERT INTO job_runs (job_id) SELECT id FROM due",
      ).map((access) => access.table),
    ).toEqual(["job_runs", "jobs"]);
    expect(
      readSqlAccess(
        "WITH due AS (SELECT id FROM jobs WHERE note = $$ ) $$) INSERT INTO job_runs (job_id) SELECT id FROM due",
      ).map((access) => access.table),
    ).toEqual(["job_runs", "jobs"]);
  });

  it("reads a clause a comment interrupts before the name", () => {
    expect(
      readSqlAccess(
        "WITH /* the ones that are ready */ due AS (SELECT id FROM jobs) INSERT INTO job_runs (job_id) SELECT id FROM due",
      ).map((access) => access.table),
    ).toEqual(["job_runs", "jobs"]);
    expect(
      readSqlAccess(
        "-- a note\nWITH due AS (SELECT id FROM jobs) INSERT INTO job_runs (job_id) SELECT id FROM due",
      ).map((access) => access.table),
    ).toEqual(["job_runs", "jobs"]);
  });

  it("says nothing about a clause nothing closes", () => {
    expect(readSqlAccess("WITH due AS (SELECT id FROM jobs")).toEqual([]);
  });

  it("says nothing about a clause that states no name, or never says AS", () => {
    expect(
      readSqlAccess(
        "WITH (SELECT id FROM jobs) INSERT INTO job_runs (job_id) VALUES ($1)",
      ),
    ).toEqual([]);
    expect(readSqlAccess("WITH due SELECT id FROM jobs")).toEqual([]);
  });

  it("says nothing about a clause whose query is not parenthesised", () => {
    expect(
      readSqlAccess(
        "WITH due AS SELECT id FROM jobs INSERT INTO job_runs (job_id) VALUES ($1)",
      ),
    ).toEqual([]);
  });
});

describe("a kind of statement it does not read", () => {
  it("says nothing about one that parses but touches no rows", () => {
    expect(readSqlAccess("CREATE TABLE dim_account (id int)")).toEqual([]);
  });
});

describe("a query a FROM writes in place of a table", () => {
  it("reads the tables inside it", () => {
    expect(
      readSqlAccess(
        "SELECT dc.account_id, count(*) FROM (SELECT account_id FROM dim_contact WHERE active) dc JOIN dim_account a ON a.id = dc.account_id",
      ),
    ).toEqual([
      {
        table: "dim_account",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: [],
      },
      {
        table: "dim_contact",
        qualifier: [],
        kind: "read",
        fields: ["account_id"],
        selector: ["active"],
      },
    ]);
  });

  it("drops a column read through its alias, which names no base table", () => {
    const [account] = readSqlAccess(
      "SELECT dc.account_id FROM (SELECT account_id FROM dim_contact) dc JOIN dim_account a ON a.id = dc.account_id",
    );
    expect(account?.table).toBe("dim_account");
    expect(account?.fields).toEqual(["id"]);
  });

  it("leaves an unqualified column out, since the query could have supplied it", () => {
    const [account] = readSqlAccess(
      "SELECT account_id FROM (SELECT account_id FROM dim_contact) dc JOIN dim_account a ON a.id = dc.account_id",
    );
    expect(account?.fields).toEqual(["id"]);
  });

  it("reads one that is the only thing the FROM states", () => {
    expect(
      readSqlAccess(
        "SELECT s.total FROM (SELECT sum(amount) AS total FROM orders WHERE paid) s",
      ),
    ).toEqual([
      {
        table: "orders",
        qualifier: [],
        kind: "read",
        fields: ["amount"],
        selector: ["paid"],
      },
    ]);
  });

  it("reads one written inside another", () => {
    expect(
      readSqlAccess(
        "SELECT x.id FROM (SELECT y.id FROM (SELECT id FROM orders) y) x",
      ).map((access) => access.table),
    ).toEqual(["orders"]);
  });

  it("reads one that reads from a WITH clause, without reporting the name", () => {
    expect(
      readSqlAccess(
        "WITH c AS (SELECT id FROM refunds) SELECT d.id FROM (SELECT id FROM c) d JOIN orders o ON o.id = d.id",
      ).map((access) => access.table),
    ).toEqual(["orders", "refunds"]);
  });
});

describe.each(DIALECTS)(
  "a subquery in WHERE, SELECT, or EXISTS ($dialect)",
  (each) => {
    const { dialect, hole } = each;

    it("reads an IN subquery, keeps outer columns on the outer table, and drops unqualified inner columns", () => {
      expect(
        touched(
          "SELECT id FROM orders WHERE id IN (SELECT order_id FROM items)",
          dialect,
        ),
      ).toEqual([
        "read orders fields=id selector=id",
        "read items fields= selector=",
      ]);
      expect(
        touched(
          "SELECT id FROM orders WHERE id IN (SELECT items.order_id FROM items WHERE items.state = 'paid')",
          dialect,
        ),
      ).toEqual([
        "read orders fields=id selector=id",
        "read items fields=order_id selector=state",
      ]);
    });

    it("reads a subquery in SELECT and in EXISTS, placing correlated columns on the table their qualifier names", () => {
      expect(
        touched(
          "SELECT o.id, (SELECT count(*) FROM items i WHERE i.order_id = o.total) AS n FROM orders o",
          dialect,
        ),
      ).toEqual([
        "read orders fields=id selector=total",
        "read items fields= selector=order_id",
      ]);
      expect(
        touched(
          "SELECT o.id FROM orders o WHERE EXISTS (SELECT 1 FROM items i WHERE i.order_id = o.id AND status = 'open')",
          dialect,
        ),
      ).toEqual([
        "read orders fields=id selector=id",
        "read items fields= selector=order_id",
      ]);
    });

    it("reads subqueries inside UPDATE SET, DELETE WHERE, INSERT VALUES, and JOIN ON", () => {
      expect(
        touched(
          `UPDATE orders SET total = (SELECT sum(i.amount) FROM items i WHERE i.order_id = orders.id AND orders.tenant = ${hole}) WHERE id = ${hole}`,
          dialect,
        ),
      ).toEqual([
        "write orders fields=total selector=id,tenant",
        "read items fields=amount selector=order_id",
      ]);
      expect(
        touched(
          "DELETE FROM orders WHERE EXISTS (SELECT 1 FROM refunds r WHERE r.order_id = orders.id)",
          dialect,
        ),
      ).toEqual([
        "write orders fields= selector=id",
        "read refunds fields= selector=order_id",
      ]);
      expect(
        touched(
          "INSERT INTO runs (job_id) VALUES ((SELECT id FROM jobs WHERE active = 1))",
          dialect,
        ),
      ).toEqual([
        "write runs fields=job_id selector=",
        "read jobs fields=id selector=active",
      ]);
      expect(
        touched(
          "SELECT u.id FROM users u JOIN orders o ON o.user_id = u.id AND o.id IN (SELECT i.order_id FROM items i)",
          dialect,
        ),
      ).toEqual([
        "read users fields=id selector=",
        "read orders fields=user_id,id selector=",
        "read items fields=order_id selector=",
      ]);
    });
  },
);

describe("placeholders and scoping in expression subqueries", () => {
  it("keeps placeholders on the table their subquery qualifies, including correlated outer binds", () => {
    expect(
      readSqlAccess(
        "SELECT o.id, (SELECT o.tax FROM items i WHERE i.state = $1 AND o.tenant = $2) FROM orders o WHERE o.id = $3",
        { placeholders: true },
      ),
    ).toEqual([
      {
        table: "orders",
        qualifier: [],
        kind: "read",
        fields: ["id", "tax"],
        selector: ["id", "tenant"],
        placeholders: [
          { field: "id", clause: "selector", placeholder: 3 },
          { field: "tenant", clause: "selector", placeholder: 2 },
        ],
      },
      {
        table: "items",
        qualifier: [],
        kind: "read",
        fields: [],
        selector: ["state"],
        placeholders: [{ field: "state", clause: "selector", placeholder: 1 }],
      },
    ]);
  });

  it("reads an unqualified column in a scalar subquery when the outer select has no FROM", () => {
    expect(
      touched(
        "SELECT (SELECT order_id FROM items WHERE active = $1)",
        "postgresql",
      ),
    ).toEqual(["read items fields=order_id selector=active"]);
  });

  it("shadows an outer alias when an inner derived table or WITH name reuses it", () => {
    expect(
      touched(
        "WITH o AS (SELECT id FROM refunds) SELECT o.id FROM orders o WHERE EXISTS (SELECT o.code FROM (SELECT code FROM items) o)",
        "postgresql",
      ),
    ).toEqual([
      "read orders fields=id selector=",
      "read items fields= selector=",
      "read refunds fields=id selector=",
    ]);
  });
});

describe.each(DIALECTS)("a table a write reads from ($dialect)", (each) => {
  const { dialect, hole } = each;

  it("reads the table an insert takes its rows from", () => {
    expect(
      readSqlAccess("INSERT INTO runs (id) SELECT id FROM jobs", { dialect }),
    ).toEqual([
      {
        table: "runs",
        qualifier: [],
        kind: "write",
        fields: ["id"],
        selector: [],
      },
      {
        table: "jobs",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: [],
      },
    ]);
  });

  it("reads what that query picks its rows by", () => {
    expect(
      touched(
        "INSERT INTO runs (id) SELECT id FROM jobs WHERE jobs.state = 'x'",
        dialect,
      ),
    ).toEqual([
      "write runs fields=id selector=",
      "read jobs fields=id selector=state",
    ]);
  });

  it("reads every branch of a set operation an insert takes its rows from", () => {
    expect(
      touched(
        "INSERT INTO runs (id) SELECT id FROM jobs UNION SELECT id FROM queues",
        dialect,
      ),
    ).toEqual([
      "write runs fields=id selector=",
      "read jobs fields=id selector=",
      "read queues fields=id selector=",
    ]);
  });

  it("reads the table an update joins on to the one it writes", () => {
    expect(
      touched(
        `UPDATE runs JOIN jobs ON runs.job_id = jobs.id SET runs.s = ${hole}`,
        dialect,
      ),
    ).toEqual([
      "write runs fields=s selector=job_id",
      "read jobs fields=id selector=",
    ]);
  });

  it("reads the table a delete joins on to the one it writes", () => {
    expect(
      touched(
        "DELETE runs FROM runs JOIN jobs ON runs.job_id = jobs.id",
        dialect,
      ),
    ).toEqual([
      "write runs fields= selector=job_id",
      "read jobs fields=id selector=",
    ]);
  });

  it("reads the fields an update sets", () => {
    expect(
      touched(`UPDATE runs SET s = ${hole} WHERE id = ${hole}`, dialect),
    ).toEqual(["write runs fields=s selector=id"]);
  });

  it("says nothing about a delete that states its read side with USING", () => {
    expect(
      readSqlAccess("DELETE FROM runs USING jobs WHERE runs.job_id = jobs.id", {
        dialect,
      }),
    ).toEqual([]);
  });

  it("says nothing about an insert whose query it cannot parse", () => {
    expect(
      readSqlAccess("INSERT INTO runs (id) SELECT FROM WHERE", { dialect }),
    ).toEqual([]);
  });
});

describe("an update that states its read side with FROM", () => {
  it("reads both tables where the grammar takes the clause", () => {
    expect(
      readSqlAccess(
        "UPDATE runs SET s = $1 FROM jobs WHERE runs.job_id = jobs.id",
      ),
    ).toEqual([
      {
        table: "runs",
        qualifier: [],
        kind: "write",
        fields: ["s"],
        selector: ["job_id"],
      },
      {
        table: "jobs",
        qualifier: [],
        kind: "read",
        fields: [],
        selector: ["id"],
      },
    ]);
  });

  it("reads the same statement written through aliases", () => {
    expect(
      touched(
        "UPDATE runs r SET s = $1 FROM jobs j WHERE r.job_id = j.id",
        "postgresql",
      ),
    ).toEqual([
      "write runs fields=s selector=job_id",
      "read jobs fields= selector=id",
    ]);
  });

  it("reads a query the clause writes in place of a table", () => {
    expect(
      touched(
        "UPDATE runs SET s = $1 FROM (SELECT id FROM jobs) j WHERE runs.id = j.id",
        "postgresql",
      ),
    ).toEqual([
      "write runs fields=s selector=id",
      "read jobs fields=id selector=",
    ]);
  });

  it("leaves an unqualified field out, since either side could have supplied it", () => {
    expect(
      touched(
        "UPDATE runs SET s = $1 FROM jobs WHERE job_id = $2",
        "postgresql",
      ),
    ).toEqual(["write runs fields=s selector=", "read jobs fields= selector="]);
  });

  it("gives back the write alone where the grammar drops the clause", () => {
    expect(
      touched(
        "UPDATE runs SET s = @a FROM jobs WHERE runs.job_id = jobs.id",
        "bigquery",
      ),
    ).toEqual(["write runs fields=s selector=job_id"]);
  });

  it("says nothing where the grammar turns the clause down", () => {
    const sql = "UPDATE runs SET s = ? FROM jobs WHERE runs.job_id = jobs.id";
    expect(readSqlAccess(sql, { dialect: "mysql" })).toEqual([]);
    expect(touched(sql, "sqlite")).toEqual([
      "write runs fields=s selector=job_id",
      "read jobs fields= selector=id",
    ]);
  });
});

describe.each(DIALECTS)(
  "every branch of a set operation ($dialect)",
  (each) => {
    const { dialect } = each;

    it("reads both sides of a UNION", () => {
      expect(
        readSqlAccess("SELECT id FROM orders UNION SELECT id FROM refunds", {
          dialect,
        }),
      ).toEqual([
        {
          table: "orders",
          qualifier: [],
          kind: "read",
          fields: ["id"],
          selector: [],
        },
        {
          table: "refunds",
          qualifier: [],
          kind: "read",
          fields: ["id"],
          selector: [],
        },
      ]);
    });

    it("reads both sides of a UNION ALL", () => {
      expect(
        touched(
          "SELECT id FROM orders UNION ALL SELECT id FROM refunds",
          dialect,
        ),
      ).toEqual([
        "read orders fields=id selector=",
        "read refunds fields=id selector=",
      ]);
    });

    it("gives each branch the fields and the selector it states itself", () => {
      expect(
        touched(
          "SELECT id FROM orders WHERE total > 1 UNION SELECT ref FROM refunds WHERE amount > 2",
          dialect,
        ),
      ).toEqual([
        "read orders fields=id selector=total",
        "read refunds fields=ref selector=amount",
      ]);
    });

    it("reads a third branch", () => {
      expect(
        touched(
          "SELECT id FROM orders UNION SELECT id FROM refunds UNION SELECT id FROM chargebacks",
          dialect,
        ),
      ).toEqual([
        "read orders fields=id selector=",
        "read refunds fields=id selector=",
        "read chargebacks fields=id selector=",
      ]);
    });

    it("reads one a WITH clause states", () => {
      expect(
        touched(
          "WITH pair AS (SELECT id FROM orders UNION SELECT id FROM refunds) SELECT id FROM pair",
          dialect,
        ),
      ).toEqual([
        "read orders fields=id selector=",
        "read refunds fields=id selector=",
      ]);
    });

    it("reads one written in place of a table", () => {
      expect(
        touched(
          "SELECT b.id FROM (SELECT id FROM orders UNION SELECT id FROM refunds) b",
          dialect,
        ),
      ).toEqual([
        "read orders fields=id selector=",
        "read refunds fields=id selector=",
      ]);
    });

    it("says nothing about one whose second branch it cannot parse", () => {
      expect(
        readSqlAccess("SELECT id FROM orders UNION SELECT FROM WHERE", {
          dialect,
        }),
      ).toEqual([]);
    });
  },
);

describe.each(DIALECTS)(
  "a WITH clause in front of a select ($dialect)",
  (each) => {
    const { dialect } = each;

    it("reads the tables inside it, not the names it gives them", () => {
      expect(
        touched(
          "WITH recent AS (SELECT id FROM searchable) SELECT id FROM recent",
          dialect,
        ),
      ).toEqual(["read searchable fields=id selector="]);
    });

    it("says nothing about one whose query it cannot parse", () => {
      expect(
        readSqlAccess(
          "WITH recent AS (SELECT FROM WHERE) SELECT id FROM recent",
          {
            dialect,
          },
        ),
      ).toEqual([]);
    });
  },
);

describe("a set operation only some grammars take", () => {
  it("reads both sides of an INTERSECT and of an EXCEPT", () => {
    for (const dialect of ["postgresql", "mysql", "sqlite"]) {
      expect(
        touched(
          "SELECT id FROM orders INTERSECT SELECT id FROM refunds",
          dialect,
        ),
      ).toEqual([
        "read orders fields=id selector=",
        "read refunds fields=id selector=",
      ]);
      expect(
        touched("SELECT id FROM orders EXCEPT SELECT id FROM refunds", dialect),
      ).toEqual([
        "read orders fields=id selector=",
        "read refunds fields=id selector=",
      ]);
    }
  });

  it("says nothing where the grammar turns them down", () => {
    expect(
      readSqlAccess("SELECT id FROM orders INTERSECT SELECT id FROM refunds", {
        dialect: "bigquery",
      }),
    ).toEqual([]);
    expect(
      readSqlAccess("SELECT id FROM orders EXCEPT SELECT id FROM refunds", {
        dialect: "bigquery",
      }),
    ).toEqual([]);
  });
});

describe("what a statement hands the caller back", () => {
  it("adds a RETURNING field to the write", () => {
    for (const dialect of ["postgresql", "sqlite"]) {
      const hole = dialect === "postgresql" ? "$1" : "?";
      expect(
        readSqlAccess(
          `INSERT INTO runs (id) VALUES (${hole}) RETURNING id, created_at`,
          { dialect },
        ),
      ).toEqual([
        {
          table: "runs",
          qualifier: [],
          kind: "write",
          fields: ["id", "created_at"],
          selector: [],
        },
      ]);
    }
  });

  it("counts a field the statement both writes and hands back once", () => {
    expect(
      touched("UPDATE runs SET s = $1 WHERE id = $2 RETURNING s", "postgresql"),
    ).toEqual(["write runs fields=s selector=id"]);
  });

  it("adds what an update and a delete hand back", () => {
    expect(
      touched(
        "UPDATE runs SET s = $1 WHERE id = $2 RETURNING created_at",
        "postgresql",
      ),
    ).toEqual(["write runs fields=s,created_at selector=id"]);
    expect(
      touched("DELETE FROM runs WHERE id = $1 RETURNING id", "postgresql"),
    ).toEqual(["write runs fields=id selector=id"]);
  });

  it("reads a whole row handed back as the wildcard the pairing pass takes", () => {
    expect(
      touched("INSERT INTO runs (id) VALUES ($1) RETURNING *", "postgresql"),
    ).toEqual(["write runs fields=id,* selector="]);
  });

  it("says nothing where the grammar turns RETURNING down", () => {
    expect(
      readSqlAccess("INSERT INTO runs (id) VALUES (?) RETURNING id", {
        dialect: "mysql",
      }),
    ).toEqual([]);
    expect(
      readSqlAccess("INSERT INTO runs (id) VALUES (@a) RETURNING id", {
        dialect: "bigquery",
      }),
    ).toEqual([]);
  });
});

describe("what an insert does about a row that is already there", () => {
  it("adds the field it matches on and the field it then sets", () => {
    for (const { dialect, hole } of [
      { dialect: "postgresql", hole: "$1" },
      { dialect: "sqlite", hole: "?" },
    ]) {
      expect(
        readSqlAccess(
          `INSERT INTO users (email) VALUES (${hole}) ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name`,
          { dialect },
        ),
      ).toEqual([
        {
          table: "users",
          qualifier: [],
          kind: "write",
          fields: ["email", "name"],
          selector: [],
        },
      ]);
    }
  });

  it("reads what it narrows the rows it matched to", () => {
    for (const { dialect, hole } of [
      { dialect: "postgresql", hole: "$1" },
      { dialect: "sqlite", hole: "?" },
    ]) {
      expect(
        touched(
          `INSERT INTO users (email) VALUES (${hole}) ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name WHERE users.active`,
          dialect,
        ),
      ).toEqual(["write users fields=email,name selector=active"]);
    }
  });

  it("reads one that does nothing about it", () => {
    for (const { dialect, hole } of [
      { dialect: "postgresql", hole: "$1" },
      { dialect: "sqlite", hole: "?" },
    ]) {
      expect(
        touched(
          `INSERT INTO users (email) VALUES (${hole}) ON CONFLICT DO NOTHING`,
          dialect,
        ),
      ).toEqual(["write users fields=email selector="]);
    }
  });

  it("reads the same clause spelled ON DUPLICATE KEY UPDATE", () => {
    for (const { dialect, hole } of DIALECTS.filter(
      (each) => each.dialect !== "postgresql",
    )) {
      expect(
        touched(
          `INSERT INTO users (email) VALUES (${hole}) ON DUPLICATE KEY UPDATE name = VALUES(name)`,
          dialect,
        ),
      ).toEqual(["write users fields=email,name selector=name"]);
    }
  });

  it("says nothing where the grammar turns the clause down", () => {
    for (const { dialect, hole } of DIALECTS.filter(
      (each) => each.dialect !== "postgresql" && each.dialect !== "sqlite",
    )) {
      expect(
        readSqlAccess(
          `INSERT INTO users (email) VALUES (${hole}) ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name`,
          { dialect },
        ),
      ).toEqual([]);
    }
    expect(
      readSqlAccess(
        "INSERT INTO users (email) VALUES ($1) ON DUPLICATE KEY UPDATE name = VALUES(name)",
      ),
    ).toEqual([]);
  });
});

describe("a query written as a tagged template", () => {
  it("reads an interpolation as the parameter it becomes", () => {
    const sql = sqlFromParts(["SELECT id FROM users WHERE tenant = ", ""]);
    expect(sql).toBe("SELECT id FROM users WHERE tenant = $1");
    expect(readSqlAccess(sql)).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: ["tenant"],
      },
    ]);
  });

  it("numbers each interpolation in the order the query writes them", () => {
    expect(
      sqlFromParts(["UPDATE users SET email = ", " WHERE id = ", ""]),
    ).toBe("UPDATE users SET email = $1 WHERE id = $2");
  });

  it("reads a template with nothing interpolated as itself", () => {
    expect(sqlFromParts(["SELECT 1"])).toBe("SELECT 1");
  });
});

describe("a hole the source settled", () => {
  it("writes it into a quoted name", () => {
    const sql = sqlFromParts(
      ["SELECT id FROM `", "`"],
      [],
      ["analytics-prod.core.dim_account"],
    );

    expect(sql).toBe("SELECT id FROM `analytics-prod.core.dim_account`");
    expect(readSqlAccess(sql, { dialect: "bigquery" })).toEqual([
      {
        table: "dim_account",
        qualifier: ["analytics-prod", "core"],
        kind: "read",
        fields: ["id"],
        selector: [],
      },
    ]);
  });

  it("leaves a value position as a parameter, so a constant stays a selector", () => {
    const sql = sqlFromParts(
      ["SELECT id FROM users WHERE tier = ", ""],
      [],
      ["gold"],
    );

    expect(sql).toBe("SELECT id FROM users WHERE tier = $1");
    expect(readSqlAccess(sql)[0]?.selector).toEqual(["tier"]);
  });

  it("keeps a name a double quote opened apart from one it closed", () => {
    expect(
      sqlFromParts(['SELECT id FROM "', '" WHERE tier = ', ""], [], ["a", "b"]),
    ).toBe('SELECT id FROM "a" WHERE tier = $2');
  });

  it("drops a part of a name nothing settled, and keeps the table", () => {
    const sql = sqlFromParts(
      ["SELECT id FROM `", ".", ".dim_account`"],
      [],
      [],
    );

    expect(readSqlAccess(sql, { dialect: "bigquery" })).toEqual([
      {
        table: "dim_account",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: [],
      },
    ]);
  });

  it("keeps a read of a table nothing settled at all", () => {
    const sql = sqlFromParts(["SELECT id FROM `", "`"], [], []);

    expect(readSqlAccess(sql, { dialect: "bigquery" })).toEqual([
      {
        table: null,
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: [],
      },
    ]);
  });

  it("keeps the dataset when only the project was built at run time", () => {
    const sql = sqlFromParts(
      ["SELECT id FROM `", ".core.dim_account`"],
      [],
      [],
    );

    expect(readSqlAccess(sql, { dialect: "bigquery" })).toEqual([
      {
        table: "dim_account",
        qualifier: ["core"],
        kind: "read",
        fields: ["id"],
        selector: [],
      },
    ]);
  });
});

describe("a hole the statement writes a table name into", () => {
  it("reads an unquoted table after FROM", () => {
    const sql = sqlFromParts(
      ["SELECT id FROM ", " WHERE id = $1"],
      [],
      ["users"],
    );

    expect(sql).toBe("SELECT id FROM users WHERE id = $1");
    expect(readSqlAccess(sql)[0]).toMatchObject({
      table: "users",
      kind: "read",
      fields: ["id"],
    });
  });

  it("reads the second table of a join out of a hole after JOIN", () => {
    const sql = sqlFromParts(
      ["SELECT u.id, o.total FROM users u JOIN ", " o ON o.user_id = u.id"],
      [],
      ["orders"],
    );

    expect(readSqlAccess(sql).map((access) => access.table)).toEqual([
      "users",
      "orders",
    ]);
  });

  it("leaves a hole after WHERE the parameter it was", () => {
    const sql = sqlFromParts(
      ["SELECT id FROM users WHERE tier = ", ""],
      [],
      ["gold"],
    );

    expect(sql).toBe("SELECT id FROM users WHERE tier = $1");
    expect(readSqlAccess(sql)[0]?.selector).toEqual(["tier"]);
  });

  it("keeps a read where the table after FROM settled nothing", () => {
    const sql = sqlFromParts(["SELECT id FROM ", ""], [], []);

    expect(readSqlAccess(sql)).toMatchObject([
      { table: null, kind: "read", fields: ["id"] },
    ]);
  });

  it("says where the caller would look a table up", () => {
    const sql = sqlFromParts(
      ["UPDATE ", " SET state = ", " WHERE id = ", ""],
      [],
      ["{options.table}", "{state}", "{id}"],
    );

    expect(readSqlAccess(sql)).toMatchObject([
      {
        table: "{options.table}",
        kind: "write",
        fields: ["state"],
        selector: ["id"],
      },
    ]);
  });

  it("fills in a name that is read in part", () => {
    const sql = sqlFromParts(["SELECT id FROM ", ""], [], ["{stage}_orders"]);

    expect(tablesIn(sql)).toEqual(["{stage}_orders"]);
  });

  it("reads two holes next to each other as one name", () => {
    const parts = ["SELECT id FROM ", "", " WHERE id = ", ""];

    expect(tablesIn(sqlFromParts(parts, [], ["{schema}", "orders"]))).toEqual([
      "{schema}orders",
    ]);
    expect(tablesIn(sqlFromParts(parts, ["orders"]))).toEqual(["orders{}"]);
    expect(tablesIn(sqlFromParts(parts))).toEqual([null]);
  });

  it("reads one hole written twice as one table, and two holes as two", () => {
    const parts = [
      "SELECT a.id FROM ",
      " a JOIN ",
      " b ON b.order_id = a.id WHERE a.id = ",
      "",
    ];

    expect(tablesIn(sqlFromParts(parts, [], ["{a}", "{b}"]))).toEqual([
      "{a}",
      "{b}",
    ]);
    expect(tablesIn(sqlFromParts(parts, [], ["{a}", "{a}"]))).toEqual(["{a}"]);
    expect(tablesIn(sqlFromParts(parts))).toEqual([null, null]);
  });

  it("gives an unread table the columns the statement asks it for", () => {
    const sql = sqlFromParts(
      [
        "SELECT o.id, t.name FROM orders o JOIN ",
        " t ON t.order_id = o.id WHERE t.kind = ",
        "",
      ],
      [],
      ["{table}"],
    );

    expect(readSqlAccess(sql)).toMatchObject([
      { table: "orders", fields: ["id"], selector: [] },
      { table: "{table}", fields: ["name", "order_id"], selector: ["kind"] },
    ]);
  });
});

describe("an unread part inside a SQL name", () => {
  it("keeps the part it read of an unquoted table's name", () => {
    const suffix = ["SELECT id FROM archive_", " WHERE id = :id"];
    expect(tablesIn(sqlFromParts(suffix))).toEqual(["archive_{}"]);
    expect(tablesIn(sqlFromParts(suffix, [], ["{table}"]))).toEqual([
      "archive_{table}",
    ]);

    const prefix = ["SELECT id FROM ", "_orders WHERE id = :id"];
    expect(tablesIn(sqlFromParts(prefix))).toEqual(["{}_orders"]);
    expect(tablesIn(sqlFromParts(prefix, [], ["{stage}"]))).toEqual([
      "{stage}_orders",
    ]);
  });

  it("fills in a settled part next to a literal table prefix", () => {
    const sql = sqlFromParts(
      ["SELECT id FROM archive_", " WHERE id = :id"],
      [],
      ["orders"],
    );
    expect(readSqlAccess(sql)[0]).toMatchObject({
      table: "archive_orders",
      kind: "read",
      fields: ["id"],
      selector: ["id"],
    });
  });

  it("keeps the part it read of a quoted name in Postgres, MySQL, SQLite, and BigQuery", () => {
    expect(
      tablesIn(
        sqlFromParts(['SELECT id FROM "archive_', '"'], [], ["{Table}"]),
      ),
    ).toEqual(["archive_{Table}"]);
    expect(
      tablesIn(sqlFromParts(["SELECT `id` FROM `archive_", "`"]), "mysql"),
    ).toEqual(["archive_{}"]);
    expect(
      tablesIn(sqlFromParts(['SELECT id FROM "archive_', '"']), "sqlite"),
    ).toEqual(["archive_{}"]);
    expect(
      readSqlAccess(
        sqlFromParts(["SELECT id FROM `analytics.core.archive_", "`"]),
        { dialect: "bigquery" },
      ),
    ).toMatchObject([
      { table: "archive_{}", qualifier: ["analytics", "core"] },
    ]);
  });

  it("keeps unread tables in INSERT INTO, UPDATE, and DELETE", () => {
    expect(
      readSqlAccess(
        sqlFromParts(["INSERT INTO archive_", " (id) VALUES ($1)"]),
      ),
    ).toMatchObject([{ table: "archive_{}", kind: "write", fields: ["id"] }]);
    expect(
      readSqlAccess(
        sqlFromParts(["UPDATE archive_", " SET email = $1 WHERE id = $2"]),
      ),
    ).toMatchObject([
      {
        table: "archive_{}",
        kind: "write",
        fields: ["email"],
        selector: ["id"],
      },
    ]);
    expect(
      readSqlAccess(sqlFromParts(["DELETE FROM archive_", " WHERE id = $1"])),
    ).toMatchObject([
      { table: "archive_{}", kind: "write", fields: [], selector: ["id"] },
    ]);
  });

  it("keeps the known and the unread table in JOIN, INSERT SELECT, and UPDATE FROM", () => {
    const joined = sqlFromParts([
      "SELECT u.email FROM users u JOIN archive_",
      " a ON a.user_id = u.id",
    ]);
    expect(readSqlAccess(joined)).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["email", "id"],
        selector: [],
      },
      {
        table: "archive_{}",
        qualifier: [],
        kind: "read",
        fields: ["user_id"],
        selector: [],
      },
    ]);

    const mysqlJoined = sqlFromParts([
      "SELECT u.`email` FROM `users` u JOIN `archive_",
      "` a ON a.`user_id` = u.`id`",
    ]);
    expect(readSqlAccess(mysqlJoined, { dialect: "mysql" })).toMatchObject([
      { table: "users", kind: "read", fields: ["email", "id"], selector: [] },
      { table: "archive_{}", kind: "read", fields: ["user_id"], selector: [] },
    ]);

    const unqualifiedJoin = sqlFromParts([
      "SELECT id FROM users JOIN archive_",
      " ON users.id = 1",
    ]);
    expect(readSqlAccess(unqualifiedJoin)).toMatchObject([
      { table: "users", kind: "read", fields: ["id"], selector: [] },
      { table: "archive_{}", kind: "read", fields: [], selector: [] },
    ]);

    const insertSelect = sqlFromParts([
      "INSERT INTO archive_",
      " (id) SELECT id FROM jobs",
    ]);
    expect(readSqlAccess(insertSelect)).toMatchObject([
      { table: "archive_{}", kind: "write", fields: ["id"], selector: [] },
      { table: "jobs", kind: "read", fields: ["id"], selector: [] },
    ]);

    const updateFrom = sqlFromParts([
      "UPDATE archive_",
      " SET state = $1 FROM jobs WHERE jobs.id = $2",
    ]);
    expect(readSqlAccess(updateFrom)).toMatchObject([
      { table: "archive_{}", kind: "write", fields: ["state"], selector: [] },
      { table: "jobs", kind: "read", fields: [], selector: ["id"] },
    ]);
  });

  it("stops the qualifier at a schema part with an unread piece and keeps the table", () => {
    const datasetUnread = sqlFromParts([
      "SELECT id FROM `analytics.core_",
      ".dim_account`",
    ]);
    expect(readSqlAccess(datasetUnread, { dialect: "bigquery" })).toEqual([
      {
        table: "dim_account",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: [],
      },
    ]);

    const projectUnread = sqlFromParts([
      "SELECT id FROM `proj_",
      ".core.dim_account`",
    ]);
    expect(readSqlAccess(projectUnread, { dialect: "bigquery" })).toEqual([
      {
        table: "dim_account",
        qualifier: ["core"],
        kind: "read",
        fields: ["id"],
        selector: [],
      },
    ]);
  });

  it("drops columns with an unread part while keeping settled columns and value placeholder order", () => {
    const selected = sqlFromParts([
      "SELECT col_",
      ", id FROM users WHERE filter_",
      " = ",
      " AND tenant_id = ",
      "",
    ]);
    expect(readSqlAccess(selected, { placeholders: true })).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: ["tenant_id"],
        placeholders: [
          { field: "tenant_id", clause: "selector", placeholder: 4 },
        ],
      },
    ]);

    const inserted = sqlFromParts([
      "INSERT INTO users (col_",
      ", email) VALUES (",
      ", ",
      ")",
    ]);
    expect(readSqlAccess(inserted, { placeholders: true })).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "write",
        fields: ["email"],
        selector: [],
        placeholders: [{ field: "email", clause: "fields", placeholder: 3 }],
      },
    ]);

    const updated = sqlFromParts([
      "UPDATE users SET col_",
      " = ",
      ", email = ",
      " WHERE id = ",
      "",
    ]);
    expect(readSqlAccess(updated, { placeholders: true })).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "write",
        fields: ["email"],
        selector: ["id"],
        placeholders: [
          { field: "email", clause: "fields", placeholder: 3 },
          { field: "id", clause: "selector", placeholder: 4 },
        ],
      },
    ]);
  });

  it("keeps a dollar sign the source itself wrote in a name", () => {
    expect(readSqlAccess('SELECT id FROM "pg$stats" WHERE id = $1')).toEqual([
      {
        table: "pg$stats",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: ["id"],
      },
    ]);

    expect(
      readSqlAccess("SELECT `id` FROM `pg$stats` WHERE id = ?", {
        dialect: "mysql",
      }),
    ).toEqual([
      {
        table: "pg$stats",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: ["id"],
      },
    ]);

    const withDollarCol = sqlFromParts(['SELECT "col$1" FROM "pg$stats"']);
    expect(readSqlAccess(withDollarCol)).toEqual([
      {
        table: "pg$stats",
        qualifier: [],
        kind: "read",
        fields: ["col$1"],
        selector: [],
      },
    ]);
  });

  it("keeps an interpolation inside a single-quoted string literal as a value", () => {
    const sql = sqlFromParts([
      "SELECT id FROM users WHERE tag = 'archive_",
      "'",
    ]);
    expect(sql).toBe("SELECT id FROM users WHERE tag = 'archive_$1'");
    expect(readSqlAccess(sql)).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: ["tag"],
      },
    ]);
  });

  it("ignores apostrophes inside line and block comments, including holes inside comments", () => {
    const lineComment = sqlFromParts(
      ["-- don't lock\nSELECT id FROM ", ""],
      [],
      ["users"],
    );
    expect(readSqlAccess(lineComment)).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: [],
      },
    ]);

    const blockComment = sqlFromParts(
      ["/* it's slow */ SELECT id FROM ", ""],
      [],
      ["users"],
    );
    expect(readSqlAccess(blockComment)).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: [],
      },
    ]);

    const holeInBlockComment = sqlFromParts(
      ["/* note ", " it's ok */ SELECT id FROM ", ""],
      [],
      [null, "users"],
    );
    expect(readSqlAccess(holeInBlockComment)).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: [],
      },
    ]);

    const holeInLineComment = sqlFromParts(
      ["-- don't ", "\nSELECT id FROM ", ""],
      [],
      [null, "users"],
    );
    expect(readSqlAccess(holeInLineComment)).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: [],
      },
    ]);
  });

  it("treats brackets in ARRAY[...] and subscript expressions as values, not quoted names", () => {
    const arraySql = sqlFromParts([
      "SELECT id FROM users WHERE id = ANY(ARRAY[",
      "])",
    ]);
    expect(arraySql).toBe("SELECT id FROM users WHERE id = ANY(ARRAY[$1])");
    expect(readSqlAccess(arraySql)).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: ["id"],
      },
    ]);

    const subscriptSql = sqlFromParts([
      "SELECT id FROM users WHERE tags[",
      "] = ",
      "",
    ]);
    expect(subscriptSql).toBe("SELECT id FROM users WHERE tags[$1] = $2");
  });

  it("keeps hand-numbered parameters like $${n} as value parameters", () => {
    const whereSql = sqlFromParts(["SELECT id FROM users WHERE id = $", ""]);
    expect(whereSql).toBe("SELECT id FROM users WHERE id = $1");
    expect(readSqlAccess(whereSql, { placeholders: true })).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["id"],
        selector: ["id"],
        placeholders: [{ field: "id", clause: "selector", placeholder: 1 }],
      },
    ]);

    const insertSql = sqlFromParts([
      "INSERT INTO users (a, b) VALUES ($",
      ", $",
      ")",
    ]);
    expect(insertSql).toBe("INSERT INTO users (a, b) VALUES ($1, $2)");
    expect(readSqlAccess(insertSql, { placeholders: true })).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "write",
        fields: ["a", "b"],
        selector: [],
        placeholders: [
          { field: "a", clause: "fields", placeholder: 1 },
          { field: "b", clause: "fields", placeholder: 2 },
        ],
      },
    ]);
  });
});

describe("a table name a caller read off an argument", () => {
  it("splits it the way a table in a statement is split", () => {
    expect(splitQualifiedTable("analytics-prod.core.dim_account")).toEqual({
      table: "dim_account",
      qualifier: ["analytics-prod", "core"],
    });
  });

  it("gives a bare name no qualifier", () => {
    expect(splitQualifiedTable("dim_account")).toEqual({
      table: "dim_account",
      qualifier: [],
    });
  });

  it("drops a namespace nothing settled and keeps the table", () => {
    expect(splitQualifiedTable("$1.$2.dim_account")).toEqual({
      table: "dim_account",
      qualifier: [],
    });
  });

  it("stops at the first unsettled part, reading outward from the table", () => {
    expect(splitQualifiedTable("analytics.$1.dim_account")?.qualifier).toEqual(
      [],
    );
  });

  it("keeps a dataset the source settled when only the project is unsettled", () => {
    expect(splitQualifiedTable("$1.core.dim_account")?.qualifier).toEqual([
      "core",
    ]);
  });

  it("keeps both namespaces when the source settled the whole name", () => {
    expect(
      splitQualifiedTable("analytics.core.dim_account")?.qualifier,
    ).toEqual(["analytics", "core"]);
  });

  it("says nothing about a table nothing settled", () => {
    expect(splitQualifiedTable("$1")).toBeNull();
  });
});

describe("the dialects it reads", () => {
  it("reads MySQL, where a name is quoted with backticks", () => {
    expect(
      readSqlAccess("SELECT `id`, `email` FROM `users` WHERE tenant_id = ?", {
        dialect: "mysql",
      }),
    ).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["id", "email"],
        selector: ["tenant_id"],
      },
    ]);
  });

  it("reads SQLite", () => {
    expect(
      readSqlAccess("INSERT INTO sessions (id, expires_at) VALUES (?, ?)", {
        dialect: "sqlite",
      }),
    ).toEqual([
      {
        table: "sessions",
        qualifier: [],
        kind: "write",
        fields: ["id", "expires_at"],
        selector: [],
      },
    ]);
  });

  it("reads double-quoted columns, ON CONFLICT, and parenthesized joins in SQLite while keeping MySQL double-quoted strings as literals", () => {
    expect(
      readSqlAccess(
        'SELECT "id", "email" FROM "users" WHERE "tenant_id" = ? AND "name" GLOB \'*a*\'',
        { dialect: "sqlite", placeholders: true },
      ),
    ).toEqual([
      {
        table: "users",
        qualifier: [],
        kind: "read",
        fields: ["id", "email"],
        selector: ["tenant_id", "name"],
        placeholders: [
          { field: "tenant_id", clause: "selector", placeholder: 1 },
        ],
      },
    ]);

    expect(touched('DELETE FROM "orders" WHERE "id" = 1', "sqlite")).toEqual([
      "write orders fields= selector=id",
    ]);

    expect(
      touched(sqlFromParts(['SELECT "col_', '", "id" FROM "users"']), "sqlite"),
    ).toEqual(["read users fields=id selector="]);

    expect(
      touched(
        "INSERT INTO `order_items` (`order_id`, `sku`) VALUES (2, 'MUG-9') ON CONFLICT (`id`) DO UPDATE SET `order_id` = `excluded`.`order_id` RETURNING `id`",
        "sqlite",
      ),
    ).toEqual(["write order_items fields=order_id,sku,id selector="]);

    expect(
      touched(
        "SELECT `orders`.`id`, `products`.`title` FROM (`orders` INNER JOIN (`order_items` INNER JOIN `products` ON (`order_items`.`product_id` = `products`.`id`)) ON (`order_items`.`order_id` = `orders`.`id`)) WHERE (`orders`.`id` = ?)",
        "sqlite",
      ),
    ).toEqual([
      "read orders fields=id selector=id",
      "read order_items fields=order_id,product_id selector=",
      "read products fields=title,id selector=",
    ]);

    expect(
      touched(
        "WITH due AS (SELECT email FROM jobs) INSERT INTO users (email) SELECT email FROM due ON CONFLICT (email) DO NOTHING",
        "sqlite",
      ),
    ).toEqual([
      "write users fields=email selector=",
      "read jobs fields=email selector=",
    ]);

    expect(
      touched('SELECT id FROM users WHERE status = "active"', "mysql"),
    ).toEqual(["read users fields=id selector=status"]);
  });

  it.each([
    'SELECT id FROM users WHERE status = "active"',
    'SELECT id FROM users WHERE "status" = "active"',
    'SELECT id FROM users WHERE status IN ("active", "new")',
    'SELECT id FROM users WHERE status LIKE "a%"',
    'SELECT id FROM users WHERE status BETWEEN "a" AND "b"',
  ])(
    "doesn't take a compared text in double quotes for a column in SQLite: %s",
    (sql) => {
      expect(touched(sql, "sqlite")).toEqual([
        "read users fields=id selector=status",
      ]);
    },
  );

  it("keeps the columns on both sides of a comparison in SQLite", () => {
    expect(
      touched(
        'SELECT id FROM users WHERE ? = "status" AND a = b + 1',
        "sqlite",
      ),
    ).toEqual(["read users fields=id selector=status,a,b"]);
  });

  it("reads BigQuery, splitting the project and the dataset off the table", () => {
    expect(
      readSqlAccess(
        "SELECT event_name FROM `proj.dataset.events` WHERE event_date = @d",
        { dialect: "bigquery" },
      ),
    ).toEqual([
      {
        table: "events",
        qualifier: ["proj", "dataset"],
        kind: "read",
        fields: ["event_name"],
        selector: ["event_date"],
      },
    ]);
  });

  it("reads a BigQuery table written with its dataset and no project", () => {
    const [access] = readSqlAccess("SELECT id FROM `core.dim_account`", {
      dialect: "bigquery",
    });
    expect(access).toMatchObject({
      table: "dim_account",
      qualifier: ["core"],
    });
  });

  it("reads a BigQuery delete, whose grammar puts the table in the alias", () => {
    expect(
      readSqlAccess("DELETE FROM `proj.dataset.events` WHERE id = @id", {
        dialect: "bigquery",
      }),
    ).toEqual([
      {
        table: "events",
        qualifier: ["proj", "dataset"],
        kind: "write",
        fields: [],
        selector: ["id"],
      },
    ]);
  });

  it("reads Postgres under the one name the store goes by", () => {
    const [access] = readSqlAccess("SELECT id FROM users", {
      dialect: "postgresql",
    });
    expect(access.table).toBe("users");
    expect(
      readSqlAccess("SELECT id FROM users", { dialect: "postgres" }),
    ).toEqual([]);
  });
});

describe("columns read in any clause of a statement", () => {
  it("counts columns in JOIN ON, JOIN USING, GROUP BY, HAVING, ORDER BY, and DISTINCT ON", () => {
    expect(
      touched(
        "SELECT o.id, u.email FROM orders o JOIN users u ON o.user_id = u.id",
        "postgresql",
      ),
    ).toEqual([
      "read orders fields=id,user_id selector=",
      "read users fields=email,id selector=",
    ]);

    expect(
      touched(
        "SELECT o.id FROM orders o JOIN users u USING (user_id)",
        "postgresql",
      ),
    ).toEqual([
      "read orders fields=id,user_id selector=",
      "read users fields=user_id selector=",
    ]);

    expect(
      touched(
        "SELECT status FROM orders GROUP BY status, region HAVING sum(total) > 10 ORDER BY created_at DESC",
        "postgresql",
      ),
    ).toEqual(["read orders fields=status,region,total,created_at selector="]);

    expect(
      touched(
        "SELECT DISTINCT ON (tenant_id) id FROM orders ORDER BY tenant_id, updated_at DESC",
        "postgresql",
      ),
    ).toEqual(["read orders fields=id,tenant_id,updated_at selector="]);
  });

  it("counts a USING column on the table a query is joined to, and on no earlier table once there are two", () => {
    expect(
      touched(
        "SELECT o.id FROM orders o JOIN (SELECT user_id FROM users) u USING (user_id)",
        "postgresql",
      ),
    ).toEqual([
      "read orders fields=id,user_id selector=",
      "read users fields=user_id selector=",
    ]);

    expect(
      touched(
        "SELECT o.id FROM orders o JOIN users u ON o.user_id = u.id JOIN plans p USING (plan_id)",
        "postgresql",
      ),
    ).toEqual([
      "read orders fields=id,user_id selector=",
      "read users fields=id selector=",
      "read plans fields=plan_id selector=",
    ]);
  });

  it("does not turn a SELECT output alias used in GROUP BY or ORDER BY into a table column", () => {
    expect(
      touched(
        "SELECT status AS state, count(*) AS cnt FROM orders GROUP BY state HAVING cnt > 1 ORDER BY cnt DESC, created_at",
        "postgresql",
      ),
    ).toEqual(["read orders fields=status,created_at selector="]);
  });

  it("reads right-hand-side columns in UPDATE SET without marking them as written", () => {
    expect(
      touched(
        "UPDATE orders SET total = subtotal + tax WHERE id = $1",
        "postgresql",
      ),
    ).toEqual(["write orders fields=total selector=subtotal,tax,id"]);

    expect(
      touched(
        "UPDATE orders o SET status = u.plan FROM users u WHERE o.user_id = u.id",
        "postgresql",
      ),
    ).toEqual([
      "write orders fields=status selector=user_id",
      "read users fields=plan selector=id",
    ]);
  });

  it("counts columns in CTEs and subqueries in HAVING and ORDER BY", () => {
    expect(
      touched(
        "WITH recent AS (SELECT user_id FROM orders GROUP BY user_id HAVING count(total) > 1) SELECT u.email FROM recent r JOIN users u ON u.id = r.user_id",
        "postgresql",
      ),
    ).toEqual([
      "read users fields=email,id selector=",
      "read orders fields=user_id,total selector=",
    ]);

    expect(
      touched(
        "SELECT o.id FROM orders o GROUP BY o.id HAVING count(*) > (SELECT min(t.threshold) FROM limits t WHERE t.kind = o.kind)",
        "postgresql",
      ),
    ).toEqual([
      "read orders fields=id selector=kind",
      "read limits fields=threshold selector=kind",
    ]);
  });
});
