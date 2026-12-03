import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { children, field, isFunction } from "../ast.js";
import { emitValueFacts, nodeId } from "../facts/values.js";
import { emitModuleImportFacts } from "../facts.js";
import { parsePython } from "../parser.js";
import { bindModule } from "../scope.js";
import { bindEvaluator } from "../values/evaluator.js";
import { settledConditionOf } from "./settledConditions.js";

import type { PyNode } from "../parser.js";

const FILE = "/app/main.py";

/** The condition of the last `if` in `def check`, and what it comes to on every run. */
async function settled(source: string) {
  const { rootNode: root } = await parsePython(source);
  expect(root.hasError).toBe(false);
  const db = new Database();
  const module = bindModule(root);
  emitModuleImportFacts(db, FILE, module, { roots: ["/"] });
  emitValueFacts(db, FILE, root);
  const functions = functionsIn(root);
  bindEvaluator(db, {
    files: [{ file: FILE, root, module }],
    definitions: new Map(functions.map((fn) => [nodeId(FILE, fn), fn])),
  });
  const check = functions.find((fn) => field(fn, "name")?.text === "check");
  const test = check?.descendantsOfType("if_statement").at(-1);
  const condition = test === undefined ? null : field(test, "condition");
  if (condition === null) {
    throw new Error("check has no if");
  }
  return settledConditionOf(condition, db);
}

function functionsIn(node: PyNode): PyNode[] {
  const found = isFunction(node) ? [node] : [];
  return [...found, ...children(node).flatMap(functionsIn)];
}

/** `lines` written inside a function's body, at that depth. */
const indented = (lines: string, depth: number) =>
  lines.replaceAll("\n", `\n${" ".repeat(4 * depth)}`);

