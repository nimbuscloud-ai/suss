import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import {
  collectFileConstants,
  emitConstantBindings,
} from "./facts/constants.js";
import { emitValueFacts } from "./facts/values.js";
import { parseRuby } from "./parser.js";
import { methodStorage, storageClaims, storageEffects } from "./storage.js";
import {
  bindEvaluator,
  forgetEvaluations,
  methodDefinitionsIn,
} from "./values/evaluator.js";

import type { Effect } from "@suss/behavioral-ir";
import type { RbRawSqlPattern } from "./pack.js";
import type { RbNode } from "./parser.js";

/**
 * A store library written the way a pack writes one: a connect call on
 * its own constant, calls that take a statement in three places, and
 * calls that reach rows with no statement. None of these strings appear
 * in the adapter's own source.
 */
const STORE: RbRawSqlPattern = {
  constantName: "Warehouse::Client",
  clientBuilders: ["connect"],
  addressing: {
    area: { says: "scope", at: 0 },
    table: { says: "container", at: 0 },
  },
  statements: {
    run: { at: 0 },
    run_named: { at: 1 },
    ask: { at: 0, keyword: "statement" },
  },
  rowCalls: {
    append: { kind: "write" },
    rows: { kind: "read" },
    put: { kind: "write", container: { at: 0 } },
  },
  storageSystem: "postgresql",
  dialect: "postgresql",
};

/** The same library over a store that writes namespaces in front of a table. */
const QUALIFIED: RbRawSqlPattern = {
  ...STORE,
  storageSystem: "warehouse.cloud",
  dialect: "bigquery",
};

function callsIn(node: RbNode, found: RbNode[] = []): RbNode[] {
  for (const child of node.namedChildren) {
    if (child === null) {
      continue;
    }

    if (child.type === "call") {
      found.push(child);
    }
    callsIn(child, found);
  }
  return found;
}

const FILE = "app/jobs/rollup_job.rb";

/** The facts a run over these files would have, and the parsed body of the last one. */
async function factsFor(files: Record<string, string>) {
  const db = new Database();
  const parsed: Array<{ file: string; root: RbNode }> = [];
  const constants = [];
  for (const [file, source] of Object.entries(files)) {
    const tree = await parseRuby(source);
    emitValueFacts(db, file, tree.rootNode);
    constants.push(collectFileConstants(file, tree.rootNode));
    parsed.push({ file, root: tree.rootNode });
  }
  emitConstantBindings(db, constants);
  const definitions = new Map(
    parsed.flatMap(({ file, root }) => [...methodDefinitionsIn(file, root)]),
  );
  bindEvaluator(db, { files: parsed, definitions });
  return { db, root: parsed[parsed.length - 1]?.root as RbNode };
}

async function effectsFor(
  source: string,
  pattern: RbRawSqlPattern = STORE,
  other: Record<string, string> = {},
): Promise<Effect[]> {
  const { db, root } = await factsFor({ ...other, [FILE]: source });
  return storageEffects(callsIn(root), FILE, {
    facts: db,
    patterns: [],
    rawSql: [pattern],
  }).map((one) => one.effect);
}

/** The storage access an effect is, or a throw saying what it was instead. */
function storageIn(effect: Effect | undefined) {
  if (effect === undefined || effect.type !== "interaction") {
    throw new Error(`expected an interaction, got ${effect?.type}`);
  }

  const semantics = effect.binding.semantics;
  if (semantics.name !== "storage") {
    throw new Error(`expected a storage boundary, got ${semantics.name}`);
  }

  const interaction = effect.interaction;
  if (interaction.class !== "storage-access") {
    throw new Error(`expected storage access, got ${interaction.class}`);
  }
  return { semantics, interaction };
}

/** The store, the namespace and the container one effect reached. */
function reached(effect: Effect | undefined) {
  const { semantics } = storageIn(effect);
  return {
    storageSystem: semantics.storageSystem,
    scope: semantics.scope,
    container: semantics.container,
  };
}

