/**
 * Records which tables a Go function reads and writes through the
 * standard library's [database/sql](https://pkg.go.dev/database/sql).
 *
 * A call counts when it is made on a database, a transaction or a
 * connection, or on a statement one of them prepared. The statement is
 * parsed for the tables it touches. The README lists the calls and
 * where the pack stops.
 */

import { z } from "zod";

import { storageSystemOption } from "@suss/extractor";
import {
  anyOf,
  constructedFrom,
  pack,
  returnedBy,
  sqlStatements,
  typed,
} from "@suss/recognize";

import type { GoPack } from "@suss/adapter-go";
import type { PackDeclaration } from "@suss/ir-core";
import type { OneArgument, SqlMethod } from "@suss/recognize";

/** The build of this pack, which the extraction cache keys on. */
const PACK_VERSION = "1";

/**
 * The CLI checks a `-f database-sql=config.json` file against this
 * schema before it calls the factory.
 */
export const optionsSchema = z
  .object({
    /**
     * Which database the project's driver connects to. database/sql talks
     * to several, and the driver picks one, so the project has to set this.
     */
    storageSystem: storageSystemOption,
  })
  .strict();

export type DatabaseSqlOptions = z.infer<typeof optionsSchema>;

const DATABASE_SQL = "database/sql";

/** Where a call passes its statement, and the same call with a context in front. */
const STATEMENT_FIRST: SqlMethod = { statement: { at: 0 } };
const CONTEXT_THEN_STATEMENT: SqlMethod = { statement: { at: 1 } };

const DATABASE = anyOf(
  constructedFrom({ from: [DATABASE_SQL], named: ["Open", "OpenDB"] }),
  typed({ from: [DATABASE_SQL], named: ["DB"] }),
);

const CONNECTION = anyOf(
  typed({ from: [DATABASE_SQL], named: ["Conn"] }),
  returnedBy("Conn", DATABASE),
);

const TRANSACTION = anyOf(
  typed({ from: [DATABASE_SQL], named: ["Tx"] }),
  returnedBy("Begin", DATABASE),
  returnedBy("BeginTx", anyOf(DATABASE, CONNECTION)),
);

const TAKES_A_STATEMENT = anyOf(DATABASE, CONNECTION, TRANSACTION);

const PREPARED = anyOf(
  typed({ from: [DATABASE_SQL], named: ["Stmt"] }),
  returnedBy("Prepare", TAKES_A_STATEMENT),
  returnedBy("PrepareContext", TAKES_A_STATEMENT),
);

/** The statement a `*sql.Stmt` runs, which the call that prepared it was passed. */
const WHERE_PREPARED: readonly OneArgument[] = [
  { of: [{ to: "receiver", method: "Prepare" }], at: 0 },
  { of: [{ to: "receiver", method: "PrepareContext" }], at: 1 },
];
const RUNS_PREPARED: SqlMethod = { statement: WHERE_PREPARED };

/** The calls that are passed a statement. */
export function statementCalls({ storageSystem }: DatabaseSqlOptions) {
  return sqlStatements({
    system: storageSystem,
    dialect: storageSystem,
    client: TAKES_A_STATEMENT,
  })
    .methods({
      Query: STATEMENT_FIRST,
      QueryRow: STATEMENT_FIRST,
      Exec: STATEMENT_FIRST,
      Prepare: STATEMENT_FIRST,
      QueryContext: CONTEXT_THEN_STATEMENT,
      QueryRowContext: CONTEXT_THEN_STATEMENT,
      ExecContext: CONTEXT_THEN_STATEMENT,
      PrepareContext: CONTEXT_THEN_STATEMENT,
    })
    .example('db.QueryRow("SELECT id, email FROM users WHERE id = $1", id)');
}

/** The calls that run a statement prepared before them. */
export function preparedCalls({ storageSystem }: DatabaseSqlOptions) {
  return sqlStatements({
    system: storageSystem,
    dialect: storageSystem,
    client: PREPARED,
  })
    .methods({
      Query: RUNS_PREPARED,
      QueryRow: RUNS_PREPARED,
      Exec: RUNS_PREPARED,
      QueryContext: RUNS_PREPARED,
      QueryRowContext: RUNS_PREPARED,
      ExecContext: RUNS_PREPARED,
    })
    .example("stmt.QueryRow(id)");
}

export function databaseSqlFramework(options: DatabaseSqlOptions): GoPack {
  return pack(
    "database-sql",
    [statementCalls(options), preparedCalls(options)],
    {
      languages: ["go"],
      recognizedAs: "@suss/framework-database-sql",
      version: PACK_VERSION,
    },
  );
}

/** What this pack reads, and what a project has to be using for it to. */
export const declares: PackDeclaration = {
  kind: "effects",
  package: "@suss/framework-database-sql",
  sides: [{ semantics: "storage", role: "consumer" }],
  dependencies: [],
  shippedWith: "go",
  sourcePattern: /"database\/sql"/,
  reads:
    "database/sql calls (Go): `Query`, `QueryRow`, `Exec` and `Prepare`, with or without a context, on a database, a transaction, a connection or a prepared statement. The statement is parsed for the tables it touches.",
  configuration: {
    file: "suss.database-sql.json",
    example: { storageSystem: "postgresql" },
    required: true,
    why: "which database is behind the connection: postgresql, mysql, or sqlite. database/sql talks to all of them through a driver, so the pack cannot tell.",
    databaseOption: "storageSystem",
  },
};

export default databaseSqlFramework;