/** Every place an expression can be written, with `WRITE` where it goes. */
const PLACES: readonly (readonly [string, string])[] = [
  ["the right of an and", "flag and WRITE"],
  ["the left of an and", "WRITE and flag"],
  ["the right of an or", "flag or WRITE"],
  ["a conditional's arm", "WRITE if flag else 0"],
  ["a conditional's other arm", "0 if flag else WRITE"],
  ["a conditional's test", "1 if WRITE else 0"],
  ["a not", "not WRITE"],
  ["a comparison", "WRITE is None"],
  ["a chained comparison", "0 < WRITE < 2"],
  ["a sum", "1 + WRITE"],
  ["a negation", "-WRITE"],
  ["an argument", "use(WRITE)"],
  ["a keyword argument", "use(a=WRITE)"],
  ["a spread argument", "use(*[WRITE])"],
  ["a spread keyword argument", 'use(**{"a": WRITE})'],
  ["a receiver", "WRITE.real"],
  ["a callee", "WRITE()"],
  ["an f-string", 'use(f"{WRITE}")'],
  ["an f-string of its own", 'f"{WRITE}"'],
  ["an f-string's format", 'f"{flag:{WRITE}}"'],
  ["two strings side by side", '"a" f"{WRITE}"'],
  ["a list", "[WRITE]"],
  ["a tuple", "(WRITE, 1)"],
  ["a set", "{WRITE}"],
  ["a dict's value", '{"a": WRITE}'],
  ["a dict's key", "{WRITE: 1}"],
  ["a dict's spread", "{**WRITE}"],
  ["an index", "rows[WRITE]"],
  ["a second index", "rows[0, WRITE]"],
  ["a slice", "rows[WRITE:]"],
  ["a list comprehension", "[WRITE for row in rows]"],
  ["a comprehension's test", "[row for row in rows if WRITE]"],
  ["a comprehension's second loop", "[a for row in rows for a in WRITE]"],
  ["a set comprehension", "{WRITE for row in rows}"],
  ["a dict comprehension", "{row: WRITE for row in rows}"],
  ["a generator", "list(WRITE for row in rows)"],
  ["an await", "await WRITE"],
  ["a yield", "yield WRITE"],
  ["an assert", "assert WRITE"],
  ["an assert's message", "assert flag, WRITE"],
  ["a declaration", "kept = WRITE"],
  ["an annotated declaration", "kept: object = WRITE"],
  ["two names' declaration", "first, second = WRITE, 1"],
  ["two names unpacked", "first, second = WRITE"],
  ["an unpacking with a rest", "first, *rest = WRITE"],
  ["an unpacking in brackets", "[first, second] = WRITE"],
  ["a declaration of two names", "first = second = WRITE"],
  ["a walrus", "(kept := WRITE)"],
  ["an augmented assignment", "total += WRITE"],
  ["an index's assignment", "rows[0] = WRITE"],
  ["an attribute's assignment", "rows.a = WRITE"],
  ["an assignment's index", "rows[WRITE] = 1"],
  ["an unpacking's index", "rows[WRITE], other = 1, 2"],
  ["an if's head", "if WRITE:\n    use(rows)"],
  ["an elif's head", "if flag:\n    pass\nelif WRITE:\n    pass"],
  ["a while's head", "while WRITE:\n    break"],
  ["what a for goes over", "for row in WRITE:\n    pass"],
  ["what a for goes over, in a list", "for row in [WRITE]:\n    pass"],
  ["a for's target", "for rows[WRITE] in rows:\n    pass"],
  ["a for's else", "for row in rows:\n    pass\nelse:\n    WRITE"],
  ["a with's head", "with WRITE:\n    pass"],
  ["a with's head, named", "with use(WRITE) as kept:\n    pass"],
  ["a with's second head", "with use(), WRITE as kept:\n    pass"],
  ["a match's head", "match WRITE:\n    case 1:\n        pass"],
  ["a case's guard", "match flag:\n    case 1 if WRITE:\n        pass"],
  ["a return", "if flag:\n    return WRITE"],
  ["a del's index", "del rows[WRITE]"],
  ["a nested function's default", "def run(a=WRITE):\n    pass"],
  ["a nested function's decorator", "@use(WRITE)\ndef run():\n    pass"],
  ["a nested function called", "def run():\n    WRITE\nrun()"],
  ["a nested class", "class Kept:\n    a = WRITE"],
  ["a nested class's base", "class Kept(use(WRITE)):\n    pass"],
  ["a lambda", "(lambda: WRITE)()"],
  ["a lambda's default", "(lambda a=WRITE: a)()"],
  ["a try", "try:\n    use(WRITE)\nexcept ValueError:\n    pass"],
  ["an except", "try:\n    use()\nexcept ValueError:\n    WRITE"],
  ["what an except catches", "try:\n    use()\nexcept WRITE:\n    pass"],
  ["a finally", "try:\n    use()\nfinally:\n    WRITE"],
];

describe("a name := writes", () => {
  describe.each(PLACES)("in %s", (_, place) => {
    const check = (start: string, value: string) => `
async def check(flag, rows):
    ${start}
    total = 0
    ${indented(place.replaceAll("WRITE", `(found := ${value})`), 1)}
    if found:
        pass
`;

    it.each([
      ["starts as a dict", 'found = {"id": 1}', "None"],
      ["starts as None", "found = None", '{"id": 1}'],
      ["has no other write", "use(rows)", '{"id": 1}'],
      ["a loop also writes", "for found in rows: pass", '{"id": 1}'],
    ])("is left alone when it %s", async (_, start, value) => {
      expect(await settled(check(start, value))).toBeNull();
    });

    it("is left alone when a helper gives it back", async () => {
      const source = `
async def load(flag, rows):
    found = {"id": 1}
    total = 0
    ${indented(place.replaceAll("WRITE", "(found := None)"), 1)}
    return found

async def check(flag, rows):
    order = await load(flag, rows)
    if order:
        pass
`;
      expect(await settled(source)).toBeNull();
    });
  });
});