/** What one effect says was done to the rows. */
function access(effect: Effect | undefined) {
  const { interaction } = storageIn(effect);
  return {
    kind: interaction.kind,
    fields: interaction.fields,
    selector: interaction.selector ?? [],
  };
}

/** A body that connects and then runs one statement. */
function connected(...statements: string[]): string {
  return [
    "class RollupJob",
    "  def run",
    '    conn = Warehouse::Client.connect(url: ENV["WAREHOUSE_URL"])',
    ...statements.map((line) => `    ${line}`),
    "  end",
    "end",
    "",
  ].join("\n");
}

describe("a call that takes a statement", () => {
  it("reads the tables the statement touches", async () => {
    const effects = await effectsFor(
      connected('conn.run("SELECT id, name FROM accounts WHERE tier = $1")'),
    );

    expect(effects).toHaveLength(1);
    expect(reached(effects[0])).toEqual({
      storageSystem: "postgresql",
      scope: "default",
      container: "accounts",
    });
    expect(access(effects[0])).toEqual({
      kind: "read",
      fields: ["id", "name"],
      selector: ["tier"],
    });
  });

  it("spells the call the way the other languages do, without the statement it was given", async () => {
    const [effect] = await effectsFor(
      connected('conn.run("SELECT id FROM accounts")'),
    );

    expect(effect?.type === "interaction" && effect.callee).toBe("conn.run");
    expect(storageIn(effect).interaction.operation).toBe("run");
  });

  it("reads a write as a write, with the columns it sets", async () => {
    const effects = await effectsFor(
      connected('conn.run("UPDATE accounts SET tier = $2 WHERE id = $1")'),
    );

    expect(access(effects[0])).toEqual({
      kind: "write",
      fields: ["tier"],
      selector: ["id"],
    });
  });

  it("reads the statement from the position the pack stated", async () => {
    const effects = await effectsFor(
      connected('conn.run_named("recent", "SELECT id FROM accounts")'),
    );

    expect(reached(effects[0]).container).toBe("accounts");
  });

  it("reads the statement from the keyword the pack stated", async () => {
    const effects = await effectsFor(
      connected('conn.ask(statement: "SELECT id FROM accounts")'),
    );

    expect(reached(effects[0]).container).toBe("accounts");
  });

  it("reports every table a join reads", async () => {
    const effects = await effectsFor(
      connected(
        'conn.run("SELECT a.id FROM accounts a JOIN plans p ON p.id = a.plan_id")',
      ),
    );

    expect(effects.map((effect) => reached(effect).container)).toEqual([
      "accounts",
      "plans",
    ]);
  });

  it("says nothing about a statement that touches no table", async () => {
    expect(await effectsFor(connected('conn.run("BEGIN")'))).toEqual([]);
  });

  it("says nothing about a call on a receiver the library never gave out", async () => {
    const source = [
      "class RollupJob",
      "  def run",
      "    other = SomethingElse.new",
      '    other.run("SELECT id FROM accounts")',
      "  end",
      "end",
      "",
    ].join("\n");

    expect(await effectsFor(source)).toEqual([]);
  });

  it("says nothing about a method the library does not define", async () => {
    expect(
      await effectsFor(connected('conn.explain("SELECT id FROM accounts")')),
    ).toEqual([]);
  });

  it("says nothing about a call with no receiver at all", async () => {
    expect(
      await effectsFor(connected('run("SELECT id FROM accounts")')),
    ).toEqual([]);
  });

  it("says nothing about a call given no statement", async () => {
    expect(await effectsFor(connected("conn.run"))).toEqual([]);
  });

  it("says nothing about an addressing call on a receiver the library never gave out", async () => {
    const source = [
      "class RollupJob",
      "  def run",
      '    Elsewhere.table("accounts").append(rows)',
      "  end",
      "end",
      "",
    ].join("\n");

    expect(await effectsFor(source, QUALIFIED)).toEqual([]);
  });

  it("says nothing about a row call given no table where the chain said none", async () => {
    expect(await effectsFor(connected("conn.put"), QUALIFIED)).toEqual([]);
  });
});

