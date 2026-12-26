import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  bindGoProject,
  discoverGoProject,
  emitGoFacts,
  goDeclaredEffectsAt,
  goReadSites,
  readGoFiles,
} from "@suss/adapter-go";
import { Database } from "@suss/datalog";

import {
  databaseSqlFramework,
  declares,
  optionsSchema,
  preparedCalls,
  statementCalls,
} from "./index.js";

import type { DatabaseSqlOptions } from "./index.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

interface Access {
  kind: string;
  container: string;
  fields: readonly string[];
  selector: readonly string[];
  operation: string;
  storageSystem: string | null;
}

/** Every table access the pack records in one Go file, in source order. */
async function accessesIn(
  source: string,
  storageSystem: DatabaseSqlOptions["storageSystem"] = "postgresql",
): Promise<Access[]> {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-database-sql-")),
  );
  tempDirs.push(root);
  fs.writeFileSync(
    path.join(root, "go.mod"),
    "module example.com/app\n\ngo 1.22\n",
  );
  fs.writeFileSync(path.join(root, "store.go"), source);

  const project = discoverGoProject(root);
  const read = await readGoFiles(project);
  const db = new Database();
  const facts = emitGoFacts(db, project, read);
  bindGoProject(db, { files: read.files, facts });
  const pack = databaseSqlFramework({ storageSystem });
  return read.files.flatMap((file) =>
    goReadSites(file.root).flatMap((site) =>
      goDeclaredEffectsAt(site, file.path, [pack], db).map((effect) => {
        if (
          effect.type !== "interaction" ||
          effect.interaction.class !== "storage-access" ||
          effect.binding.semantics.name !== "storage"
        ) {
          throw new Error(`expected a table access, got ${effect.type}`);
        }
        const { kind, fields, selector, operation } = effect.interaction;
        const { container, storageSystem: system } = effect.binding.semantics;
        return {
          kind,
          container: container ?? "",
          fields,
          selector: selector ?? [],
          operation: operation ?? "",
          storageSystem: system,
        };
      }),
    ),
  );
}

/** Each access as `kind table [columns] by [columns] operation`. */
async function linesIn(source: string): Promise<string[]> {
  return (await accessesIn(source)).map(
    ({ kind, container, fields, selector, operation }) =>
      `${kind} ${container} [${fields}] by [${selector}] ${operation}`,
  );
}

/** The same, for statements in the body of one function. */
function linesOf(...body: string[]): Promise<string[]> {
  return linesIn(
    [
      "package store",
      "",
      "import (",
      '\t"context"',
      '\t"database/sql"',
      ")",
      "",
      "func run(ctx context.Context, db *sql.DB, conn *sql.Conn, tx *sql.Tx) {",
      ...body.map((line) => `\t${line}`),
      "}",
    ].join("\n"),
  );
}

describe("a statement passed to a database", () => {
  it.each([
    ["Query", 'db.Query("SELECT id, email FROM users WHERE tier = $1", 1)'],
    [
      "QueryRow",
      'db.QueryRow("SELECT id, email FROM users WHERE tier = $1", 1)',
    ],
    [
      "QueryContext",
      'db.QueryContext(ctx, "SELECT id, email FROM users WHERE tier = $1", 1)',
    ],
    [
      "QueryRowContext",
      'db.QueryRowContext(ctx, "SELECT id, email FROM users WHERE tier = $1", 1)',
    ],
  ])("reads the table and columns %s selects", async (operation, call) => {
    expect(await linesOf(call)).toEqual([
      `read users [id,email] by [tier] ${operation}`,
    ]);
  });

  it.each([
    ["Exec", 'db.Exec("UPDATE users SET email = $1 WHERE id = $2", "a", 1)'],
    [
      "ExecContext",
      'db.ExecContext(ctx, "UPDATE users SET email = $1 WHERE id = $2", "a", 1)',
    ],
  ])("reads the table and columns %s writes", async (operation, call) => {
    expect(await linesOf(call)).toEqual([
      `write users [email] by [id] ${operation}`,
    ]);
  });

  it("reads a statement kept in a raw string over several lines", async () => {
    expect(
      await linesOf(
        "query := `",
        "\tSELECT id",
        "\tFROM users",
        "\tWHERE email = $1",
        "`",
        'db.QueryRow(query, "a")',
      ),
    ).toEqual(["read users [id] by [email] QueryRow"]);
  });

  it("keeps an access to a table it can't read, with the part of the name it read", async () => {
    expect(
      await linesIn(`package store

import (
	"database/sql"
	"fmt"
)

func run(db *sql.DB, table string) {
	db.Query("SELECT id FROM " + table)
	db.Exec(fmt.Sprintf("DELETE FROM archive_%s WHERE id = $1", table), 1)
}
`),
    ).toEqual([
      "read {table} [id] by [] Query",
      "write archive_{table} [] by [id] Exec",
    ]);
  });

  it("records nothing for a statement it can't read or one with no table", async () => {
    expect(
      await linesIn(`package store

import "database/sql"

func run(db *sql.DB, query string) {
	db.Query(query)
	db.Exec("BEGIN")
}
`),
    ).toEqual([]);
  });
});