describe("a container changed by a call", () => {
  const CHANGES = [
    ["[]", "box.append(1)"],
    ["{}", "box.update(a=1)"],
    ["[1]", "box.clear()"],
    ["{}", "use(box)"],
    ["{}", "use([box])"],
    ["[]", "fill(box)"],
  ] as const;

  describe.each(PLACES)("in %s", (_, place) => {
    it.each(CHANGES)(
      "is left alone when it starts as %s and %s runs",
      async (start, change) => {
        const source = `
def fill(one):
    one.append(1)

async def check(flag, rows):
    box = ${start}
    total = 0
    ${indented(place.replaceAll("WRITE", change), 1)}
    if box:
        pass
`;
        expect(await settled(source)).toBeNull();
      },
    );

    it("is left alone when a helper gives it back", async () => {
      const source = `
async def load(flag, rows):
    box = []
    total = 0
    ${indented(place.replaceAll("WRITE", "box.append(1)"), 1)}
    return box

async def check(flag, rows):
    order = await load(flag, rows)
    if order:
        pass
`;
      expect(await settled(source)).toBeNull();
    });
  });

  it.each([
    "if WRITE:\n    TEST",
    "if flag:\n    pass\nelif WRITE:\n    TEST",
    "if WRITE:\n    pass\nelse:\n    TEST",
    "if WRITE:\n    pass\nelif flag:\n    TEST",
    "while WRITE:\n    TEST",
    "while flag:\n    TEST\n    WRITE",
    "for row in WRITE:\n    TEST",
    "for row in rows:\n    TEST\n    WRITE",
    "for rows[WRITE] in rows:\n    TEST",
    "with WRITE:\n    TEST",
    "with use(), WRITE as kept:\n    TEST",
    "try:\n    WRITE\nfinally:\n    TEST",
    "try:\n    WRITE\nexcept ValueError:\n    TEST",
    "match WRITE:\n    case 1:\n        TEST",
    "def run():\n    TEST\nWRITE",
  ])("is left alone in %s", async (lines) => {
    const written = lines
      .replace("WRITE", "{box.append(1)}")
      .replace("TEST", "if box: pass");
    const source = `
async def check(flag, rows):
    box = []
    ${indented(written, 1)}
`;
    expect(await settled(source)).toBeNull();
  });

  it.each([
    "if {box.append(1)} and box: pass",
    "if [use(box)] and box: pass",
    "if (lambda: box.append(1))() or box: pass",
    "if [box.append(row) for row in rows] and not box: pass",
    'if f"{box.append(1)}" and box: pass',
  ])("is left alone in the test it is changed in, %s", async (test) => {
    const source = `
def check(flag, rows):
    box = []
    ${test}
`;
    expect(await settled(source)).toBeNull();
  });
});

describe("a container a statement writes into", () => {
  it.each([
    ["{}", 'box["a"] = 1'],
    ["{}", 'box["a"], total = 1, 2'],
    ["{}", '[box["a"], total] = rows'],
    ["{}", '(total, (box["a"], other)) = rows'],
    ["{}", '*box["a"], total = rows'],
    ["{}", 'for box["a"] in rows:\n    pass'],
    ["{}", 'for total, box["a"] in rows:\n    pass'],
    ["{}", '[0 for box["a"] in rows]'],
    ["{}", 'with use() as box["a"]:\n    pass'],
    ["{}", 'with use() as (box["a"], total):\n    pass'],
    ["{}", 'total = box["a"] = 1'],
    ["{}", 'box["a"]: int = 1'],
    ["{}", 'box["a"] += 1'],
    ["{}", 'box |= {"a": 1}'],
    ["[]", "box += [1]"],
    ["[]", "box[0:0] = [1]"],
    ["[]", "box[:], total = [1], 2"],
    ["[1]", "box *= 0"],
    ["[1]", "del box[0]"],
    ["[1]", "del box[:]"],
    ["[1]", "del (rows, box[0])"],
    ["{}", "for box.a in rows:\n    pass"],
    ["{}", 'while rows:\n    box["a"] = 1'],
    ["{}", 'try:\n    box["a"] = 1\nfinally:\n    pass'],
    ["{}", 'try:\n    box["a"] = 1\nexcept KeyError:\n    pass'],
    ["{}", 'with use():\n    box["a"] = 1'],
    ["{}", 'async for box["a"] in rows:\n    pass'],
    ["{}", 'match rows:\n    case 1:\n        box["a"] = 1'],
  ])("is left alone when it starts as %s, after %s", async (start, written) => {
    const source = `
async def check(flag, rows):
    box = ${start}
    total = 0
    if flag:
        ${indented(written, 2)}
    if box:
        pass
`;
    expect(await settled(source)).toBeNull();
  });
});

