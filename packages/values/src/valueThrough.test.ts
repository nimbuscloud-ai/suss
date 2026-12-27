import { describe, expect, it } from "vitest";

import { type CallInto, Evaluator } from "./engine.js";
import { BY_NAME_ONLY } from "./language.js";
import {
  array,
  assign,
  attempt,
  branch,
  call,
  cond,
  declare,
  element,
  expr,
  fieldsInOrder,
  fn,
  lit,
  member,
  module,
  name,
  op,
  record,
  ret,
  type TestNode,
  takenApart,
  template,
  testLowering,
} from "./testLowering.js";
import { constant, literalOf, piecesOf } from "./value.js";

import type { Parameter } from "./language.js";

const positioned = (
  text: string,
  position: number,
  fallback: TestNode | null = null,
): Parameter<TestNode> => ({ name: text, default: fallback, position });

function through(
  target: TestNode,
  calls: readonly CallInto<TestNode>[],
  open?: TestNode,
) {
  const evaluator = new Evaluator(testLowering);
  const found = evaluator.valueThrough(
    target,
    calls,
    open === undefined ? {} : { open },
  );
  return {
    text: literalOf(found.value),
    pieces: piecesOf(found.value),
    readsOpen: found.readsOpen,
  };
}

/** `function setting(service, key) { return read(`${service}_${key}`) }` */
function twoParameters() {
  const target = template(name("service"), "_", name("key"));
  const setting = fn(
    [positioned("service", 0), positioned("key", 1)],
    [ret(target)],
  );
  return { target, setting };
}