describe("where the database comes from", () => {
  it("reads one opened in the function and one kept in a struct field", async () => {
    expect(
      await linesIn(`package store

import "database/sql"

type users struct {
	db *sql.DB
}

func open() {
	db, _ := sql.Open("postgres", "dsn")
	db.Query("SELECT id FROM opened")
}

func (u *users) all() {
	u.db.Query("SELECT id FROM kept")
}
`),
    ).toEqual(["read opened [id] by [] Query", "read kept [id] by [] Query"]);
  });

  it("reads a connection and a transaction, declared or started here", async () => {
    expect(
      await linesOf(
        'conn.QueryContext(ctx, "SELECT id FROM on_conn")',
        'tx.Exec("DELETE FROM on_tx WHERE id = $1", 1)',
        "begun, _ := db.Begin()",
        'begun.Exec("DELETE FROM on_begun WHERE id = $1", 1)',
        "taken, _ := db.Conn(ctx)",
        "started, _ := taken.BeginTx(ctx, nil)",
        'started.Exec("DELETE FROM on_started WHERE id = $1", 1)',
      ),
    ).toEqual([
      "read on_conn [id] by [] QueryContext",
      "write on_tx [] by [id] Exec",
      "write on_begun [] by [id] Exec",
      "write on_started [] by [id] Exec",
    ]);
  });

  it("leaves another type's Query and Exec alone", async () => {
    expect(
      await linesIn(`package store

import "syscall"

type search struct{}

func (s *search) Query(text string) {}

func run(s *search) {
	s.Query("SELECT id FROM index")
	syscall.Exec("SELECT id FROM users", nil, nil)
}
`),
    ).toEqual([]);
  });

  it("leaves the method a struct writes over an embedded database's alone", async () => {
    expect(
      await linesIn(`package store

import "database/sql"

type tagged struct {
	*sql.DB
}

func (t *tagged) Query(name string) {}

func run(t *tagged) {
	t.Query("SELECT id FROM users")
}
`),
    ).toEqual([]);
  });
});

describe("a prepared statement", () => {
  it("records the call that prepares it and each call that runs it", async () => {
    expect(
      await linesOf(
        'stmt, _ := db.Prepare("SELECT id FROM users WHERE email = $1")',
        'stmt.QueryRow("a")',
      ),
    ).toEqual([
      "read users [id] by [email] Prepare",
      "read users [id] by [email] QueryRow",
    ]);
  });

  it("reads one prepared with a context on a transaction", async () => {
    expect(
      await linesOf(
        'stmt, _ := tx.PrepareContext(ctx, "INSERT INTO users (id) VALUES ($1)")',
        "stmt.ExecContext(ctx, 1)",
      ),
    ).toEqual([
      "write users [id] by [] PrepareContext",
      "write users [id] by [] ExecContext",
    ]);
  });

  it("records nothing for a statement prepared somewhere else", async () => {
    expect(
      await linesIn(`package store

import "database/sql"

func run(stmt *sql.Stmt) {
	stmt.QueryRow("a")
}
`),
    ).toEqual([]);
  });
});

describe("the store the project sets", () => {
  const BACKTICKS = `package store

import "database/sql"

func run(db *sql.DB) {
	db.Query("SELECT id FROM \`orders\` WHERE id = ?", 1)
}
`;

  it("puts the store on every access and parses the statement in its dialect", async () => {
    expect(await accessesIn(BACKTICKS, "mysql")).toEqual([
      {
        kind: "read",
        container: "orders",
        fields: ["id"],
        selector: ["id"],
        operation: "Query",
        storageSystem: "mysql",
      },
    ]);
  });

  it("has to be one the pack knows", () => {
    expect(optionsSchema.safeParse({ storageSystem: "sqlite" }).success).toBe(
      true,
    );
    expect(optionsSchema.safeParse({ storageSystem: "oracle" }).success).toBe(
      false,
    );
    expect(optionsSchema.safeParse({}).success).toBe(false);
  });
});

describe("the declaration", () => {
  it("runs its own examples", async () => {
    const options = { storageSystem: "postgresql" } as const;
    const statement = String(statementCalls(options).declared.example);
    const prepared = String(preparedCalls(options).declared.example);

    expect(await linesOf("id := 1", statement)).toEqual([
      "read users [id,email] by [id] QueryRow",
    ]);
    expect(
      await linesOf(
        "id := 1",
        'stmt, _ := db.Prepare("SELECT email FROM users WHERE id = $1")',
        prepared,
      ),
    ).toEqual([
      "read users [email] by [id] Prepare",
      "read users [email] by [id] QueryRow",
    ]);
  });

  it("looks for the import a file reads the database through", () => {
    expect(declares.sourcePattern?.test('import "database/sql"')).toBe(true);
    expect(
      declares.sourcePattern?.test('import "github.com/example/sql"'),
    ).toBe(false);
  });
});