describe("a statement the code builds", () => {
  it("keeps an interpolated value as a parameter", async () => {
    const effects = await effectsFor(
      connected(
        "id = params[:id]",
        'conn.run("SELECT name FROM accounts WHERE id = #{id}")',
      ),
    );

    expect(reached(effects[0]).container).toBe("accounts");
    expect(access(effects[0]).selector).toEqual(["id"]);
  });

  it("keeps the part it read of a table's name, and what the statement does there", async () => {
    const effects = await effectsFor(
      connected(
        "table = params[:table]",
        'conn.run("SELECT id FROM archive_#{table} WHERE id = $1")',
      ),
    );

    expect(effects).toHaveLength(1);
    expect(reached(effects[0]).container).toBe("archive_{}");
    expect(access(effects[0])).toMatchObject({
      kind: "read",
      fields: ["id"],
      selector: ["id"],
    });
  });

  it("keeps a dollar sign the source writes in a table's name", async () => {
    const effects = await effectsFor(
      connected(`conn.run('SELECT id FROM "pg$stats"')`),
    );

    expect(reached(effects[0]).container).toBe("pg$stats");
  });

  it("gives an interpolated parameter's name, so its callers can say which table it is", async () => {
    const source = [
      "class RollupJob",
      "  def run(table)",
      "    conn = Warehouse::Client.connect(ENV['URL'])",
      '    conn.run("SELECT id FROM #{table}")',
      '    conn.run("SELECT id FROM archive_#{table}")',
      "  end",
      "end",
      "",
    ].join("\n");

    expect(
      (await effectsFor(source)).map((effect) => reached(effect).container),
    ).toEqual(["{table}", "archive_{table}"]);
  });

  it("keeps an interpolated name apart from the library's own bind values", async () => {
    const source = [
      "class RollupJob",
      "  def run(id, table)",
      "    conn = Warehouse::Client.connect(ENV['URL'])",
      '    conn.run("SELECT id FROM accounts a JOIN #{table} t ON t.key = ? WHERE a.id = ?", 1, id)',
      "  end",
      "end",
      "",
    ].join("\n");
    const effects = await effectsFor(source, {
      ...STORE,
      bindPlaceholder: "?",
    });

    expect(effects.map((effect) => reached(effect).container)).toEqual([
      "accounts",
      "{table}",
    ]);
  });

  it("reads a table a constant in another file settles", async () => {
    const effects = await effectsFor(
      connected('conn.run("SELECT id FROM #{Tables::ACCOUNTS}")'),
      STORE,
      {
        "app/models/tables.rb": [
          "module Tables",
          '  ACCOUNTS = "accounts"',
          "end",
          "",
        ].join("\n"),
      },
    );

    expect(reached(effects[0]).container).toBe("accounts");
  });

  it("reads a table a constant reached through another module settles", async () => {
    const effects = await effectsFor(
      connected('conn.run("SELECT id FROM #{ACCOUNTS_TABLE}")'),
      STORE,
      {
        "app/models/tables.rb": [
          "module Tables",
          '  ACCOUNTS = "accounts"',
          "end",
          "",
          "ACCOUNTS_TABLE = Tables::ACCOUNTS",
          "",
        ].join("\n"),
      },
    );

    expect(reached(effects[0]).container).toBe("accounts");
  });

  it("keeps a read of a table a call returns, with no name for the table", async () => {
    for (const table of ["params[:table]", "pick_table", "Tables.pick(1)"]) {
      const effects = await effectsFor(
        connected(`table = ${table}`, 'conn.run("SELECT id FROM #{table}")'),
      );

      expect(effects).toHaveLength(1);
      expect(reached(effects[0]).container).toBeNull();
      expect(access(effects[0])).toMatchObject({
        kind: "read",
        fields: ["id"],
      });
    }
  });

  it("says nothing when the whole statement is a value nobody settled", async () => {
    expect(await effectsFor(connected("conn.run(params[:sql])"))).toEqual([]);
  });
});