describe("a value through a chain of calls", () => {
  it("fills every parameter from the one call", () => {
    const { target, setting } = twoParameters();
    const orders = call(null, "setting", [lit("ORDERS"), lit("HOST")]);
    const users = call(null, "setting", [lit("USERS"), lit("PORT")]);
    module([expr(setting), expr(orders), expr(users)]);

    expect(through(target, [{ call: orders, runs: setting }]).text).toBe(
      "ORDERS_HOST",
    );
    expect(through(target, [{ call: users, runs: setting }]).text).toBe(
      "USERS_PORT",
    );
  });

  it("fills the parameter of a method that a subscript runs with the key", () => {
    const target = template("APP_", name("key"));
    const subscript = fn([positioned("key", 0)], [ret(target)]);
    const read = element(name("Config"), lit("PORT"));
    module([expr(subscript), expr(read)]);

    expect(through(target, [{ call: read, runs: subscript }]).text).toBe(
      "APP_PORT",
    );
  });

  it("doesn't run what comes before a call that passes literals only", () => {
    const { target, setting } = twoParameters();
    const orders = call(null, "setting", [lit("ORDERS"), lit("HOST")]);
    const before = ["one", "two", "three"].map((step) =>
      declare({ [step]: call(null, "prepare", [lit(step)]) }),
    );
    module([expr(setting), ...before, expr(orders)]);
    const evaluator = new Evaluator(testLowering, { statementBudget: 2 });

    const { value } = evaluator.valueThrough(target, [
      { call: orders, runs: setting },
    ]);

    expect(literalOf(value)).toBe("ORDERS_HOST");
  });

  it("reads each call's arguments with the next call's values", () => {
    const { target, setting } = twoParameters();
    const forwards = call(null, "setting", [lit("APP"), name("which")]);
    const middle = fn([positioned("which", 0)], [ret(forwards)]);
    const outer = call(null, "middle", [lit("REGION")]);
    module([expr(setting), expr(middle), expr(outer)]);

    expect(
      through(target, [
        { call: forwards, runs: setting },
        { call: outer, runs: middle },
      ]).text,
    ).toBe("APP_REGION");
  });

  it("says a value reads the open function's parameter, and that one through an unrelated parameter doesn't", () => {
    const { target, setting } = twoParameters();
    const forwards = call(null, "setting", [lit("APP"), name("which")]);
    const settled = call(null, "setting", [lit("APP"), lit("REGION")]);
    const middle = fn(
      [positioned("which", 0), positioned("unused", 1)],
      [declare({ copy: name("unused") }), expr(settled), ret(forwards)],
    );
    module([expr(setting), expr(middle)]);

    const open = through(target, [{ call: forwards, runs: setting }], middle);
    expect(open.readsOpen).toBe(true);
    expect(open.text).toBeNull();

    const done = through(target, [{ call: settled, runs: setting }], middle);
    expect(done).toMatchObject({ readsOpen: false, text: "APP_REGION" });
  });

  it("says so for the function the expression is written in, before any call is known", () => {
    const { target, setting } = twoParameters();
    module([expr(setting)]);

    expect(through(target, [], setting).readsOpen).toBe(true);
  });

  it("fills a name that a closure captures", () => {
    const target = template("APP_", name("key"));
    const closure = fn([], [ret(target)]);
    const setting = fn([positioned("key", 0)], [ret(closure)]);
    const passed = call(null, "setting", [lit("REGION")]);
    module([expr(setting), expr(passed)]);

    expect(through(target, [{ call: passed, runs: setting }]).text).toBe(
      "APP_REGION",
    );
  });

  it("reads a parameter that is written again after the write", () => {
    const target = name("key");
    const setting = fn(
      [positioned("key", 0)],
      [assign(name("key"), template("APP_", name("key"))), ret(target)],
    );
    const passed = call(null, "setting", [lit("REGION")]);
    module([expr(setting), expr(passed)]);

    expect(through(target, [{ call: passed, runs: setting }]).text).toBe(
      "APP_REGION",
    );
  });

  it("takes a default the call leaves out, and leaves a hole where the argument is unread", () => {
    const target = name("key");
    const setting = fn([positioned("key", 0, lit("REGION"))], [ret(target)]);
    const bare = call(null, "setting", []);
    module([expr(setting), expr(bare)]);

    expect(through(target, [{ call: bare, runs: setting }]).text).toBe(
      "REGION",
    );
    expect(
      through(target, [{ call: bare, runs: setting, argumentsMoved: true }])
        .pieces,
    ).toEqual([{ kind: "hole", name: "key", range: "one" }]);
  });

  it("takes every default when a bare name runs the function", () => {
    const target = name("key");
    const setting = fn([positioned("key", 0, lit("REGION"))], [ret(target)]);
    const bare = name("setting");
    module([expr(setting), expr(bare)]);

    expect(through(target, [{ call: bare, runs: setting }]).text).toBe(
      "REGION",
    );
  });

  it("reads each function's receiver as the instance that its own call has", () => {
    const evaluator = new Evaluator({
      ...testLowering,
      writtenTo: (node, site) =>
        node.shape.kind === "name" && node.shape.text === "prefix"
          ? lit(site ?? "")
          : testLowering.writtenTo(node),
    });
    const target = template(name("prefix"), name("key"));
    const setting = fn([positioned("key", 0)], [ret(target)]);
    const forwards = call(null, "setting", [name("prefix")]);
    const middle = fn([], [ret(forwards)]);
    const outer = call(null, "middle", []);
    module([expr(setting), expr(middle), expr(outer)]);
    const textThrough = (inner?: string, around?: string) =>
      literalOf(
        evaluator.valueThrough(target, [
          { call: forwards, runs: setting, ...(inner ? { site: inner } : {}) },
          { call: outer, runs: middle, ...(around ? { site: around } : {}) },
        ]).value,
      );

    expect(textThrough("INNER_", "OUTER")).toBe("INNER_OUTER");
    expect(textThrough("INNER_")).toBe("INNER_");
    expect(textThrough(undefined, "OUTER")).toBe("OUTER");
  });

  describe("a function that takes any number of arguments", () => {
    const list = (position: number): Parameter<TestNode> => ({
      ...positioned("args", position),
      rest: "byPosition",
    });
    const options: Parameter<TestNode> = {
      ...positioned("options", BY_NAME_ONLY),
      rest: "byName",
    };
    const entry = (of: string, key: string | number) =>
      element(name(of), lit(key));

    /** What `target` is in a function that this one call runs. */
    function atOneCall(
      target: TestNode,
      parameters: Parameter<TestNode>[],
      passed: TestNode,
      before: TestNode[] = [],
      extra: { namesArriveTogether?: true } = {},
    ) {
      const setting = fn(parameters, [...before, ret(target)], extra);
      module([expr(setting), expr(passed)]);
      return through(target, [{ call: passed, runs: setting }]).text;
    }

    it("reads an argument by its place among the ones that are left", () => {
      const passed = () =>
        call(null, "read", [lit("APP"), lit("HOST"), lit("PORT")]);
      const service = positioned("service", 0);

      expect(atOneCall(entry("args", 1), [service, list(1)], passed())).toBe(
        "PORT",
      );
      expect(
        atOneCall(name("last"), [list(0), positioned("last", -1)], passed()),
      ).toBe("PORT");
      expect(
        atOneCall(
          entry("args", 1),
          [list(0), positioned("last", -1)],
          passed(),
        ),
      ).toBe("HOST");
    });

    it("reads one passed by name, unless another parameter takes that name", () => {
      const passed = () =>
        call(null, "read", [
          { named: "key", node: lit("HOST") },
          { named: "service", node: lit("APP") },
        ]);
      const service = positioned("service", BY_NAME_ONLY);

      expect(
        atOneCall(entry("options", "key"), [service, options], passed()),
      ).toBe("HOST");
      expect(
        atOneCall(entry("options", "service"), [service, options], passed()),
      ).toBeNull();
    });

    it("gives a name to the record when the parameter takes no names", () => {
      const passed = () =>
        call(null, "read", [{ named: "key", node: lit("HOST") }]);
      const key: Parameter<TestNode> = {
        ...positioned("key", 0, lit("PORT")),
        byPositionOnly: true,
      };

      expect(atOneCall(name("key"), [key, options], passed())).toBe("PORT");
      expect(atOneCall(entry("options", "key"), [key, options], passed())).toBe(
        "HOST",
      );
    });

    it("sees what the function writes to them before the read", () => {
      const passed = call(null, "read", [lit("HOST"), lit("PORT")]);
      const written = assign(entry("args", 0), lit("REGION"));

      expect(atOneCall(entry("args", 0), [list(0)], passed, [written])).toBe(
        "REGION",
      );
    });

    it("sees a write through another name, and one a function it calls makes", () => {
      const passed = () => call(null, "read", [lit("HOST"), lit("PORT")]);
      const push = (onto: string) =>
        expr(call(name(onto), "push", [lit("REGION")]));
      const change = fn(["given"], [push("given")]);

      expect(
        atOneCall(entry("args", 2), [list(0)], passed(), [
          declare({ all: name("args") }),
          push("all"),
        ]),
      ).toBe("REGION");
      expect(
        atOneCall(entry("args", 2), [list(0)], passed(), [
          expr(call(null, "change", [name("args")], { calls: change })),
        ]),
      ).toBe("REGION");
    });

    it("doesn't keep an entry that code it can't read may have changed", () => {
      const passed = () => call(null, "read", [lit("HOST")]);

      expect(
        atOneCall(entry("args", 0), [list(0)], passed(), [
          expr(call(null, "unread", [name("args")])),
        ]),
      ).toBeNull();
    });

    it("takes the list and what is in it apart", () => {
      const passed = call(null, "read", [
        lit("APP"),
        record({ key: lit("HOST") }),
      ]);
      const key = takenApart("key", name("args"), ["1", "key"]);

      expect(atOneCall(name("key"), [list(0)], passed, [key])).toBe("HOST");
    });

    it("gets one record of what is passed by name when it takes no names", () => {
      const passed = call(null, "read", [
        lit("APP"),
        { named: "key", node: lit("HOST") },
      ]);

      expect(
        atOneCall(
          entry("settings", "key"),
          [positioned("service", 0), positioned("settings", 1)],
          passed,
          [],
          { namesArriveTogether: true },
        ),
      ).toBe("HOST");
    });

    it("passes all of them on to the next function", () => {
      const target = template(name("service"), "_", name("key"));
      const read = fn(
        [positioned("service", 0), positioned("key", 1, lit("NONE"))],
        [ret(target)],
      );
      const forwards = call(null, "read", [{ spread: name("args") }], {
        spreadsNames: [name("options")],
      });
      const middle = fn([list(0), options], [ret(forwards)]);
      const outer = call(null, "middle", [
        lit("APP"),
        { named: "key", node: lit("HOST") },
      ]);
      module([expr(read), expr(middle), expr(outer)]);

      expect(
        through(target, [
          { call: forwards, runs: read },
          { call: outer, runs: middle },
        ]).text,
      ).toBe("APP_HOST");
    });

    it("takes no default when the call passes something that nothing reads", () => {
      const key = positioned("key", 0, lit("HOST"));
      const unreadList = call(null, "read", [{ spread: name("unread") }]);
      const unreadNames = call(null, "read", [], {
        spreadsNames: [name("unread")],
      });

      expect(atOneCall(name("key"), [key], unreadList)).toBeNull();
      expect(atOneCall(name("key"), [key], unreadNames)).toBeNull();
    });

    it("takes no default for a name that a spread object may have", () => {
      const service = positioned("service", BY_NAME_ONLY, lit("NONE"));
      const key = positioned("key", BY_NAME_ONLY, lit("PORT"));
      const passed = () =>
        call(null, "read", [], {
          spreadsNames: [
            fieldsInOrder({ spread: name("unread") }, ["service", lit("APP")]),
          ],
        });

      expect(atOneCall(name("service"), [service, key], passed())).toBe("APP");
      expect(atOneCall(name("key"), [service, key], passed())).toBeNull();
      expect(
        atOneCall(entry("options", "key"), [service, options], passed()),
      ).toBeNull();
    });

    it("doesn't place the arguments after an entry that a list may not have", () => {
      const parameters = [positioned("service", 0), positioned("key", 1)];
      const passedWith = (target: TestNode) => {
        const setting = fn(parameters, [ret(target)]);
        const passed = call(null, "read", [
          { spread: name("given") },
          lit("HOST"),
        ]);
        module([
          expr(setting),
          declare({ given: array(lit("APP")) }),
          branch(
            name("unread"),
            [expr(call(name("given"), "push", [lit("EXTRA")]))],
            [],
          ),
          expr(passed),
        ]);
        return through(target, [{ call: passed, runs: setting }]).text;
      };

      expect(passedWith(name("service"))).toBe("APP");
      expect(passedWith(name("key"))).toBeNull();
    });

    it("leaves the last parameter alone when nothing is passed by name", () => {
      const passed = call(null, "read", [lit("APP")]);

      expect(
        atOneCall(
          name("settings"),
          [positioned("service", 0), positioned("settings", 1, lit("NONE"))],
          passed,
          [],
          { namesArriveTogether: true },
        ),
      ).toBe("NONE");
    });
  });

  it("fills nothing when the form of the call doesn't say what it passes", () => {
    const target = name("other");
    const add = fn(["other"], [ret(target)]);
    const sum = op("+", name("total"), lit("HOST"));
    module([expr(add), expr(sum)]);

    expect(through(target, [{ call: sum, runs: add }]).text).toBeNull();
  });

  it("says that a field an object doesn't have is undefined", () => {
    const target = name("found");
    module([
      declare({ options: record({ service: lit("APP") }) }),
      takenApart("found", name("options"), ["key"]),
      expr(target),
    ]);
    const { value } = new Evaluator(testLowering).valueThrough(target, []);

    expect(value).toEqual(constant(undefined));
  });

  it("lists the functions an expression is written in, innermost first", () => {
    const target = name("key");
    const inner = fn(["other"], [ret(target)]);
    const outer = fn(["key"], [ret(inner)]);
    const outside = lit("HOST");
    module([expr(outer), expr(outside)]);
    const evaluator = new Evaluator(testLowering);

    expect(evaluator.functionsAround(target)).toEqual([inner, outer]);
    expect(evaluator.functionsAround(outside)).toEqual([]);
  });

  it("leaves the parameters of a function further out unread, and doesn't count them", () => {
    const target = name("key", lit("OTHER"));
    const inner = fn(["other"], [ret(target)]);
    const outer = fn(["key"], [ret(inner)]);
    module([expr(outer)]);
    const evaluator = new Evaluator(testLowering);

    const alone = evaluator.valueThrough(target, [], { open: inner });
    expect(literalOf(alone.value)).toBe("OTHER");
    const withOuter = evaluator.valueThrough(target, [], {
      open: inner,
      around: [outer],
    });
    expect(literalOf(withOuter.value)).toBeNull();
    expect(withOuter.readsOpen).toBe(false);
    expect(evaluator.valueThrough(target, [], { open: outer }).readsOpen).toBe(
      true,
    );
  });

  it("counts only a value that uses the open parameter as reading it", () => {
    const target = name("found");
    const setting = fn(
      ["key"],
      [
        declare({ found: lit("HOST") }),
        expr(call(null, "log", [name("key")])),
        branch(name("unread"), [expr(lit(1))], [expr(lit(2))]),
        ret(target),
      ],
    );
    module([expr(setting)]);

    expect(through(target, [], setting)).toMatchObject({
      text: "HOST",
      readsOpen: false,
    });
  });

  describe("whether an unread value needs the open function's caller", () => {
    /** `function setting(key) { ...body; <target> }`, where the target's value is unread either way. */
    const needsCaller = (body: readonly TestNode[], target: TestNode) => {
      const setting = fn([positioned("key", 0)], [...body, ret(target)]);
      module([expr(setting)]);
      const { text, readsOpen } = through(target, [], setting);
      expect(text).toBeNull();
      return readsOpen;
    };
    const unread = () => call(null, "compute", []);
    const key = () => name("key");

    it.each<[string, TestNode[], TestNode]>([
      ["a copy of it", [declare({ copy: key() })], name("copy")],
      [
        "text made with it",
        [declare({ copy: template("APP_", key()) })],
        name("copy"),
      ],
      [
        "a value that one branch takes from it",
        [
          declare({ found: lit("HOST") }),
          branch(unread(), [assign(name("found"), key())], []),
        ],
        name("found"),
      ],
      [
        "a field that has it",
        [declare({ options: record({ name: key(), other: unread() }) })],
        member(name("options"), "name"),
      ],
      [
        "a field written later",
        [
          declare({ options: record({ name: unread() }) }),
          assign(member(name("options"), "name"), key()),
        ],
        member(name("options"), "name"),
      ],
      [
        "a field of an object that is spread from it",
        [declare({ options: record([{ spread: key() }]) })],
        member(name("options"), "name"),
      ],
      [
        "a part taken out of it",
        [takenApart("found", key(), ["name"])],
        name("found"),
      ],
      [
        "the entry of a table under it",
        [declare({ table: record({ a: lit("HOST") }) })],
        element(name("table"), key()),
      ],
      ["the result of an unread method on it", [], call(key(), "read", [])],
      [
        "the result of an unread function that gets an object with it",
        [],
        call(null, "compute", [record({ name: key() })]),
      ],
      ["an unread operator on it", [], op("unknown", key())],
      ["one of two texts that it picks", [], cond(key(), lit("A"), lit("B"))],
      [
        "a name written under a condition on it",
        [
          declare({ found: lit("HOST") }),
          branch(key(), [assign(name("found"), lit("PORT"))], []),
        ],
        name("found"),
      ],
      [
        "a field written under a condition on it",
        [
          declare({ options: record({ name: lit("HOST") }) }),
          branch(
            key(),
            [assign(member(name("options"), "name"), lit("PORT"))],
            [],
          ),
        ],
        member(name("options"), "name"),
      ],
    ])("does for %s", (_, body, target) => {
      expect(needsCaller(body, target)).toBe(true);
    });

    it.each<[string, TestNode[], TestNode]>([
      [
        "a condition before it that writes something else",
        [
          declare({ found: unread(), other: lit("HOST") }),
          branch(key(), [assign(name("other"), lit("PORT"))], []),
        ],
        name("found"),
      ],
      [
        "a condition before it that ends the function",
        [declare({ found: unread() }), branch(key(), [ret(lit("NONE"))], [])],
        name("found"),
      ],
      [
        "text that a statement before it makes",
        [declare({ copy: template("APP_", key()), found: unread() })],
        name("found"),
      ],
      [
        "another field of the object",
        [
          declare({
            options: record({ name: unread(), id: template("a", key()) }),
          }),
        ],
        member(name("options"), "name"),
      ],
    ])("doesn't for %s", (_, body, target) => {
      expect(needsCaller(body, target)).toBe(false);
    });

    const LIMIT = [positioned("name", 0), positioned("max", 1)];
    const passedOn = (
      args: Parameters<typeof call>[2],
      target: TestNode,
      parameters = LIMIT,
    ) => {
      const limit = fn(parameters, [ret(target)]);
      const calls = call(null, "limit", args);
      const outer = fn([positioned("key", 0)], [expr(calls)]);
      module([expr(limit), expr(outer)]);
      const { text, readsOpen } = through(
        target,
        [{ call: calls, runs: limit }],
        outer,
      );
      expect(text).toBeNull();
      return readsOpen;
    };
    const computed = () => call(null, "compute", [name("name")]);
    const max = () => template("a", key());

    it("does for what a function returns when a condition on it picks the return", () => {
      const pick = fn(
        ["which"],
        [
          branch(name("which"), [ret(lit("HOST"))], []),
          ret(call(null, "compute", [])),
        ],
      );
      module([expr(pick)]);
      const picked = (argument: TestNode) =>
        call(null, "pick", [argument], { calls: pick });

      expect(needsCaller([], picked(key()))).toBe(true);
      expect(needsCaller([], picked(unread()))).toBe(false);
    });

    it("does in a cleanup for a name written before a return, when a condition on it picks the return", () => {
      const inCleanup = (condition: TestNode) => {
        const target = name("found");
        const returnsEarly = [
          assign(name("found"), lit("PORT")),
          ret(lit("NONE")),
        ];
        const setting = fn(
          [positioned("key", 0)],
          [
            declare({ found: lit("HOST") }),
            attempt([branch(condition, returnsEarly, [])], [expr(target)]),
          ],
        );
        module([expr(setting)]);
        const { text, readsOpen } = through(target, [], setting);
        expect(text).toBeNull();
        return readsOpen;
      };

      expect(inCleanup(key())).toBe(true);
      expect(inCleanup(unread())).toBe(false);
    });

    it("goes by the one argument that the value uses", () => {
      expect(passedOn([lit("ORDERS"), max()], computed())).toBe(false);
      expect(passedOn([key(), lit("5")], computed())).toBe(true);
      expect(passedOn([key(), lit("5")], name("name"))).toBe(true);
    });

    it("goes by the one field of an argument that the value uses", () => {
      const options = record({ name: unread(), max: max() });
      const named = [positioned("options", 0)];
      const field = (text: string) => member(name("options"), text);

      expect(passedOn([options], field("name"), named)).toBe(false);
      expect(passedOn([options], field("max"), named)).toBe(true);
    });

    it("counts a spread for the parameters that it may fill, and for no other", () => {
      const spread = [lit("ORDERS"), { spread: key() }];

      expect(passedOn(spread, computed())).toBe(false);
      expect(passedOn(spread, name("max"))).toBe(true);
    });
  });

  describe("a name with a write that the run may have missed", () => {
    const anyCaller = new Evaluator({
      ...testLowering,
      isTakenFromCaller: (node) =>
        node.shape.kind === "name" && node.writtenTo !== undefined,
    });

    /** A read of `key` that `written` may be behind, as well as what a caller passes. */
    function readAfterAnother(written: TestNode) {
      const at = name("key");
      const target = name("key", written);
      target.behind = { writes: [name("key")], parameter: at };
      return { target, parameters: [{ ...positioned("key", 0), at }] };
    }

    it("doesn't get what another call passes", () => {
      const { target, parameters } = readAfterAnother(lit("PORT"));
      const setting = fn(parameters, [ret(target)]);
      const passed = call(null, "setting", [lit("REGION")]);
      module([expr(setting), expr(passed)]);

      const { value } = anyCaller.valueThrough(target, [
        { call: passed, runs: setting },
      ]);
      expect(piecesOf(value)).toEqual([
        { kind: "hole", name: "key", range: "one" },
      ]);
    });

    it("doesn't get it in a closure either", () => {
      const { target, parameters } = readAfterAnother(lit("PORT"));
      const closure = fn([], [ret(target)]);
      const setting = fn(parameters, [ret(closure)]);
      const passed = call(null, "setting", [lit("REGION")]);
      module([expr(setting), expr(passed)]);

      const { value } = anyCaller.valueThrough(target, [
        { call: passed, runs: setting },
      ]);
      expect(literalOf(value)).toBeNull();
    });

    it("doesn't take a field off what another call passes", () => {
      const { target, parameters } = readAfterAnother(
        record({ url: lit("/other") }),
      );
      const field = member(target, "url");
      field.writtenTo = lit("/other");
      const setting = fn(parameters, [ret(field)]);
      const passed = call(null, "setting", [record({ url: lit("/mine") })]);
      module([expr(setting), expr(passed)]);

      const { value } = anyCaller.valueThrough(field, [
        { call: passed, runs: setting },
      ]);
      expect(literalOf(value)).toBeNull();
    });

    it("gets the one value that the lowering has when no call passes it", () => {
      const { target, parameters } = readAfterAnother(lit("PORT"));
      const setting = fn(parameters, [ret(target)]);
      const passed = call(null, "setting", [lit("REGION")]);
      module([expr(setting), expr(passed)]);

      expect(through(target, [{ call: passed, runs: setting }]).text).toBe(
        "PORT",
      );
    });

    it("needs the open function when that one passes it", () => {
      const { target, parameters } = readAfterAnother(lit("PORT"));
      const setting = fn(parameters, [ret(target)]);
      const forwards = call(null, "setting", [name("which")]);
      const settled = call(null, "setting", [lit("REGION")]);
      const middle = fn(
        [positioned("which", 0)],
        [expr(settled), ret(forwards)],
      );
      module([expr(setting), expr(middle)]);

      const readsOpen = (from: TestNode) =>
        anyCaller.valueThrough(target, [{ call: from, runs: setting }], {
          open: middle,
        }).readsOpen;
      expect(readsOpen(forwards)).toBe(true);
      expect(readsOpen(settled)).toBe(false);
    });
  });

  it("keeps nothing of one chain for the next read", () => {
    const { target, setting } = twoParameters();
    const orders = call(null, "setting", [lit("ORDERS"), lit("HOST")]);
    module([expr(setting), expr(orders)]);
    const evaluator = new Evaluator(testLowering);

    evaluator.valueThrough(target, [{ call: orders, runs: setting }]);
    expect(literalOf(evaluator.evaluate(target))).toBeNull();
  });
});