describe("a container changed through another name", () => {
  const check = (body: string) => `
def same(one):
    return one

def first(every):
    return every[0]

def either(one, other):
    if other:
        return one
    return other

def rebound(one):
    one = one or {}
    return one

def wrapped(one):
    return {"b": one}

def nested(one):
    return lambda: one

def bracketed(one):
    return (one)

def given(one, kept):
    kept["b"] = one

async def check(flag, rows):
    box = {}
    if flag:
        ${indented(body, 2)}
        kept.update(a=1)
    if box:
        pass
`;

  it.each([
    "kept = box",
    "kept = [box][0]",
    'kept = {"b": box}["b"]',
    "kept = (box, 1)[0]",
    "kept = ([box] + rows)[0]",
    "every = [box] + rows\nkept = every[0]",
    "every = [box] * 2\nkept = every[0]",
    "every = [*[box]]\nkept = every[0]",
    'every = {**{"b": box}}\nkept = every["b"]',
    'every = {"a": 1} | {"b": box}\nkept = every["b"]',
    "every = {flag: box}\nkept = every[flag]",
    "every = dict(b=box)\nkept = every.b",
    "every = []\nevery += [box]\nkept = every[0]",
    "every = []\nevery.append(box)\nkept = every[0]",
    "every = []\nevery[0:0] = [box]\nkept = every[0]",
    'every = {}\nevery["b"] = box\nkept = every["b"]',
    'every = {}\nevery["b"], other = box, 1\nkept = every["b"]',
    "every = [box]\nkept = every.pop()",
    "every = [box]\nkept = every[-1:][0]",
    "every = [box]\nkept, = every",
    "every = [box]\n[kept] = every",
    "every = [box]\nkept, *other = every",
    "every = [box]\n*other, kept = every",
    "every = [box]\n(kept, other), total = [every, 1]",
    "kept, other = box, 1",
    "kept, other = [box, 1]",
    "kept = other = box",
    "kept: object = box",
    "kept = rows\nkept = box",
    "kept = box\nkept = kept",
    "kept = rows\nif rows:\n    kept = box",
    "if rows:\n    kept = box",
    "kept = box or rows",
    "kept = rows or box",
    "kept = rows and box",
    "kept = box if rows else rows",
    "kept = rows if rows else box",
    "kept = (box)",
    "kept = await use(box)",
    "kept = use(box)",
    "kept = (other := box)",
    "kept = (yield box)",
    "kept = [one for one in [box]][0]",
    "kept = [one for row in rows for one in [box]][0]",
    "kept = next(one for one in [box])",
    "kept = {1: one for one in [box]}[1]",
    "kept = (lambda: box)()",
    "kept = (lambda one: one)(box)",
    "kept = (lambda one=box: one)()",
    "kept = [lambda: box][0]()",
    "if kept := box:\n    pass",
    "use(kept := box)",
    "while kept := box:\n    break",
    "use[kept := box]",
    "for kept in [box]:\n    pass",
    "for kept in (box, rows):\n    pass",
    "for kept in box, rows:\n    pass",
    "for kept, other in [(box, 1)]:\n    pass",
    'for other, kept in {"b": box}.items():\n    pass',
    "with use(box) as kept:\n    pass",
    "with box as kept:\n    pass",
    "global kept\nkept = box",
    "def give():\n    return box\nkept = give()",
    "def give(one=box):\n    return one\nkept = give()",
    "def give(one):\n    return one\nkept = give(box)",
    "class Kept:\n    one = box\nkept = Kept.one",
    "kept = same(box)",
    "kept = same(one=box)",
    "kept = bracketed(box)",
    "kept = first([box])",
    "kept = either(box, rows)",
    "kept = rebound(box)",
    'kept = wrapped(box)["b"]',
    "kept = nested(box)()",
    'every = {}\ngiven(box, every)\nkept = every["b"]',
    "if rows:\n    kept = same(box)",
    "match box:\n    case kept:\n        pass",
    "match [box]:\n    case [kept]:\n        pass",
    "try:\n    kept = box\nfinally:\n    pass",
    "try:\n    kept = box\nexcept ValueError:\n    pass",
    "rows.kept = box\nkept = rows.kept",
    'rows["kept"] = box\nkept = rows["kept"]',
    "rows.kept, other = box, 1\nkept = rows.kept",
    "rows[0] = kept = box",
    "kept = box.setdefault\nkept = kept.__self__",
    "kept = rows == box",
    "kept = box == rows",
    "kept = box != rows",
    "kept = box < rows",
    "kept = box in rows",
    "kept = box is rows == box",
    "kept = rows[box]",
    "kept = rows @ box",
    "kept = -box",
  ])("made by %s is left alone", async (made) => {
    expect(await settled(check(made))).toBeNull();
  });

  it.each([
    ["kept = box", 'box["a"] = 1', "kept.clear()"],
    ["rows.append(box)", 'box["a"] = 1', "use()"],
    ["run = lambda: box.clear()", 'box["a"] = 1', "run()"],
    ["use(box)", 'box["a"] = 1', "use()"],
  ])(
    "is left alone once %s made it, after %s and %s",
    async (made, write, change) => {
      const source = `
def check(flag, rows):
    box = {}
    ${made}
    ${write}
    if flag:
        ${change}
    if box:
        pass
`;
      expect(await settled(source)).toBeNull();
    },
  );

  it.each([
    ["a function", "def run():\n    box.append(1)"],
    ["a lambda", "run = lambda: box.append(1)"],
    ["a generator", "run = (box.append(row) for row in rows)"],
    ["a class", "class Kept:\n    def run(self):\n        box.append(1)"],
    ["a decorated function", "@use\ndef run():\n    box.append(1)"],
    ["a function that returns it", "def run():\n    return box"],
    [
      "a function inside another",
      "def run():\n    def inner():\n        use(box)\n    return inner",
    ],
  ])("is left alone when %s written before it uses it", async (_, before) => {
    const source = `
def check(flag, rows):
    ${indented(before, 1)}
    box = []
    use()
    if box:
        pass
`;
    expect(await settled(source)).toBeNull();
  });

  it("is left alone when a loop it is in leaves a function that uses it", async () => {
    const source = `
def check(flag, rows):
    for row in rows:
        box = []
        use()
        if box:
            pass
        def run():
            box.append(1)
        rows.append(run)
`;
    expect(await settled(source)).toBeNull();
  });

  it.each([
    "try:\n    return box\nfinally:\n    box.append(1)",
    "try:\n    return box\nfinally:\n    fill(box)",
    "try:\n    if flag:\n        return box\nfinally:\n    for row in rows:\n        box.append(row)\nreturn box",
    "REGISTRY.append(box)\nreturn box",
    "run = lambda: box\nreturn box",
    "return box if REGISTRY.append(box) else box",
    "return box.append(1) or box",
    "return [box.append(1), box][1]",
    "fill(box)\nreturn box",
    "if flag:\n    fill(box)\n    return box\nreturn box",
  ])("is left alone when the helper that returns it runs %s", async (body) => {
    const source = `
def fill(one):
    one.append(1)

def load(flag, rows):
    box = []
    ${indented(body, 1)}

def check(flag, rows):
    order = load(flag, rows)
    if order:
        pass
`;
    expect(await settled(source)).toBeNull();
  });
});

