/**
 * The Go copy of the CLI's cross-language test of one pack declared with
 * `@suss/recognize`. The declarations add Go's spellings: a library's
 * import path, its exported methods, and the `New` function that builds
 * a client. The other languages read the effects off a unit's summary,
 * which waits for L7, so this reads what the pack runner records at each
 * call of the function. Go writes no spread inside a map literal, so the
 * record put states only the keys written in place.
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
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { goDeclaredEffectsAt, goReadSites } from "../pack.js";

import type { Effect } from "@suss/behavioral-ir";
import type { InputRule } from "@suss/recognize";
import type { GoPack } from "../pack.js";
import type { GoNode } from "../parser.js";

const KVCACHE = ["kvcache", "Kvcache", "example.com/kvcache"];

const CACHE_CALLS = storageCalls({
  system: "redis",
  client: constructedFrom({ from: KVCACHE, named: ["New"] }),
})
  .methods({ Get: { kind: "read", selector: { at: 0 } } })
  .example('cache.Get("user_online:42")');

const QUERIES = sqlStatements({
  system: "postgresql",
  dialect: "postgresql",
  client: constructedFrom({ from: ["example.com/sqldb"], named: ["Open"] }),
})
  .methods({ Query: { statement: { at: 0 } } })
  .example('db.Query("SELECT id, email FROM users")');

const TABLE_DROPS = storageCalls({
  system: "warehouse",
  client: returnedBy(
    "Tables",
    constructedFrom({ from: KVCACHE, named: ["New"] }),
  ),
})
  .methods({ Drop: { kind: "write" } })
  .container({ at: 0, path: ["name"] }, { qualified: true })
  .example('admin.Tables().Drop(map[string]any{"name": "core.events"})');

const KEYS: InputRule = ({ input }) =>
  input
    .entries("nothing")
    .flatMap((entry) => (entry.key === null ? [] : [entry.key]));

const RECORD_PUTS = storageCalls({
  system: "records",
  client: constructedFrom({ from: KVCACHE, named: ["New"] }),
})
  .methods({ Put: { kind: "write", fields: { of: { at: 0 }, by: KEYS } } })
  .container({ at: 0, property: ["table"] })
  .example('records.Put(map[string]any{"table": "orders"})');

const SPREAD_OVER_THE_CALL = {
  wire: "aws_sqs",
  messages: { each: "theCall" },
  channel: [{ argument: { at: 0 } }],
  body: { argument: { at: 1 } },
  unsettledName: "nothing",
} as const;

const DISPATCHES = messageSends({
  ...SPREAD_OVER_THE_CALL,
  client: typed({ from: ["example.com/relay"], named: ["Dispatcher"] }),
})
  .methods({ Dispatch: {} })
  .example('to.Dispatch("orders", "placed")');

const LEDGER_SENDS = messageSends({
  ...SPREAD_OVER_THE_CALL,
  client: imported({ from: ["example.com/ledger"], named: ["*"] }),
})
  .methods({ Publish: {} })
  .example('ledger.Publish("ledger", "entered")');

const OPTIONS = { languages: ["go"], recognizedAs: "@suss/declared-test" };

const PACKS: GoPack[] = [
  pack("declared-cache", [CACHE_CALLS], OPTIONS),
  pack("declared-sql", [QUERIES], OPTIONS),
  pack("declared-tables", [TABLE_DROPS], OPTIONS),
  pack("declared-records", [RECORD_PUTS], OPTIONS),
  pack("declared-sends", [DISPATCHES, LEDGER_SENDS], OPTIONS),
].map((one) => ({ ...one, name: one.name, protocol: "in-process" }));

const STORE = `package store

import (
	"example.com/kvcache"
	"example.com/ledger"
	"example.com/relay"
	"example.com/sqldb"
)

var cache = kvcache.New()

var db = sqldb.Open("postgres://")

var admin = kvcache.New()

var records = kvcache.New()

func Load() {
	cache.Get("user_online:42")
	db.Query("SELECT id, email FROM users")
	admin.Tables().Drop(map[string]any{"name": "core.events"})
	records.Put(map[string]any{"table": "orders", "name": "x"})
}

func Deliver(to *relay.Dispatcher) {
	to.Dispatch("orders", "placed")
	ledger.Publish("ledger", "entered")
}
`;

afterAll(removePackProjects);

/** The effects the packs record at every site of the function called `unit`. */
async function effectsOf(unit: string): Promise<Effect[]> {
  const at = await packProject({ "store/store.go": STORE });
  const file = at.path("store/store.go");
  const fn = at.node(
    "store/store.go",
    `func ${unit}`,
    "function_declaration",
  ) as GoNode;
  return goReadSites(fn).flatMap((site) =>
    goDeclaredEffectsAt(site, file, PACKS, at.db),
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

describe("a pack declared once, read from Go", () => {
  it("records the storage and SQL effects the other languages record", async () => {
    const effects = (await effectsOf("Load")).map(described);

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

  it("records the sends off a typed receiver and a package imported whole", async () => {
    const sendOf = (channel: string, callee: string, body: string) => ({
      semantics: { name: "message-bus", messageBus: "aws_sqs", channel },
      callee,
      fields: undefined,
      body: { kind: "string", value: body },
    });

    expect((await effectsOf("Deliver")).map(described)).toEqual([
      sendOf("orders", "to.Dispatch", "placed"),
      sendOf("ledger", "ledger.Publish", "entered"),
    ]);
  });
});
