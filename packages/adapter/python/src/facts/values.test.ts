import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import { BY_NAME_ONLY } from "@suss/values";

import { children, enclosingFunction } from "../ast.js";
import { parsePython } from "../parser.js";
import {
  callSplats,
  emitValueFacts,
  keepEveryName,
  parameterList,
  parameterShapes,
  readKey,
} from "./values.js";

import type { PyNode } from "../parser.js";

async function factsFor(source: string) {
  const tree = await parsePython(source);
  const db = new Database();
  emitValueFacts(db, "f.py", tree.rootNode);
  return db;
}

/** The first def in a tree, for a test that wants the node rather than the facts it emits. */
function findFunctionNode(node: PyNode): PyNode | null {
  if (node.type === "function_definition") {
    return node;
  }
  for (const child of children(node)) {
    const found = findFunctionNode(child);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/** The source a node key points at, once `rows` has dropped the file prefix. */
function textAt(source: string, key: string): string {
  const [start, end] = key.slice(1).split("-").map(Number);
  return source.slice(start, end);
}

/** The tuples of one relation, with the file prefix dropped so a test reads. */
function rows(db: Database, relation: string): string[][] {
  return db
    .facts(relation)
    .map((row) => row.map((value) => String(value).replace("f.py", "")));
}

/** The tuples of one relation about one key. */
function rowsOf(
  db: Database,
  relation: string,
  key: string | undefined,
): string[][] {
  return rows(db, relation).filter((row) => row[0] === key);
}

function returnedKeys(db: Database): (string | undefined)[] {
  return rows(db, "returnsValue").map((row) => row[1]);
}

/** The stores a rule puts on an object, leaving out the unplaced ones. */
function placedStores(db: Database): string[][] {
  return rows(db, "storesProperty").filter((row) => row[3] !== "unplaced");
}

describe("python value facts", () => {
  it("says a def is a function and binds its name to it", async () => {
    const db = await factsFor("def handler():\n    pass\n");
    expect(db.size("func")).toBe(1);
    expect(rows(db, "binds")[0]?.[0]).toBe("#handler");
  });

  it("gives each parameter its position, keyed under the function that declares it", async () => {
    const db = await factsFor("def handler(a, b, c):\n    pass\n");
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "paramOf").map((row) => [row[1], row[2]])).toEqual([
      ["0", `${funcKey}#a`],
      ["1", `${funcKey}#b`],
      ["2", `${funcKey}#c`],
    ]);
  });

  it("says which list and which dictionary a call unpacks, and gives no position after the list", async () => {
    const source = "send(first, *items, last, **options, **more)\n";
    const db = await factsFor(source);
    expect(rows(db, "callArg").map((row) => row.slice(1))).toEqual([
      ["0", "#first"],
    ]);
    expect(rows(db, "callSpreadAt").map((row) => row.slice(1))).toEqual([
      ["1", "#items"],
    ]);
    expect(rows(db, "callSpreadNamed").map((row) => row.slice(1))).toEqual([
      ["#options"],
      ["#more"],
    ]);
  });

  it("passes the entries of a dictionary written in the call as keywords, unless a key is computed", async () => {
    const written = await factsFor('send(**{"url": url, "verb": verb})\n');
    expect(rows(written, "callKeywordArg").map((row) => row.slice(1))).toEqual([
      ["url", "#url"],
      ["verb", "#verb"],
    ]);
    expect(written.size("callSpreadNamed")).toBe(0);

    const computed = await factsFor('send(**{"url": url, key: verb})\n');
    expect(computed.size("callKeywordArg")).toBe(0);
    expect(computed.size("callSpreadNamed")).toBe(1);
  });

  it("doesn't say a function has every other keyword once it takes one out", async () => {
    const db = await factsFor(
      'def pull(**options):\n    url = options.pop("url", "/")\n    send(url, **options)\n',
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "paramNamed")).toEqual([
      [funcKey, "url", `${funcKey}#options[url]`],
    ]);
    expect(rows(db, "paramDefault")[0]?.[0]).toBe(`${funcKey}#options[url]`);
    expect(db.size("paramRestNamed")).toBe(0);
  });

  it("records what a function returns", async () => {
    const db = await factsFor("def handler():\n    return other\n");
    expect(rows(db, "returnsValue")[0]?.[1]).toBe("#other");
  });

  it("records the class a return annotation names, and the name as written", async () => {
    const db = await factsFor("def current_user() -> User: ...\n");
    expect(rows(db, "returnsClass").map((row) => row[1])).toEqual(["#User"]);
    expect(rows(db, "returnsNamed").map((row) => row[1])).toEqual(["User"]);
  });

  it("reads Optional and Awaitable through to the class inside them", async () => {
    const optional = await factsFor("def find() -> Optional[User]: ...\n");
    expect(rows(optional, "returnsClass").map((row) => row[1])).toEqual([
      "#User",
    ]);
    const awaited = await factsFor(
      "async def load() -> Awaitable[User]: ...\n",
    );
    expect(rows(awaited, "returnsClass").map((row) => row[1])).toEqual([
      "#User",
    ]);
    const orNone = await factsFor("def find() -> User | None: ...\n");
    expect(rows(orNone, "returnsClass").map((row) => row[1])).toEqual([
      "#User",
    ]);
  });

  it("names no class for a generic that hands back a container, only the container", async () => {
    const db = await factsFor("def all_users() -> list[User]: ...\n");
    expect(db.size("returnsClass")).toBe(0);
    expect(rows(db, "returnsNamed").map((row) => row[1])).toEqual(["list"]);
  });

  it("keeps the annotated name but not the class when the body states what it returns", async () => {
    const db = await factsFor(
      "def current_user() -> User:\n    return cached\n",
    );
    expect(rows(db, "returnsValue").map((row) => row[1])).toEqual(["#cached"]);
    expect(db.size("returnsClass")).toBe(0);
    expect(rows(db, "returnsNamed").map((row) => row[1])).toEqual(["User"]);
  });

  it("reads a quoted return annotation by the name inside the quotes", async () => {
    const db = await factsFor(
      "def base_query(cls) -> 'Query':\n    return session()\n",
    );
    expect(rows(db, "returnsNamed").map((row) => row[1])).toEqual(["Query"]);
  });

  it("keeps a list's elements under their positions, the way an array does", async () => {
    const db = await factsFor("items = [first, second]\n");
    expect(db.size("objectValue")).toBe(1);
    expect(rows(db, "holdsProperty").map((row) => [row[1], row[2]])).toEqual([
      ["0", "#first"],
      ["1", "#second"],
    ]);
  });

  it("keeps a tuple's elements the same way", async () => {
    const db = await factsFor("pair = (first, second)\n");
    expect(rows(db, "holdsProperty").map((row) => row[1])).toEqual(["0", "1"]);
  });

  it("keeps a dictionary's values under their written keys", async () => {
    const db = await factsFor('config = {"host": host_name}\n');
    expect(rows(db, "holdsProperty").map((row) => [row[1], row[2]])).toEqual([
      ["host", "#host_name"],
    ]);
  });

  it("records a call, its callee and its arguments by position", async () => {
    const db = await factsFor("build(first, second)\n");
    expect(db.size("call")).toBe(1);
    expect(rows(db, "call")[0]?.[1]).toBe("#build");
    expect(rows(db, "callArg").map((row) => [row[1], row[2]])).toEqual([
      ["0", "#first"],
      ["1", "#second"],
    ]);
  });

  it("records a keyword argument under its name rather than a position", async () => {
    const db = await factsFor("build(prefix=value)\n");
    expect(db.size("callArg")).toBe(0);
    expect(rows(db, "callKeywordArg").map((row) => [row[1], row[2]])).toEqual([
      ["prefix", "#value"],
    ]);
  });

  it("reads an attribute as a property of its object", async () => {
    const db = await factsFor("value = config.host\n");
    expect(rows(db, "readsProperty")[0]?.slice(1)).toEqual(["#config", "host"]);
  });

  it("binds a name to what an assignment writes", async () => {
    const db = await factsFor("alias = original\n");
    expect(rows(db, "binds")).toEqual([["#alias", "#original"]]);
  });

  it("gives a nested def its own returns rather than the outer one's", async () => {
    const db = await factsFor(
      [
        "def outer():",
        "    def inner():",
        "        return deep",
        "    return shallow",
        "",
      ].join("\n"),
    );
    const returned = rows(db, "returnsValue").map((row) => row[1]);
    expect(returned).toContain("#deep");
    expect(returned).toContain("#shallow");
    expect(db.size("containsFn")).toBe(1);
  });

  it("says a lambda runs inline in the function around it, and a nested def does not", async () => {
    const source = [
      "def load():",
      "    def helper():",
      "        log()",
      "    jobs.later(lambda: notify())",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const inline = rows(db, "inlineFn").map((row) =>
      textAt(source, row[0] ?? ""),
    );
    expect(inline).toEqual(["lambda: notify()"]);
    expect(
      rows(db, "containsFn").map((row) => textAt(source, row[1] ?? "")),
    ).toEqual(["def helper():\n        log()", "lambda: notify()"]);
  });

  it("records the callee each call in a function's body names", async () => {
    const db = await factsFor("def handler():\n    log(event)\n");
    expect(rows(db, "bodyCalls").map((row) => row[1])).toEqual(["#log"]);
    expect(rows(db, "call").map((row) => row[1])).toEqual(["#log"]);
  });

  it("records the call a lambda's body is, keyed as the parameter it calls", async () => {
    const db = await factsFor(
      "def guard(fn):\n    return lambda *args: fn(*args)\n",
    );
    const [param] = rows(db, "paramOf").map((row) => row[2]);
    expect(rows(db, "bodyCalls").map((row) => row[1])).toEqual([param]);
    expect(rows(db, "makesCall")).toEqual([
      [rows(db, "func")[1]?.[0], rows(db, "call")[0]?.[0]],
    ]);
  });
  it("skips a dictionary key that is not written as a string", async () => {
    const db = await factsFor("table = {key_name: value}\n");
    expect(db.size("holdsProperty")).toBe(0);
    expect(db.size("objectValue")).toBe(1);
  });

  it("says a literal is written out in the source", async () => {
    const db = await factsFor('name = "orders"\n');
    expect(db.size("writtenValue")).toBe(1);
  });

  it("states both sides of `a or b` as the branches its value picks between", async () => {
    const source = "client = injected or make_client()\n";
    const db = await factsFor(source);
    const branches = rows(db, "fallbackBranch");
    expect(branches.map((row) => textAt(source, row[0] ?? ""))).toEqual([
      "injected or make_client()",
      "injected or make_client()",
    ]);
    expect(branches.map((row) => row[1])).toEqual([
      "#injected",
      rows(db, "call")[0]?.[0],
    ]);
    const written = rows(db, "writtenValue").map((row) =>
      textAt(source, row[0] ?? ""),
    );
    expect(written).not.toContain("injected or make_client()");
  });

  it("keeps `a and b` a written value, since it is no fallback", async () => {
    const source = "ready = loaded and checked\n";
    const db = await factsFor(source);
    expect(db.size("fallbackBranch")).toBe(0);
    expect(
      rows(db, "writtenValue").map((row) => textAt(source, row[0] ?? "")),
    ).toEqual(["loaded and checked"]);
  });

  it("binds nothing for an assignment whose left is not a plain name", async () => {
    const db = await factsFor("config[key] = value\n");
    expect(db.size("binds")).toBe(0);
  });

  it("states both sides of a conditional as its branches, and keeps it a written value", async () => {
    const source = "client = injected if ready else fallback\n";
    const db = await factsFor(source);
    expect(rows(db, "conditionalBranch").map((row) => row[1])).toEqual([
      "#injected",
      "#fallback",
    ]);
    expect(db.size("fallbackBranch")).toBe(0);
    expect(db.size("writtenValue")).toBe(1);
  });

  it("states what parentheses wrap as the one branch of their value", async () => {
    const source = "client = (injected)\n";
    const db = await factsFor(source);
    expect(
      rows(db, "fallbackBranch").map((row) => [
        textAt(source, row[0] ?? ""),
        row[1],
      ]),
    ).toEqual([["(injected)", "#injected"]]);
  });

  it("records a write to a parameter's property as unplaced", async () => {
    const db = await factsFor(
      "def keep(holder, value):\n    holder.item = value\n",
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "storesProperty")).toEqual([
      [`${funcKey}#holder`, "item", `${funcKey}#value`, "unplaced"],
    ]);
  });

  it("records the writes a settled store leaves out as unplaced", async () => {
    const db = await factsFor(
      [
        "def build(first, second):",
        "    job = Job()",
        "    job.item = first",
        "    job.item = second",
        "    return job",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    const [job] = rows(db, "call")[0] ?? [];
    expect(rows(db, "storesProperty")).toEqual([
      [job, "item", `${funcKey}#first`, "unplaced"],
      [job, "item", `${funcKey}#second`, "name"],
    ]);
  });

  it("records every write through a name as unplaced when the writes never settle", async () => {
    const db = await factsFor(
      [
        "def build(first, second, ready):",
        "    job = Job()",
        "    if ready:",
        "        job.item = first",
        "    else:",
        "        job.item = second",
        "    return job",
        "",
      ].join("\n"),
    );
    expect(rows(db, "storesProperty").map((row) => row[3])).toEqual([
      "unplaced",
      "unplaced",
    ]);
  });

  it("records a receiver's write that its settled store leaves out as unplaced", async () => {
    const db = await factsFor(
      [
        "class Job:",
        "    def setup(self, first, second):",
        "        self.item = first",
        "        self.item = second",
        "",
      ].join("\n"),
    );
    expect(
      rows(db, "storesProperty").map((row) => [row[2]?.split("#")[1], row[3]]),
    ).toEqual([
      ["second", "receiver"],
      ["first", "unplaced"],
    ]);
  });

  it("keeps the elements of a tuple written without parentheses", async () => {
    const db = await factsFor("def pair():\n    return first, second\n");
    expect(rows(db, "holdsProperty").map((row) => row[1])).toEqual(["0", "1"]);
  });

  it("records a comprehension's element and a computed key's value as held under a key", async () => {
    const source =
      "names = [first for _ in xs]\nby = {k: second for k in xs}\ntable = {key_name: third}\n";
    const db = await factsFor(source);
    expect(rows(db, "holdsUnderKey").map((row) => row[1])).toEqual([
      "#first",
      "#second",
      "#third",
    ]);
  });

  it("builds every element of a comprehension from its body, and of map from the function it calls", async () => {
    const source = [
      "names = [first for _ in xs]",
      "unique = {second for _ in xs}",
      "lazy = (third for _ in xs)",
      "by = {k: fourth for k in xs}",
      "rows = map(to_row, xs)",
      "alone = map(to_row)",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(
      rows(db, "eachElement").map(([built, from]) => [
        textAt(source, built ?? ""),
        from,
      ]),
    ).toEqual([
      ["[first for _ in xs]", "#first"],
      ["{second for _ in xs}", "#second"],
      ["(third for _ in xs)", "#third"],
      ["map(to_row, xs)", "#to_row"],
    ]);
  });

  it("states nothing a mapped element is built from where the file binds its own map", async () => {
    const db = await factsFor(
      "from rows import map\nbuilt = map(to_row, xs)\n",
    );
    expect(db.size("eachElement")).toBe(0);
  });

  it("puts a value under an f-string key as computed, rather than under the f-string's text", async () => {
    const db = await factsFor('row = {f"{key}_x": value, "plain": other}\n');
    expect(rows(db, "holdsProperty").map((row) => [row[1], row[2]])).toEqual([
      ["plain", "#other"],
    ]);
    expect(rows(db, "holdsUnderKey").map((row) => row[1])).toEqual(["#value"]);
  });

  it("puts a value under the value its key writes, whatever quotes and prefix the key has", async () => {
    const db = await factsFor(
      'row = {u"a": 1, """b""": 2, "c" "d": 3, "e\\n": 4, "it\'s": 5}\n',
    );
    expect(rows(db, "holdsProperty").map((row) => row[1])).toEqual([
      "a",
      "b",
      "cd",
      "e\n",
      "it's",
    ]);
    expect(db.size("holdsUnderKey")).toBe(0);
  });

  it("reads an entry at the value its key writes", async () => {
    const db = await factsFor(
      'a = headers[r"x"]\nb = headers["y" "z"]\nc = headers["""w"""]\n',
    );
    expect(rows(db, "readsEntry").map((row) => row[2])).toEqual([
      "x",
      "yz",
      "w",
    ]);
  });

  it("chooses the member a getattr writes out, and halves the doubled braces around one it computes", async () => {
    const db = await factsFor(
      'a = getattr(obj, u"name")\nb = getattr(obj, f"on_{{x}}_{event}")\n',
    );
    expect(rows(db, "choosesNamedEntry").map((row) => row[2])).toEqual([
      "name",
    ]);
    expect(rows(db, "choosesEntryLike").map((row) => [row[2], row[3]])).toEqual(
      [["on_{x}_", ""]],
    );
  });

  it("states the expression that computes a key at the position of its entry", async () => {
    const source = 'row = {**base, key: x, "e": x, f"{key}_x": 1}\n';
    const db = await factsFor(source);
    const [object] = rows(db, "objectValue")[0] ?? [];
    const template = source.indexOf('f"{key}_x"');
    expect(rows(db, "computedKeyAt")).toEqual([
      [object, "1", "#key"],
      [object, "3", `:${template}-${template + 'f"{key}_x"'.length}`],
    ]);
  });

  it("gives a comprehension's variable one element of what it runs over", async () => {
    const source =
      "def names(users):\n    return [user.name for user in users]\n";
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "elementOf")).toEqual([
      [`${funcKey}#user`, `${funcKey}#users`],
    ]);
    // The body reads the variable on the key elementOf gives it.
    expect(rows(db, "readsProperty")).toEqual([
      [expect.any(String), `${funcKey}#user`, "name"],
    ]);
    expect(db.size("positionOf")).toBe(0);
  });

  it("gives the first name enumerate unpacks the position of the element the second is given", async () => {
    const source =
      "labels = [f'{at}: {user}' for at, user in enumerate(users)]\n";
    const db = await factsFor(source);
    expect(rows(db, "elementOf")).toEqual([["#user", "#users"]]);
    expect(rows(db, "positionOf")).toEqual([["#at", "#user"]]);
  });

  it("gives each name a comprehension takes the element apart into its part, up to a starred name", async () => {
    const source = [
      "pairs = [key for key, value in items.items()]",
      "counted = [user for at, user in enumerate(users, 1)]",
      "split = [first for first, *rest, last in rows]",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const items = `:${source.indexOf("items.items()")}-${source.indexOf(")]") + 1}`;
    const counted = `:${source.indexOf("enumerate(")}-${source.indexOf("1)]") + 2}`;
    expect(rows(db, "elementPartOf")).toEqual([
      ["#key", items, "0"],
      ["#value", items, "1"],
      ["#at", counted, "0"],
      ["#user", counted, "1"],
      ["#first", "#rows", "0"],
    ]);
    expect(db.size("elementOf")).toBe(0);
    expect(db.size("positionOf")).toBe(0);
  });

  it("gives a for statement's target one element of what it runs over, the same way a comprehension's is given one", async () => {
    const source = [
      "def handler(event, context):",
      '    for record in event["Records"]:',
      '        handle(record["body"])',
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    const records = `:${source.indexOf('event["Records"]')}-${source.indexOf(":\n        handle")}`;
    const loop = `:${source.indexOf("for record")}-${source.indexOf('"])') + 3}#record`;
    expect(rows(db, "elementOf")).toEqual([
      [`${funcKey}#record`, records],
      [loop, records],
    ]);
    // The body reads the target on the loop's own key.
    expect(rows(db, "readsEntry").filter((row) => row[2] === "body")).toEqual([
      [expect.any(String), loop, "body"],
    ]);
  });

  it("keeps two for statements over one name in a function apart", async () => {
    const source = [
      "def register(api):",
      "    for item in first:",
      "        api.add(item)",
      "    for item in second:",
      "        api.add(item)",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const firstLoop = `:${source.indexOf("for item in first")}-${source.indexOf("item)\n    for") + 5}#item`;
    const secondLoop = `:${source.indexOf("for item in second")}-${source.lastIndexOf("item)") + 5}#item`;
    const [funcKey] = rows(db, "func")[0] ?? [];
    const looped = rows(db, "elementOf").filter(
      ([key]) => key !== `${funcKey}#item` && String(key).endsWith("#item"),
    );
    expect(looped).toEqual([
      [firstLoop, "#first"],
      [secondLoop, "#second"],
    ]);
  });

  it("gives the element to the loop's own write of a variable the body writes again", async () => {
    const source = [
      "def handler(rows):",
      "    for row in rows:",
      "        row = clean(row)",
      "        save(row)",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    const at = source.indexOf("row in");
    expect(rows(db, "elementOf")).toEqual([
      [`${funcKey}#row`, `${funcKey}#rows`],
      [`:${at}-${at + 3}=`, `${funcKey}#rows`],
    ]);
  });

  it("gives each name a for statement takes the element apart into its part, and the count enumerate gives the first", async () => {
    const source = [
      "for key, value in sizes.items():",
      "    pass",
      "for at, user in enumerate(users):",
      "    pass",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const items = `:${source.indexOf("sizes.items()")}-${source.indexOf("():") + 2}`;
    expect(rows(db, "elementPartOf")).toEqual([
      ["#key", items, "0"],
      ["#value", items, "1"],
    ]);
    expect(rows(db, "elementOf")).toEqual([["#user", "#users"]]);
    expect(rows(db, "positionOf")).toEqual([["#at", "#user"]]);
  });

  it("gives the count enumerate unpacks to the first name it takes each element apart into", async () => {
    const db = await factsFor(
      "labels = [name for at, (name, kind) in enumerate(pairs)]\n",
    );
    expect(rows(db, "elementPartOf")).toEqual([
      ["#name", "#pairs", "0"],
      ["#kind", "#pairs", "1"],
    ]);
    expect(rows(db, "positionOf")).toEqual([["#at", "#name"]]);
  });

  it("states each entry of a list and a dictionary in order, with a spread as the collection it unpacks", async () => {
    const source = 'items = [first, *rest]\noptions = {"a": first, **rest}\n';
    const db = await factsFor(source);
    const list = `:${source.indexOf("[first")}-${source.indexOf("]") + 1}`;
    const dict = `:${source.indexOf('{"a"')}-${source.indexOf("}") + 1}`;
    expect(rows(db, "writtenEntryAt")).toEqual([
      [list, "0", "#first", "value"],
      [list, "1", "#rest", "spread"],
      [dict, "0", "#first", "value"],
      [dict, "1", "#rest", "spread"],
    ]);
  });

  it("states the text and the holes of an f-string in order", async () => {
    const source =
      'path = f"/users/{{id}}/{user_id}/posts"\nplain = "/users"\n';
    const db = await factsFor(source);
    const string = `:${source.indexOf('f"')}-${source.indexOf("\n")}`;
    expect(rows(db, "partAt")).toEqual([
      [string, "0", "/users/{id}/"],
      [string, "2", "/posts"],
    ]);
    expect(rows(db, "holeAt")).toEqual([[string, "1", "#user_id"]]);
  });

  it("states each string written next to another as a hole of the whole", async () => {
    const source = 'path = ("/users/" f"{user_id}")\n';
    const db = await factsFor(source);
    const first = `:${source.indexOf('"/users/"')}-${source.indexOf(" f")}`;
    const second = `:${source.indexOf('f"')}-${source.indexOf(")")}`;
    const joined = `:${source.indexOf('"/users/"')}-${source.indexOf(")")}`;
    expect(rows(db, "holeAt")).toEqual([
      [joined, "0", first],
      [joined, "1", second],
      [second, "0", "#user_id"],
    ]);
    expect(db.size("partAt")).toBe(0);
  });

  it("records a parameter's default, read where the def is written", async () => {
    const db = await factsFor("def load(env=environ):\n    return env\n");
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "paramDefault")).toEqual([[`${funcKey}#env`, "#environ"]]);
  });

  it.each([
    ["def load(x=limit):\n    limit = 3\n", "#limit"],
    ["def load(x: limit):\n    limit = 3\n", "#limit"],
    ["run = lambda x=limit, limit=3: x\n", "#limit"],
    ["def load(limit):\n    pass\n", ":0-25#limit"],
    ["def load(x):\n    limit: int = 3\n    return limit\n", ":0-48#limit"],
    ["def load(x):\n    limit = 3\n    return limit\n", ":25-26"],
  ])("finds the scope of `limit` in %j", async (source, expected) => {
    const { rootNode } = await parsePython(source);
    const [first, ...others] = rootNode
      .descendantsOfType("identifier")
      .filter((one) => one?.text === "limit");
    const read = source.includes("return") ? others.at(-1) : first;
    if (read === null || read === undefined) {
      throw new Error("the source has no `limit`");
    }
    expect(readKey("f.py", read, enclosingFunction(read))).toBe(
      `f.py${expected}`,
    );
  });

  it("records a value written under a key", async () => {
    const db = await factsFor('items = {}\nitems["one"] = first\n');
    expect(rows(db, "holdsUnderKey")).toEqual([["#items", "#first"]]);
  });

  it("records what a with statement enters, with or without a name after it", async () => {
    const db = await factsFor(
      "with lock:\n    pass\nwith session as opened:\n    pass\n",
    );
    expect(rows(db, "entersValue")).toEqual([["#lock"], ["#session"]]);
  });

  it("records what a function yields, and nothing for a yield from", async () => {
    const db = await factsFor(
      "def items(source):\n    yield source\n    yield from source\n",
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "yieldsValue")).toEqual([
      [funcKey ?? "", `${funcKey}#source`],
    ]);
  });

  it("treats a lambda as a function of its own", async () => {
    const db = await factsFor("pick = lambda item: item\n");
    expect(db.size("func")).toBe(1);
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "returnsValue")).toEqual([
      [funcKey ?? "", `${funcKey}#item`],
    ]);
  });
  it("keys a parameter under its own function, so two functions can both take a loader", async () => {
    const db = await factsFor(
      [
        "def outer(loader):",
        "    return inner(loader=loader)",
        "",
        "def inner(loader):",
        "    return loader",
        "",
      ].join("\n"),
    );
    const params = rows(db, "paramOf").map((row) => row[2]);
    expect(new Set(params).size, "the two loaders collided").toBe(2);
  });

  it("reads a name inside a function as that function's parameter", async () => {
    const db = await factsFor(
      ["def handler(order):", "    return order", ""].join("\n"),
    );
    const [param] = rows(db, "paramOf");
    const [returned] = rows(db, "returnsValue");
    expect(returned?.[1]).toBe(param?.[2]);
  });

  it("reads a name that is not a parameter as the module's own", async () => {
    const db = await factsFor(
      ["def handler(order):", "    return registry", ""].join("\n"),
    );
    expect(rows(db, "returnsValue")[0]?.[1]).toBe("#registry");
  });

  it("passes the outer function's parameter as the argument, keyed to the outer one", async () => {
    const db = await factsFor(
      [
        "def outer(loader):",
        "    return inner(loader=loader)",
        "",
        "def inner(loader):",
        "    pass",
        "",
      ].join("\n"),
    );
    const outerParam = rows(db, "paramOf").find((row) =>
      row[2]?.includes("#loader"),
    );
    expect(rows(db, "callKeywordArg")[0]?.[2]).toBe(outerParam?.[2]);
  });
  it("makes a class an object containing its methods", async () => {
    const db = await factsFor(
      ["class Loader:", "    def load(self):", "        pass", ""].join("\n"),
    );
    const [cls] = rows(db, "objectValue");
    const [method] = rows(db, "func");
    expect(rows(db, "holdsProperty")).toEqual([
      [cls?.[0], "load", method?.[0]],
    ]);
  });

  it("holds what a property's getter returns under its name, and nothing for its setter", async () => {
    const source = [
      "class Job:",
      "    @property",
      "    def table(self):",
      '        return "orders"',
      "",
      "    @table.setter",
      "    def table(self, value):",
      "        pass",
      "",
      "    @library_property",
      "    def region(self):",
      '        return "eu"',
      "",
      "    @region.deleter",
      "    def region(self):",
      "        pass",
      "",
      "    def run(self):",
      "        pass",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const run = rows(db, "func").find((row) =>
      textAt(source, row[0] ?? "").startsWith("def run"),
    );
    expect(
      rows(db, "holdsProperty").map((row) => [
        row[1],
        row[1] === "run" ? row[2] : textAt(source, row[2] ?? ""),
      ]),
    ).toEqual([
      ["table", '"orders"'],
      ["region", '"eu"'],
      ["run", run?.[0]],
    ]);
  });

  it("keeps a plain class attribute apart from an annotated field's default", async () => {
    const source = [
      "class Job:",
      '    table = "orders"',
      '    queue: ClassVar[str] = "jobs"',
      '    __tablename__: str = "job"',
      '    region: str = "eu"',
      "    size: int",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [cls] = rows(db, "objectValue");
    const named = (relation: string) =>
      rows(db, relation).map((row) => [
        row[0],
        row[1],
        textAt(source, row[2] ?? ""),
      ]);
    expect(named("holdsProperty")).toEqual([
      [cls?.[0], "table", '"orders"'],
      [cls?.[0], "queue", '"jobs"'],
      [cls?.[0], "__tablename__", '"job"'],
    ]);
    expect(named("declaresDefault")).toEqual([[cls?.[0], "region", '"eu"']]);
  });

  it("says a class is plain only where its statement shows nothing could generate a constructor", async () => {
    const source = [
      "class Bare:",
      "    pass",
      "class Rooted(object):",
      "    pass",
      "class Child(Bare):",
      "    pass",
      "class Dotted(models.Bare):",
      "    pass",
      "@dataclass",
      "class Decorated:",
      "    pass",
      "@dataclass",
      "class DecoratedChild(Bare):",
      "    pass",
      "class Mixed(Bare, Other):",
      "    pass",
      "class Meta(Bare, metaclass=Registry):",
      "    pass",
      "class OnlyMeta(metaclass=Registry):",
      "    pass",
      "class Generic(Base[T]):",
      "    pass",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const className = (key: string) =>
      textAt(source, key).split(/[(:]/)[0]?.replace("class ", "");
    expect(
      rows(db, "plainClass").map((row) => className(row[0] ?? "")),
    ).toEqual(["Bare", "Rooted"]);
    expect(
      rows(db, "extendsOnly").map((row) => [
        className(row[0] ?? ""),
        row[1]?.startsWith("#") ? row[1] : textAt(source, row[1] ?? ""),
      ]),
    ).toEqual([
      ["Child", "#Bare"],
      ["Dotted", "models.Bare"],
      // Subscripting a base fills its type parameters and generates no
      // constructor, so the class is plain when the base is.
      ["Generic", "#Base"],
    ]);
  });

  it("keeps two classes' methods of one name apart", async () => {
    const db = await factsFor(
      [
        "class First:",
        "    def load(self):",
        "        pass",
        "",
        "class Second:",
        "    def load(self):",
        "        pass",
        "",
      ].join("\n"),
    );
    expect(
      rows(db, "binds")
        .map((row) => row[0] ?? "")
        .filter((key) => !key.endsWith("#self")),
    ).toEqual(["#First", "#Second"]);
    expect(rows(db, "exportsAs").map((row) => row[1])).toEqual([
      "First",
      "Second",
    ]);
  });

  it("says a method's receiver is one of the class it is declared in", async () => {
    const db = await factsFor(
      ["class Holder:", "    def wire(self):", "        pass", ""].join("\n"),
    );
    const [cls] = rows(db, "objectValue");
    const [method] = rows(db, "func");
    expect(rows(db, "instanceOf")).toEqual([[`${method?.[0]}#self`, cls?.[0]]]);
  });

  it("says which method stored what on the receiver", async () => {
    const db = await factsFor(
      [
        "class Holder:",
        "    def __init__(self):",
        "        self.app = build()",
        "",
      ].join("\n"),
    );
    const [cls] = rows(db, "objectValue");
    const [method] = rows(db, "func");
    expect(rows(db, "initializes")).toEqual([[cls?.[0], method?.[0]]]);
    expect(rows(db, "storesProperty").map((row) => [row[0], row[1]])).toEqual([
      [method?.[0], "app"],
    ]);
    expect(rows(db, "holdsProperty").map((row) => [row[0], row[1]])).toEqual([
      [cls?.[0], "__init__"],
    ]);
  });

  it("keys a store in a method other than the constructor to that method", async () => {
    const db = await factsFor(
      [
        "class Holder:",
        "    def connect(self):",
        "        self.app = build()",
        "",
      ].join("\n"),
    );
    const [method] = rows(db, "func");
    expect(rows(db, "initializes")).toEqual([]);
    expect(rows(db, "storesProperty").map((row) => [row[0], row[1]])).toEqual([
      [method?.[0], "app"],
    ]);
  });

  it("settles two stores to one name in one body on the last of them", async () => {
    const source = [
      "class Holder:",
      "    def __init__(self):",
      "        self.page = first()",
      "        self.page = second()",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const stored = placedStores(db);
    expect(stored).toHaveLength(1);
    expect(textAt(source, stored[0]?.[2] ?? "")).toBe("second()");
  });

  it("states both stores when a branch decides which one ran", async () => {
    const db = await factsFor(
      [
        "class Holder:",
        "    def __init__(self, flag):",
        "        if flag:",
        "            self.page = first()",
        "        else:",
        "            self.page = second()",
        "",
      ].join("\n"),
    );
    expect(rows(db, "storesProperty").map((row) => row[1])).toEqual([
      "page",
      "page",
    ]);
  });

  it("keys a name a method's body assigns under that method", async () => {
    const db = await factsFor(
      [
        "class Holder:",
        "    def build(self):",
        "        app: App = make()",
        "",
      ].join("\n"),
    );
    const [method] = rows(db, "func")[0] ?? [];
    expect(rows(db, "binds").map((row) => row[0])).toContain(`${method}#app`);
  });

  it("says the name a base class is written as, so a pack can match on it", async () => {
    const db = await factsFor(
      ["class Item(SQLModel, table=True):", "    pass", ""].join("\n"),
    );
    expect(rows(db, "extendsNamed").map((row) => row[1])).toEqual(["SQLModel"]);
  });

  it("says the dotted name too, and the class a subscript refers to", async () => {
    const db = await factsFor(
      ["class Item(db.Model, Generic[T]):", "    pass", ""].join("\n"),
    );
    expect(rows(db, "extendsNamed").map((row) => row[1])).toEqual([
      "db.Model",
      "Generic",
    ]);
  });

  it("keeps a class attribute under its name", async () => {
    const db = await factsFor(
      ["class Loader:", "    registry = built", ""].join("\n"),
    );
    expect(rows(db, "holdsProperty")[0]?.slice(1)).toEqual([
      "registry",
      "#built",
    ]);
  });

  it("reaches a decorated method the same way", async () => {
    const db = await factsFor(
      [
        "class Loader:",
        "    @cached",
        "    def load(self):",
        "        pass",
        "",
      ].join("\n"),
    );
    expect(rows(db, "holdsProperty")[0]?.[1]).toBe("load");
  });
  it("reads the name of a parameter written with a type annotation", async () => {
    const db = await factsFor(
      "def build(loader: Loader, name: str):\n    pass\n",
    );
    expect(rows(db, "paramNamed").map((row) => row[1])).toEqual([
      "loader",
      "name",
    ]);
    expect(rows(db, "paramOf").map((row) => row[1])).toEqual(["0", "1"]);
  });

  it("skips a method's receiver, which the caller does not write", async () => {
    const db = await factsFor(
      ["class Loader:", "    def load(self, key):", "        pass", ""].join(
        "\n",
      ),
    );
    expect(rows(db, "paramOf").map((row) => [row[1], row[2]])).toEqual([
      ["0", `${rows(db, "func")[0]?.[0]}#key`],
    ]);
    expect(rows(db, "paramNamed").map((row) => row[1])).toEqual([
      "self",
      "key",
    ]);
  });

  it("gives a parameter after a splat a name but no position", async () => {
    const db = await factsFor("def build(a, *rest, flag=False):\n    pass\n");
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "paramOf").slice(0, 2)).toEqual([
      [funcKey, "0", `${funcKey}#a`],
      [funcKey, "1", `${funcKey}#rest[0]`],
    ]);
    expect(rows(db, "paramOf").map((row) => row[2])).not.toContain(
      `${funcKey}#flag`,
    );
    expect(rows(db, "paramNamed").map((row) => row[1])).toEqual(["a", "flag"]);
  });

  it("leaves a tuple assignment alone, since neither name holds the pair", async () => {
    const db = await factsFor("a, b = build()\n");
    expect(rows(db, "binds")).toEqual([]);
  });

  it("stores a value only when a method writes it to its own receiver", async () => {
    const db = await factsFor(
      [
        "class Holder:",
        "    def __init__(self, other):",
        "        self.app = build()",
        "        other.app = build()",
        "",
      ].join("\n"),
    );
    expect(placedStores(db).map((row) => row[1])).toEqual(["app"]);
  });

  describe("a property written through a name", () => {
    it("is keyed on a module-level name", async () => {
      const db = await factsFor(
        "job = ReportJob()\njob.on_failure = page_oncall\n",
      );
      expect(rows(db, "storesProperty")).toEqual([
        ["#job", "on_failure", "#page_oncall", "name"],
      ]);
    });

    it("is keyed on what a local of the function that writes it was given", async () => {
      const source = [
        "def run():",
        "    job = ReportJob()",
        "    job.retries = limit",
        "",
      ].join("\n");
      const db = await factsFor(source);
      const [job] = rows(db, "call")[0] ?? [];
      expect(rows(db, "storesProperty")).toEqual([
        [job, "retries", "#limit", "name"],
      ]);
    });

    it("is left out when the function writes a name another scope declares", async () => {
      const db = await factsFor(
        [
          "job = ReportJob()",
          "def setup():",
          "    job.on_failure = page_oncall",
          "",
        ].join("\n"),
      );
      expect(rows(db, "storesProperty")).toEqual([
        ["#job", "on_failure", "#page_oncall", "unplaced"],
      ]);
    });

    it("is left out when the body reads the property before writing it", async () => {
      const db = await factsFor(
        "job = ReportJob()\nprint(job.retries)\njob.retries = limit\n",
      );
      expect(rows(db, "storesProperty")).toEqual([
        ["#job", "retries", "#limit", "unplaced"],
      ]);
    });

    it("settles two writes in order on the last one", async () => {
      const db = await factsFor(
        "job = ReportJob()\njob.retries = first\njob.retries = second\n",
      );
      expect(placedStores(db)).toEqual([
        ["#job", "retries", "#second", "name"],
      ]);
    });

    it("is left out when a branch decides which write runs", async () => {
      const db = await factsFor(
        [
          "job = ReportJob()",
          "job.retries = first",
          "if slow:",
          "    job.retries = second",
          "",
        ].join("\n"),
      );
      expect(placedStores(db)).toEqual([]);
    });
  });

  it("says nothing about a subscript assignment", async () => {
    const db = await factsFor("registry['app'] = build()\n");
    expect(rows(db, "binds")).toEqual([]);
    expect(rows(db, "holdsProperty")).toEqual([]);
  });

  it("states the value an = or a += assigns to an entry or an attribute, and to nothing else", async () => {
    const source = [
      "os.environ['W'] = '1'",
      "job.retries = 3",
      "count = 1",
      "totals['a'] += 2",
      "count += 1",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(
      rows(db, "assigns").map(([site, value]) => [
        textAt(source, site ?? ""),
        textAt(source, value ?? ""),
      ]),
    ).toEqual([
      ["os.environ['W']", "'1'"],
      ["job.retries", "3"],
      ["totals['a']", "2"],
    ]);
  });

  it("states no read at an entry a del removes", async () => {
    const source = [
      "del os.environ['Z']",
      "del cache[key], seen['a']",
      "kept = cache[key]",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(
      ["readsEntry", "readsKeyed"].flatMap((relation) =>
        rows(db, relation).map(([site]) => textAt(source, site ?? "")),
      ),
    ).toEqual(["cache[key]"]);
  });

  it("says nothing about an annotation that assigns no value", async () => {
    const db = await factsFor("app: FastAPI\n");
    expect(rows(db, "binds")).toEqual([]);
    expect(rows(db, "exportsAs")).toEqual([]);
  });

  it("takes a lambda that declares no parameter as a function all the same", async () => {
    const db = await factsFor("build = lambda: 1\n");
    expect(db.size("func")).toBe(1);
    expect(rows(db, "paramNamed")).toEqual([]);
  });

  it("gives no key to the marker that ends the positional parameters", async () => {
    const db = await factsFor("def build(a, *, flag=False):\n    pass\n");
    expect(rows(db, "paramNamed").map((row) => row[1])).toEqual(["a", "flag"]);
  });

  it("gives a keyword-only parameter no position, since no positional argument reaches it", async () => {
    const db = await factsFor("def build(a, /, b, *, flag=False):\n    pass\n");
    expect(rows(db, "paramOf").map((row) => row[1])).toEqual(["0", "1"]);
    expect(rows(db, "paramNamed").map((row) => row[1])).toEqual([
      "a",
      "b",
      "flag",
    ]);
  });

  it("leaves a splat out of the positions a call fills", async () => {
    const spread = await factsFor("build(first, **options)\n");
    expect(rows(spread, "callArg").map((row) => [row[1], row[2]])).toEqual([
      ["0", "#first"],
    ]);
    const unpacked = await factsFor("build(*rest, last)\n");
    expect(rows(unpacked, "callArg")).toEqual([]);
  });

  it("says where a call unpacks a collection into its arguments", async () => {
    const splatsIn = async (source: string) => {
      const tree = await parsePython(source);
      const call = tree.rootNode.descendantsOfType("call")[0];
      return call === undefined ? null : callSplats(call);
    };
    expect(await splatsIn("build(first, *rest, **options)\n")).toEqual({
      positionalFrom: 1,
      keywords: true,
    });
    expect(
      await splatsIn("build(  # the first\n    first,\n    second)\n"),
    ).toEqual({ positionalFrom: null, keywords: false });
  });

  it("counts every argument a call writes, a splat and a generator included", async () => {
    const source = [
      "a = build()",
      "b = build(first, flag=True)",
      "c = build(**options)",
      "d = build(item for item in items)",
      "e = build(  # no arguments yet",
      ")",
      "",
    ].join("\n");
    const db = await factsFor(source);
    expect(
      rows(db, "callArgCount").map((row) => [
        textAt(source, row[0] ?? "")
          .split("(")[1]
          ?.slice(0, 5),
        row[1],
      ]),
    ).toEqual([
      [")", "0"],
      ["first", "2"],
      ["**opt", "1"],
      ["item ", "1"],
      ["  # n", "0"],
    ]);
  });

  it("says an annotated parameter or assignment is one of the class it declares", async () => {
    const db = await factsFor(
      [
        "def handler(db: Session, other, count: int = 0):",
        "    local: Optional[Store] = make()",
        "",
        "shared: Session = make()",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "instanceOf")).toEqual([
      [`${funcKey}#db`, "#Session"],
      [`${funcKey}#count`, "#int"],
      [`${funcKey}#local`, "#Store"],
      ["#shared", "#Session"],
    ]);
  });

  it("reads the type through Annotated, a forward reference and a module", async () => {
    const source =
      'def handler(a: Annotated[Session, Depends(x)], b: "Store", c: orm.Session):\n    pass\n';
    const db = await factsFor(source);
    const stated = rows(db, "instanceOf").map((row) => row[1]);
    expect(stated.slice(0, 2)).toEqual(["#Session", "#Store"]);
    expect(textAt(source, stated[2] ?? "")).toBe("orm.Session");
    expect(rows(db, "readsProperty")).toContainEqual([
      stated[2],
      "#orm",
      "Session",
    ]);
  });

  it("states no type for a class field, which is not a name anything reads", async () => {
    const db = await factsFor(
      ["class Event:", '    kind: Literal["a"] = "a"', ""].join("\n"),
    );
    expect(rows(db, "instanceOf")).toEqual([]);
  });

  it("keys a name two functions both write under each of them", async () => {
    const db = await factsFor(
      [
        "def first():",
        "    query: Query = build()",
        "",
        "def second():",
        "    query: Query = build()",
        "",
      ].join("\n"),
    );
    const keys = rows(db, "binds")
      .map((row) => String(row[0]))
      .filter((key) => key.endsWith("#query"));
    expect(new Set(keys).size, "the two queries collided").toBe(2);
  });

  describe("a local that one write gives its value", () => {
    const kept = [
      "def handler():",
      "    query = build()",
      "    kept = query",
      "",
      "    def later():",
      "        return query",
      "",
      "    return query",
      "",
    ].join("\n");

    it("has the key of that value wherever it's read, and no fact of its own", async () => {
      const db = await factsFor(kept);
      const [call] = rows(db, "call")[0] ?? [];
      expect(returnedKeys(db)).toEqual([call, call]);
      expect(rows(db, "binds").map(([name]) => name)).not.toContainEqual(
        expect.stringMatching(/#query$/),
      );
    });

    it("keeps its own key in a tree that a reader asked every name of", async () => {
      const tree = await parsePython(kept);
      keepEveryName(tree);
      const db = new Database();
      emitValueFacts(db, "f.py", tree.rootNode);
      const [outer] = rows(db, "func")[0] ?? [];
      const [call] = rows(db, "call")[0] ?? [];
      expect(rows(db, "binds")).toContainEqual([`${outer}#query`, call]);
      expect(rows(db, "binds")).toContainEqual([
        `${outer}#kept`,
        `${outer}#query`,
      ]);
    });

    it("keeps its own key when it's another name for a name", async () => {
      const db = await factsFor(`${kept}    return kept\n`);
      const [funcKey] = rows(db, "func")[0] ?? [];
      const [call] = rows(db, "call")[0] ?? [];
      expect(returnedKeys(db)).toContain(`${funcKey}#kept`);
      expect(rows(db, "binds")).toContainEqual([`${funcKey}#kept`, call]);
    });

    it("keeps its own key when an import in the function gives it a value too", async () => {
      const db = await factsFor(
        [
          "def handler():",
          "    try:",
          "        import ujson as query",
          "    except ImportError:",
          "        query = build()",
          "    return query",
          "",
        ].join("\n"),
      );
      const [funcKey] = rows(db, "func")[0] ?? [];
      expect(returnedKeys(db)).toEqual([`${funcKey}#query`]);
    });

    it.each([
      ["the other branch", "if ready():\n    query = two()"],
      ["another target of the same statement", "other = query = two()"],
      ["a statement with a type", "query: Query = two()"],
      ["an operator", "query += two()"],
      ["an entry of a list", "query, other = two()"],
      ["an entry in brackets", "[other, query] = two()"],
      ["the rest of a list", "other, *query = two()"],
      ["a list in a list", "other, (query, more) = two()"],
      ["an import", "import query"],
      ["an import of a module in a package", "import query.parser"],
      ["an import with another name", "import two as query"],
      ["a name out of a module", "from two import query"],
      ["a name out of a module, renamed", "from two import one as query"],
      ["a loop", "for query in two():\n    pass"],
      ["a loop over pairs", "for other, query in two():\n    pass"],
      ["a `with`", "with two() as query:\n    pass"],
      ["a `with` over pairs", "with two() as (other, query):\n    pass"],
      ["an `except`", "try:\n    two()\nexcept OSError as query:\n    pass"],
      ["the value of a condition", "if (query := two()):\n    pass"],
      ["a comprehension", "[query := one for one in two()]"],
      ["a function", "def query():\n    pass"],
      ["a decorated function", "@two\ndef query():\n    pass"],
      ["a class", "class query:\n    pass"],
      [
        "a function in it",
        "def change():\n    nonlocal query\n    query = two()\nchange()",
      ],
      ["a case", "match two():\n    case query:\n        pass"],
      [
        "a case with a key",
        'match two():\n    case {"a": query}:\n        pass',
      ],
      ["the rest of a case", "match two():\n    case {**query}:\n        pass"],
      [
        "a case for a list",
        "match two():\n    case [_, *query]:\n        pass",
      ],
      [
        "a case with `as`",
        "match two():\n    case str() as query:\n        pass",
      ],
      [
        "a case for a class",
        "match two():\n    case A(b=query):\n        pass",
      ],
    ])(
      "keeps its own key when %s gives it a value too",
      async (_how, second) => {
        const body = ["query = build()", second, "return query"].join("\n");
        const source = `def handler():\n${body.replace(/^/gm, "    ")}\n`;
        const db = await factsFor(source);
        const returned = rows(db, "returnsValue").map(([, key]) => key);
        expect(returned).toHaveLength(1);
        expect(textAt(source, returned[0] ?? "")).not.toBe("build()");
      },
    );
  });

  it("leaves a function's own name out of what the module exports", async () => {
    const db = await factsFor(
      ["def build():", "    registry = make()", ""].join("\n"),
    );
    expect(rows(db, "exportsAs").map((row) => row[1])).toEqual(["build"]);
  });

  it("ends a name written as None and then as a call holding the call", async () => {
    const db = await factsFor(
      [
        "def handler(flag):",
        "    client = None",
        "    if flag:",
        "        client = Client()",
        "    return client",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    const [call] = rows(db, "call")[0] ?? [];
    expect(rows(db, "endsHolding")).toEqual([[`${funcKey}#client`, call]]);
    expect(rows(db, "binds").map((row) => row[0])).not.toContain(
      `${funcKey}#client`,
    );
  });

  it("ends a name written twice in a row holding the second write", async () => {
    const db = await factsFor(
      [
        "def handler(session):",
        "    query = session.query(Entity)",
        "    query = build(1)",
        "    return query",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    const [second] = rows(db, "call")[1] ?? [];
    expect(rows(db, "endsHolding")).toEqual([[`${funcKey}#query`, second]]);
  });

  it("ends a name a second write only narrows holding what the first write built", async () => {
    const db = await factsFor(
      [
        "def handler(session):",
        "    query = session.query(Entity)",
        "    query = query.filter(1)",
        "    return query",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    const [first] = rows(db, "call")[0] ?? [];
    expect(rows(db, "endsHolding")).toEqual([[`${funcKey}#query`, first]]);
  });

  it("reads a narrowing write through the parentheses around it", async () => {
    const db = await factsFor(
      [
        "def handler(session):",
        "    query = session.query(Entity)",
        "    query = (query).filter(1)",
        "    return query",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    const [first] = rows(db, "call")[0] ?? [];
    expect(rows(db, "endsHolding")).toEqual([[`${funcKey}#query`, first]]);
  });

  it("takes a write whose chain starts at an element rather than the name as a fresh value", async () => {
    const db = await factsFor(
      [
        "def handler(session):",
        "    query = session.query(Entity)",
        "    query = query[0].filter(1)",
        "    return query",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    const second = rows(db, "call")[1]?.[0];
    expect(rows(db, "endsHolding")).toEqual([[`${funcKey}#query`, second]]);
  });

  it("says nothing about a name whose second write is behind a branch", async () => {
    const db = await factsFor(
      [
        "def handler(flag):",
        "    q = Entity.query",
        "    if flag:",
        "        q = q.filter(1)",
        "    return q",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "endsHolding")).toEqual([]);
    expect(rows(db, "binds").map((row) => row[0])).not.toContain(
      `${funcKey}#q`,
    );
  });

  it("names each write to such a name, and says it read all of them", async () => {
    const db = await factsFor(
      [
        "def handler(flag):",
        "    q = Entity.query",
        "    if flag:",
        "        q = Other.query",
        "    return q",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rowsOf(db, "mayHold", `${funcKey}#q`)).toHaveLength(2);
    expect(rowsOf(db, "writesAllStated", `${funcKey}#q`)).toHaveLength(1);
  });

  it("says nothing about reading all of them when one write states no value", async () => {
    const db = await factsFor(
      [
        "def handler(flag, items):",
        "    for q in items:",
        "        pass",
        "    if flag:",
        "        q = Other.query",
        "    return q",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    // The loop's own key for `q` inside its body is stated apart.
    expect(
      rows(db, "writesUnstated").filter((row) =>
        String(row[0]).startsWith(`${funcKey}#`),
      ),
    ).toEqual([[`${funcKey}#q`]]);
    expect(rowsOf(db, "mayHold", `${funcKey}#q`)).toHaveLength(1);
    expect(db.size("writesAllStated")).toBe(0);
  });

  it("says a read of a parameter a branch writes again has either value", async () => {
    const db = await factsFor(
      [
        "def handler(thing, flag):",
        "    if flag:",
        "        thing = Entity()",
        "    return thing",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    const [read] = returnedKeys(db);
    const [[, join] = []] = rowsOf(db, "binds", read);
    expect(rowsOf(db, "mayHold", join).map((row) => row[1])).toEqual([
      `${funcKey}#thing`,
      expect.stringMatching(/:\d+-\d+$/),
    ]);
    expect(rowsOf(db, "writesAllStated", join)).toHaveLength(1);
    // Callers pass the parameter's own key a value, so no write goes on it.
    expect(rowsOf(db, "mayHold", `${funcKey}#thing`)).toEqual([]);
  });

  it("says nothing about a parameter the body writes again", async () => {
    const db = await factsFor(
      ["def handler(db):", "    db = connect()", "    return db", ""].join(
        "\n",
      ),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "endsHolding")).toEqual([]);
    expect(rows(db, "binds").map((row) => row[0])).not.toContain(
      `${funcKey}#db`,
    );
  });

  it("makes a loop target the function's own name with no value settled", async () => {
    const db = await factsFor(
      [
        "def handler(items):",
        "    for item in items:",
        "        pass",
        "    return item",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "returnsValue")[0]?.[1]).toBe(`${funcKey}#item`);
    expect(rows(db, "binds").map((row) => row[0])).not.toContain(
      `${funcKey}#item`,
    );
  });

  it("reads a name a nested def only reads as the outer function's", async () => {
    const db = await factsFor(
      [
        "def outer():",
        "    query = build()",
        "    def inner():",
        "        return query",
        "    return inner",
        "",
      ].join("\n"),
    );
    const [built] = rows(db, "call")[0] ?? [];
    expect(returnedKeys(db)).toContain(built);
  });

  it("writes a name a function declares global under the module", async () => {
    const db = await factsFor(
      [
        "counter = 0",
        "",
        "def bump():",
        "    global counter",
        "    counter = 1",
        "",
      ].join("\n"),
    );
    const keys = rows(db, "binds").map((row) => String(row[0]));
    expect(keys.filter((key) => key.endsWith("#counter"))).toEqual([
      "#counter",
      "#counter",
    ]);
  });

  it("lists a function's parameters by name, leaving a splat and a bare separator out", async () => {
    const tree = await parsePython(
      "def build(a, /, *args, flag=False):\n    pass\n",
    );
    const fn = findFunctionNode(tree.rootNode);
    if (fn === null) {
      throw new Error("expected a function_definition node");
    }
    expect(parameterList(fn)).toEqual(["a", "flag"]);
  });

  it("pairs a parameter with the default it declares", async () => {
    const tree = await parsePython("def build(a, flag=False):\n    pass\n");
    const fn = findFunctionNode(tree.rootNode);
    if (fn === null) {
      throw new Error("expected a function_definition node");
    }
    const shapes = parameterShapes(fn);
    expect(shapes.map((parameter) => parameter.name)).toEqual(["a", "flag"]);
    expect(shapes[0]?.default).toBeNull();
    expect(shapes[1]?.default?.text).toBe("False");
  });

  it("gives a parameter past a bare * no position, since a call can only fill it by name", async () => {
    const tree = await parsePython("def route(a, *, b):\n    pass\n");
    const fn = findFunctionNode(tree.rootNode);
    if (fn === null) {
      throw new Error("expected a function_definition node");
    }
    expect(
      parameterShapes(fn).map((parameter) => ({
        name: parameter.name,
        position: parameter.position,
      })),
    ).toEqual([
      { name: "a", position: 0 },
      { name: "b", position: BY_NAME_ONLY },
    ]);
  });

  it("skips a dictionary child written as a spread rather than a pair", async () => {
    const db = await factsFor("config = {**other}\n");
    expect(db.size("holdsProperty")).toBe(0);
    expect(db.size("objectValue")).toBe(1);
  });

  it("binds nothing for an augmented assignment whose left is not a plain name", async () => {
    const db = await factsFor("counts[0] += 1\n");
    expect(db.size("binds")).toBe(0);
  });

  it("says nothing about a name a += statement reassigns, since it states no value of its own", async () => {
    const db = await factsFor(
      [
        "def handler():",
        "    count = 0",
        "    count += 1",
        "    return count",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    const [read] = returnedKeys(db);
    const [[, write] = []] = rowsOf(db, "binds", read);
    expect(rowsOf(db, "writesUnstated", write)).toHaveLength(1);
    expect(rows(db, "binds").map((row) => row[0])).not.toContain(
      `${funcKey}#count`,
    );
    expect(rows(db, "endsHolding").map((row) => row[0])).not.toContain(
      `${funcKey}#count`,
    );
  });

  it("sends a name a nested function declares nonlocal to the enclosing function", async () => {
    const db = await factsFor(
      [
        "def outer():",
        "    total = 0",
        "    def inner():",
        "        nonlocal total",
        "        total = 1",
        "    inner()",
        "    return total",
        "",
      ].join("\n"),
    );
    const [outerKey] = rows(db, "func")[0] ?? [];
    const keys = rows(db, "binds").map((row) => row[0]);
    expect(keys.filter((key) => key === `${outerKey}#total`)).toHaveLength(2);
    const [read] = returnedKeys(db);
    const [[, join] = []] = rowsOf(db, "binds", read);
    expect(rowsOf(db, "mayHold", join)).toHaveLength(2);
  });

  it("makes a with-target the function's own name with no value settled", async () => {
    const db = await factsFor(
      [
        "def handler():",
        "    with open('config') as fh:",
        "        return fh",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "returnsValue")[0]?.[1]).toBe(`${funcKey}#fh`);
    expect(rows(db, "binds").map((row) => row[0])).not.toContain(
      `${funcKey}#fh`,
    );
  });

  it("says which call a with-target entered, instead of that it states nothing", async () => {
    const db = await factsFor(
      [
        "def handler():",
        "    with httpx.Client() as client:",
        "        return client",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    const [callKey] = rows(db, "call")[0] ?? [];
    expect(rows(db, "entersAs")).toEqual([[`${funcKey}#client`, callKey]]);
    expect(rows(db, "writesUnstated")).toEqual([]);
  });

  it("says a with-target states nothing when it is not opened over a call", async () => {
    const db = await factsFor(
      [
        "def handler(source):",
        "    with source as reader:",
        "        return reader",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "entersAs")).toEqual([]);
    expect(rows(db, "writesUnstated")).toEqual([[`${funcKey}#reader`]]);
  });

  it("makes an except-target the function's own name, written with the clause that caught it", async () => {
    const source = [
      "def handler():",
      "    try:",
      "        pass",
      "    except Exception as err:",
      "        return err",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];
    const clause = `:${source.indexOf("except")}-${source.length - 1}`;
    expect(rows(db, "returnsValue")[0]?.[1]).toBe(`${funcKey}#err`);
    expect(rows(db, "binds")).toContainEqual([`${funcKey}#err`, clause]);
    expect(rows(db, "writtenValue")).toContainEqual([clause]);
  });

  it("binds a match-case alias the same way an as-pattern does elsewhere", async () => {
    const db = await factsFor(
      [
        "def handler(x):",
        "    match x:",
        "        case str() as s:",
        "            return s",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    expect(rows(db, "returnsValue")[0]?.[1]).toBe(`${funcKey}#s`);
  });

  it("does not count a nested def's own read as a read before the outer write", async () => {
    const db = await factsFor(
      [
        "def outer():",
        "    query = build()",
        "    def inner():",
        "        return query",
        "    query = rebuild(1)",
        "    return query",
        "",
      ].join("\n"),
    );
    const [outerKey] = rows(db, "func")[0] ?? [];
    const secondCall = rows(db, "call")[1]?.[0];
    expect(rows(db, "endsHolding")).toEqual([
      [`${outerKey}#query`, secondCall],
    ]);
  });

  it("does not count a name inside a nested class body as a read before the outer write", async () => {
    const db = await factsFor(
      [
        "def outer():",
        "    query = build()",
        "    class Inner:",
        "        query = 1",
        "    query = rebuild(1)",
        "    return query",
        "",
      ].join("\n"),
    );
    const [outerKey] = rows(db, "func")[0] ?? [];
    const secondCall = rows(db, "call")[1]?.[0];
    expect(rows(db, "endsHolding")).toEqual([
      [`${outerKey}#query`, secondCall],
    ]);
  });

  it("does not count a name mentioned in an import path as a read before a later write", async () => {
    const db = await factsFor(
      [
        "def handler(session):",
        "    query = session.query(Entity)",
        "    import query.sub",
        "    query = rebuild(1)",
        "    return query",
        "",
      ].join("\n"),
    );
    const [funcKey] = rows(db, "func")[0] ?? [];
    const secondCall = rows(db, "call")[1]?.[0];
    expect(rows(db, "endsHolding")).toEqual([[`${funcKey}#query`, secondCall]]);
  });

  it("records nothing for a with-target that unpacks rather than naming one thing", async () => {
    const db = await factsFor("with build() as (first, second):\n    pass\n");
    expect(db.size("binds")).toBe(0);
  });

  it("says which calls are outside every method body", async () => {
    const source = [
      "class Api:",
      "    def items(self):",
      "        return make()",
      "    def refresh(self):",
      "        return warm(lambda: nested())",
      "    @staticmethod",
      "    def build():",
      "        return built()",
      "",
      "def plain():",
      "    return plain_call()",
      "",
      "started = top()",
      "",
    ].join("\n");
    const db = await factsFor(source);

    expect(
      rows(db, "callOutsideMethod")
        .map((row) => textAt(source, row[0] as string))
        .sort(),
    ).toEqual(["built()", "plain_call()", "top()"]);
  });

  it("states the container and the key of a read the source works out", async () => {
    const source = [
      "def read(settings, name):",
      "    return settings[name]",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];

    expect(
      rows(db, "readsKeyed").map((row) => [
        textAt(source, row[0] as string),
        row[1],
        row[2],
      ]),
    ).toEqual([["settings[name]", `${funcKey}#settings`, `${funcKey}#name`]]);
  });

  it("states the same for the mapping read written as a call", async () => {
    const source = [
      "def read(settings, name):",
      "    return settings.get(name)",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const [funcKey] = rows(db, "func")[0] ?? [];

    expect(
      rows(db, "readsKeyed").map((row) => [
        textAt(source, row[0] as string),
        row[1],
        row[2],
      ]),
    ).toEqual([
      ["settings.get(name)", `${funcKey}#settings`, `${funcKey}#name`],
    ]);
  });

  it("lets a subscript or a get take only a written entry, and getattr any attribute", async () => {
    const source = [
      "def read(settings, name):",
      "    return settings[name], settings.get(name), getattr(settings, name)",
      "",
    ].join("\n");
    const db = await factsFor(source);
    const sites = (relation: string): string[] =>
      rows(db, relation).map((row) => textAt(source, row[0] as string));

    expect(sites("choosesWrittenEntry")).toEqual([
      "settings[name]",
      "settings.get(name)",
    ]);
    expect(sites("choosesEntry")).toEqual(["getattr(settings, name)"]);
  });

  it("states nothing for a key the source writes out", async () => {
    const db = await factsFor(
      'def read(settings):\n    return settings["name"], settings[0]\n',
    );
    expect(rows(db, "readsKeyed")).toEqual([]);
  });

  it("compares each operand of a comparison with the next one", async () => {
    const source = "inside = low < value <= high\n";
    const span = (text: string): string => {
      const start = source.indexOf(text);
      return `:${start}-${start + text.length}`;
    };
    const db = await factsFor(source);

    expect(
      rows(db, "compares").map(([comparison, ...operands]) => [
        comparison,
        ...operands.map((key) => key.replace(/^.*#/, "")),
      ]),
    ).toEqual([
      [span("low < value <= high"), "low", "value"],
      [span("low < value <= high"), "value", "high"],
    ]);
  });
});

describe("the calls a body writes as statements", () => {
  const source =
    "setup()\n" +
    "def routes():\n" +
    "    get('a')\n" +
    "    if dev:\n" +
    "        post('b')\n" +
    "    elif ci:\n" +
    "        put('c')\n" +
    "    else:\n" +
    "        patch('d')\n" +
    "    try:\n" +
    "        delete('e')\n" +
    "    except Error:\n" +
    "        head('f')\n" +
    "    finally:\n" +
    "        options('g')\n" +
    "    with lock:\n" +
    "        trace('h')\n" +
    "    x = build('i')\n" +
    "    def inner():\n" +
    "        skip('j')\n" +
    "    for item in items:\n" +
    "        loop('k')\n" +
    "run()\n";

  it("places a function's and the module's calls in order through if, try and with, and not a nested def's", async () => {
    const db = await factsFor(source);
    const placed: Record<string, string[]> = {};
    const sorted = [...rows(db, "bodyCallAt")].sort(
      (a, b) => Number(a[1]) - Number(b[1]),
    );
    for (const [owner = "", , call = ""] of sorted) {
      const owned =
        owner === "" ? "module" : textAt(source, owner).slice(4, 10);
      placed[owned] = [
        ...(placed[owned] ?? []),
        textAt(source, call).split("(")[0] ?? "",
      ];
    }
    expect(placed).toEqual({
      module: ["setup", "run"],
      routes: [
        "get",
        "post",
        "put",
        "patch",
        "delete",
        "head",
        "options",
        "trace",
      ],
      "inner(": ["skip"],
    });
  });

  it("says which of them are written inside another statement: an if, a try and a with", async () => {
    const db = await factsFor(source);
    expect(
      rows(db, "nestedBodyCall").map(
        ([call = ""]) => textAt(source, call).split("(")[0],
      ),
    ).toEqual(["post", "put", "patch", "delete", "head", "options", "trace"]);
  });
});