describe("a store whose table names carry their namespace", () => {
  it("reports the last part as the container and the one before it as the scope", async () => {
    const effects = await effectsFor(
      connected('conn.run("SELECT id FROM `warehouse-prod.core.accounts`")'),
      QUALIFIED,
    );

    expect(reached(effects[0])).toEqual({
      storageSystem: "warehouse.cloud",
      scope: "core",
      container: "accounts",
    });
  });

  it("takes the scope from the chain when the statement writes a bare table", async () => {
    const effects = await effectsFor(
      connected('conn.area("core").run("SELECT id FROM accounts")'),
      QUALIFIED,
    );

    expect(reached(effects[0])).toEqual({
      storageSystem: "warehouse.cloud",
      scope: "core",
      container: "accounts",
    });
  });
});

describe("a call that reaches rows with no statement", () => {
  it("reports the container the chain addressed", async () => {
    const effects = await effectsFor(
      connected('conn.area("core").table("accounts").append(rows)'),
      QUALIFIED,
    );

    expect(reached(effects[0])).toEqual({
      storageSystem: "warehouse.cloud",
      scope: "core",
      container: "accounts",
    });
    expect(access(effects[0]).kind).toBe("write");
  });

  it("reads the container off a call given it rather than made on it", async () => {
    const effects = await effectsFor(
      connected('conn.area("core").put("accounts", rows)'),
      QUALIFIED,
    );

    expect(reached(effects[0]).container).toBe("accounts");
  });

  it("takes the chain's container when that argument is not a table", async () => {
    const effects = await effectsFor(
      connected('conn.area("core").table("accounts").put(rows)'),
      QUALIFIED,
    );

    expect(reached(effects[0]).container).toBe("accounts");
  });

  it("takes the chain's container over a string the call is passed in that place", async () => {
    const effects = await effectsFor(
      connected(
        'conn.area("core").table("accounts").put("gs://exports/accounts.json")',
      ),
      QUALIFIED,
    );

    expect(reached(effects[0])).toEqual({
      storageSystem: "warehouse.cloud",
      scope: "core",
      container: "accounts",
    });
  });

  it("follows a client kept in an instance variable", async () => {
    const source = [
      "class RollupJob",
      "  def initialize",
      "    @conn = Warehouse::Client.connect",
      "  end",
      "",
      "  def run",
      '    @conn.table("accounts").rows',
      "  end",
      "end",
      "",
    ].join("\n");
    const effects = await effectsFor(source);

    expect(reached(effects[0]).container).toBe("accounts");
    expect(access(effects[0]).kind).toBe("read");
  });

  it("says nothing when nothing settled which container it reached", async () => {
    const effects = await effectsFor(
      connected("name = params[:table]", "conn.table(name).append(rows)"),
    );

    expect(effects).toEqual([]);
  });
});

/** A store library that hands a client out from every subclass of its own base, the way a Rails model does. */
const INHERITED: RbRawSqlPattern = {
  constantName: "Warehouse::Record",
  baseClasses: ["Warehouse::Record"],
  clientBuilders: ["session"],
  statements: { run: { at: 0 } },
  storageSystem: "postgresql",
  dialect: "postgresql",
};

/** The project's own class between the library's base and every record. */
const RECORDS = [
  "class BaseRecord < Warehouse::Record",
  "end",
  "",
  "class AccountRecord < BaseRecord",
  "end",
  "",
].join("\n");

