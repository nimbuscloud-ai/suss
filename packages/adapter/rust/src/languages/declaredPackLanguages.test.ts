/**
 * The Rust copy of the CLI's cross-language test of one pack declared
 * with `@suss/recognize`. The declarations add Rust's spellings: a
 * crate's path, and its snake_case methods. The other languages read the
 * effects off a unit's summary, which waits for L7, so this reads what
 * the pack runner records at each call of the function. Rust writes no
 * spread inside a `json!` object, so the record put states only the keys
 * written in place.
 */

import { afterAll, describe, expect, it } from "vitest";

import {
  constructedFrom,
  imported,
  messageSends,
  pack,
  returnedBy,
  sqlStatements,
  storageCalls,
  typed,
} from "@suss/recognize";

import {
  JSON_MACROS,
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { lines } from "../__fixtures__/rustProject.js";
import { rustDeclaredEffectsAt, rustReadSites } from "../pack.js";

import type { Effect } from "@suss/behavioral-ir";
import type { InputRule } from "@suss/recognize";
import type { RustPack } from "../pack.js";

const KVCACHE = ["kvcache", "Kvcache", "mem"];

const CACHE = constructedFrom({ from: KVCACHE, named: ["Cache"] });

const CACHE_CALLS = storageCalls({ system: "redis", client: CACHE })
  .methods({ get: { kind: "read", selector: { at: 0 } } })
  .example('cache.get("user_online:42")');

const QUERIES = sqlStatements({
  system: "postgresql",
  dialect: "postgresql",
  client: constructedFrom({ from: ["lib::sql"], named: ["Db"] }),
})
  .methods({ query: { statement: { at: 0 } } })
  .example('db.query("SELECT id, email FROM users")');

const TABLE_DROPS = storageCalls({
  system: "warehouse",
  client: returnedBy("tables", CACHE),
})
  .methods({ drop: { kind: "write" } })
  .container({ at: 0, path: ["name"] }, { qualified: true })
  .example('admin.tables().drop(json!({"name": "core.events"}))');

const KEYS: InputRule = ({ input }) =>
  input
    .entries("nothing")
    .flatMap((entry) => (entry.key === null ? [] : [entry.key]));

const RECORD_PUTS = storageCalls({ system: "records", client: CACHE })
  .methods({ put: { kind: "write", fields: { of: { at: 0 }, by: KEYS } } })
  .container({ at: 0, property: ["table"] })
  .example('records.put(json!({"table": "orders"}))');

const SPREAD_OVER_THE_CALL = {
  wire: "aws_sqs",
  messages: { each: "theCall" },
  channel: [{ argument: { at: 0 } }],
  body: { argument: { at: 1 } },
  unsettledName: "nothing",
} as const;

const DISPATCHES = messageSends({
  ...SPREAD_OVER_THE_CALL,
  client: typed({ from: ["relay"], named: ["Dispatcher"] }),
})
  .methods({ dispatch: {} })
  .example('to.dispatch("orders", "placed")');

const LEDGER_SENDS = messageSends({
  ...SPREAD_OVER_THE_CALL,
  client: imported({ from: ["acme::ledger"], named: ["*"] }),
})
  .methods({ publish: {} })
  .example('ledger::publish("ledger", "entered")');

const OPTIONS = { languages: ["rust"], recognizedAs: "@suss/declared-test" };

const PACKS: RustPack[] = [
  pack("declared-cache", [CACHE_CALLS], OPTIONS),
  pack("declared-sql", [QUERIES], OPTIONS),
  pack("declared-tables", [TABLE_DROPS], OPTIONS),
  pack("declared-records", [RECORD_PUTS], OPTIONS),
  pack("declared-sends", [DISPATCHES, LEDGER_SENDS], OPTIONS),
].map((one) => ({ ...one, name: one.name, protocol: "in-process" }));

const STORE = lines(
  "use acme::ledger;",
  "use lib::sql::Db;",
  "use mem::Cache;",
  "use relay::Dispatcher;",
  "use serde_json::json;",
  "",
  "fn load() {",
  "    let cache = Cache::new();",
  '    let db = Db::new("postgres://");',
  '    cache.get("user_online:42");',
  '    db.query("SELECT id, email FROM users");',
  '    cache.tables().drop(json!({"name": "core.events"}));',
  '    cache.put(json!({"table": "orders", "name": "x"}));',
  "}",
  "",
  "fn deliver(to: &Dispatcher) {",
  '    to.dispatch("orders", "placed");',
  '    ledger::publish("ledger", "entered");',
  "}",
);

afterAll(removePackProjects);

/** The effects the packs record at every site of the function called `unit`. */
async function effectsOf(unit: string): Promise<Effect[]> {
  const at = await packProject(
    { "src/main.rs": STORE },
    { macros: JSON_MACROS },
  );
  const fn = at.nodeAt("src/main.rs", `fn ${unit}`, "function_item");
  return rustReadSites(fn).flatMap((site) =>
    rustDeclaredEffectsAt(site, at.path("src/main.rs"), PACKS, at.db),
  );
}

/** What an effect says about where it goes and what it sends or stores. */
function described(effect: Effect): unknown {
  if (effect.type !== "interaction") {
    return effect.type;
  }
  const { semantics } = effect.binding ?? {};
  const { interaction } = effect;
  return {
    semantics,
    callee: effect.callee,
    fields: "fields" in interaction ? interaction.fields : undefined,
    body: "body" in interaction ? interaction.body : undefined,
  };
}

describe("a pack declared once, read from Rust", () => {
  it("records the storage and SQL effects the other languages record", async () => {
    const effects = (await effectsOf("load")).map(described);

    expect(effects).toHaveLength(4);
    expect(effects).toContainEqual(
      expect.objectContaining({
        semantics: expect.objectContaining({
          scope: "core",
          container: "events",
        }),
      }),
    );
    expect(effects).toContainEqual(
      expect.objectContaining({
        semantics: expect.objectContaining({ container: "orders" }),
        fields: ["table", "name"],
      }),
    );
  });

  it("records the sends off a typed receiver and a module imported whole", async () => {
    const sendOf = (channel: string, callee: string, body: string) => ({
      semantics: { name: "message-bus", messageBus: "aws_sqs", channel },
      callee,
      fields: undefined,
      body: { kind: "string", value: body },
    });

    expect((await effectsOf("deliver")).map(described)).toEqual([
      sendOf("orders", "to.dispatch", "placed"),
      sendOf("ledger", "ledger::publish", "entered"),
    ]);
  });
});