describe("a container nothing can have changed", () => {
  it.each([
    "total = 1",
    "use(flag)",
    "flag and total",
    "for row in rows:\n    pass",
    "first, second = 1, 2",
    "assert flag",
    "if flag:\n    raise flag",
    "[row for row in rows]",
    "with use():\n    pass",
    "if box:\n    pass",
    "if not box:\n    use(flag)",
    "if box and flag:\n    use(flag)",
    "if flag:\n    pass\nelif (flag or box):\n    pass",
    "while box:\n    use(flag)",
    "assert box",
    "assert box, flag",
    "kept = 1 if box else 2",
    "kept = 1 if box and flag else 2",
    "kept = not box",
    "kept = box is None",
    "kept = box is not None",
    "kept = flag in box",
    "kept = flag not in box",
    "kept = box == []",
    "kept = {} != box",
    'kept = box == "a"',
    "kept = box == None",
    "kept = [row for row in rows if box]",
    'kept = box["a"]',
    "kept = box[0]",
    "kept = box[1:]",
    'kept = box["a"]["b"]',
    'kept = box["a"].append(1)',
    "kept = (box)[0]",
    "for row in box:\n    use(row)",
    "kept = [row for row in box]",
    "kept = sum(row for row in box)",
    "kept = {**box}",
    "kept = [*box]",
    "use(*box)",
    'kept = f"{box}"',
    'kept = f"{box!r:>10}"',
    "read(box)",
    "kept = read(box)",
    "kept = read(one=box)",
    "kept = await aread(box)",
    "if flag:\n    return box",
    "if flag:\n    return read(box)",
    "if flag:\n    return box or rows",
    "if flag:\n    return flag, box[0]",
    "def run(other):\n    return other",
  ])("still settles after %s", async (lines) => {
    const check = (start: string) => `
def read(one):
    if not one:
        return None
    return one[0]

async def aread(one):
    return one[0]

async def check(flag, rows):
    box = ${start}
    total = 0
    ${indented(lines, 1)}
    if box:
        pass
`;
    expect(await settled(check("[1]"))).toMatchObject({
      truth: true,
      every: "truthy",
    });
    expect(await settled(check('{"a": 1}'))).toMatchObject({
      truth: true,
      every: "truthy",
    });
  });

  it.each([
    "order.clear()",
    "order.update(a=1)",
    'order["a"] = 1',
    "save(order)",
    "kept = order",
    "first, second = save(order)",
    "def run():\n    order.clear()",
    "rows[0] = order",
    "try:\n    save(order)\nexcept ValueError:\n    pass",
  ])("settles a guard above %s", async (after) => {
    const source = `
def load(row):
    if row is None:
        return {"id": None}
    return {"id": row.id}

def check(row, rows):
    order = load(row)
    if not order:
        return None
    ${indented(after, 1)}
    return order
`;
    expect(await settled(source)).toMatchObject({
      truth: false,
      every: "truthy",
    });
  });

  it.each([
    ["def load():\n    box = [1]\n    return box"],
    ["def load():\n    box = [1]\n    return box or []"],
    ["def load():\n    return [1]"],
    ["def load():\n    with lock():\n        return [1]\n    return [2]"],
    ["def load():\n    try:\n        return [1]\n    finally:\n        use()"],
    ["def give():\n    return [1]\n\ndef load():\n    return give()"],
  ])("settles what %s gives back", async (helper) => {
    const source = `
${helper}

def check():
    order = load()
    if order:
        pass
`;
    expect(await settled(source)).toMatchObject({
      truth: true,
      every: "truthy",
    });
  });
});

describe("a value that isn't a container", () => {
  it.each([
    ["None", "falsy"],
    ["0", "falsy"],
    ['""', "falsy"],
    ['"a"', "truthy"],
    ["1", "truthy"],
  ])("settles when it is %s, whatever has it", async (start, every) => {
    const source = `
def check(flag, rows):
    found = ${start}
    use(found)
    rows.append(found)
    kept, other = found, 1
    run = lambda: found
    if found:
        pass
`;
    expect(await settled(source)).toMatchObject({ every });
  });
});