describe("a client the library hands out from a subclass of its base", () => {
  it("reads a statement run from the library's own constant", async () => {
    const effects = await effectsFor(
      'Warehouse::Record.session.run("SELECT id FROM dim_account")',
      INHERITED,
      { "app/models/records.rb": RECORDS },
    );

    expect(effects).toHaveLength(1);
    expect(reached(effects[0]).container).toBe("dim_account");
  });

  it("reads a statement run from a class two below that base", async () => {
    const effects = await effectsFor(
      'AccountRecord.session.run("SELECT id FROM dim_account")',
      INHERITED,
      { "app/models/records.rb": RECORDS },
    );

    expect(effects).toHaveLength(1);
    expect(reached(effects[0]).container).toBe("dim_account");
  });

  it("reads a statement run on the bare client of the class it is written in", async () => {
    const source = [
      "class AccountRecord < BaseRecord",
      "  def self.stale_ids",
      '    session.run("SELECT id FROM dim_account")',
      "  end",
      "end",
      "",
    ].join("\n");
    const effects = await effectsFor(source, INHERITED, {
      "app/models/base_record.rb":
        "class BaseRecord < Warehouse::Record\nend\n",
    });

    expect(effects).toHaveLength(1);
    expect(reached(effects[0]).container).toBe("dim_account");
  });

  it("says nothing for a class whose ancestry reaches no base the pack listed", async () => {
    const effects = await effectsFor(
      'ReportJob.session.run("SELECT id FROM dim_account")',
      INHERITED,
      { "app/jobs/report_job.rb": "class ReportJob\nend\n" },
    );

    expect(effects).toEqual([]);
  });

  it("says nothing for a bare call in a class the pack never named a base for", async () => {
    const source = [
      "class ReportJob",
      "  def self.stale_ids",
      '    session.run("SELECT id FROM dim_account")',
      "  end",
      "end",
      "",
    ].join("\n");

    expect(await effectsFor(source, INHERITED)).toEqual([]);
  });

  it("says nothing about a bare call when the pack listed no base at all", async () => {
    const source = [
      "class AccountRecord < BaseRecord",
      "  def self.stale_ids",
      '    connect.run("SELECT id FROM dim_account")',
      "  end",
      "end",
      "",
    ].join("\n");
    const effects = await effectsFor(source, STORE, {
      "app/models/base_record.rb":
        "class BaseRecord < Warehouse::Client\nend\n",
    });

    expect(effects).toEqual([]);
  });
});

describe("a call the raw SQL reader records", () => {
  it("is claimed, so the reach walk does not report it as a gap", async () => {
    const { db, root } = await factsFor({
      [FILE]: connected('conn.run("SELECT id FROM accounts")'),
    });
    const claimed = callsIn(root).filter((call) =>
      storageClaims(call, FILE, { facts: db, patterns: [], rawSql: [STORE] }),
    );

    expect(claimed).toHaveLength(1);
  });
});

describe("one method's storage work", () => {
  it("is recognized once until evaluation starts over", async () => {
    const { db, root } = await factsFor({
      [FILE]: connected('conn.run("SELECT id FROM accounts")'),
    });
    const [method] = root.descendantsOfType("method");
    if (method === undefined || method === null) {
      throw new Error("no method in the source");
    }
    const options = { facts: db, patterns: [], rawSql: [STORE] };

    const first = methodStorage(method, FILE, options);
    expect(first.effects).toHaveLength(1);
    expect(methodStorage(method, FILE, { ...options })).toBe(first);

    forgetEvaluations(db);
    const again = methodStorage(method, FILE, options);
    expect(again).not.toBe(first);
    expect(again.effects).toEqual(first.effects);
  });

  it("is recognized again on every call when no project is bound", async () => {
    const tree = await parseRuby(
      connected('conn.run("SELECT id FROM accounts")'),
    );
    const db = new Database();
    emitValueFacts(db, FILE, tree.rootNode);
    const [method] = tree.rootNode.descendantsOfType("method");
    if (method === undefined || method === null) {
      throw new Error("no method in the source");
    }
    const options = { facts: db, patterns: [], rawSql: [STORE] };

    const first = methodStorage(method, FILE, options);
    const again = methodStorage(method, FILE, options);
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
  });
});
