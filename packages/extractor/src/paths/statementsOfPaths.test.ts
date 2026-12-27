import { describe, expect, it } from "vitest";

import {
  arm,
  attempt,
  back,
  block,
  bodyOf,
  call,
  choose,
  decidedBy,
  end,
  fn,
  handler,
  keep,
  leave,
  loop,
  not,
  pathsTo,
  QUESTIONS,
  raise,
  resultsOf,
  run,
  statementsFor,
  unwritten,
  when,
  within,
  word,
} from "./__fixtures__/smallBodies.js";
import { UnmodeledFlow } from "./enumeratePaths.js";
import {
  statementsOfPaths,
  statementsOfSteps,
  terminalsByStatement,
} from "./statementsOfPaths.js";

import type { Body, Expression, Step } from "@suss/resolution/body";

describe("statementsOfPaths, branches", () => {
  it("lists a branch with the test the source has", () => {
    const body = bodyOf((self) => [
      when("a", [run("save")], [run("skip")]),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "save", "skip", "done")).toEqual({
      save: ["a"],
      skip: ["not a"],
      done: ["always"],
    });
  });

  it("turns the arms around when the steps run on a false test", () => {
    const body = bodyOf((self) => [
      when(not("a"), [back(self, call("early"))]),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "early", "done")).toEqual({
      early: ["not a"],
      done: ["a"],
    });
  });

  // `if (a && b()) save();`
  it("keeps a branch nobody wrote in the statement it's a part of", () => {
    const body = bodyOf((self) => [
      keep(word("a")),
      unwritten(when("t", [keep(call("b"))])),
      when("a and b", [run("save")]),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "b", "save", "done")).toEqual({
      b: ["always"],
      save: ["a and b"],
      done: ["always"],
    });
  });

  // `const user = found ?? quit();`
  it("lists such a branch when a path ends in it", () => {
    const body = bodyOf((self) => [
      unwritten(when("found", [], [run("quit")])),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "quit", "done")).toEqual({
      quit: ["not found"],
      done: ["found"],
    });
  });

  // `inline ? save() : skip();` and `inline ? quit() : null;`
  it("does the same for a written one that the adapter keeps in its statement", () => {
    const body = bodyOf((self) => [
      when("inline", [run("save")], [run("skip")]),
      when("inline", [run("quit")]),
      back(self),
    ]);
    expect(statementsFor(body)).toEqual([
      "step",
      "if inline",
      "  return",
      "return",
    ]);
  });

  it("lists both ways through a value the adapter splits on", () => {
    const body = bodyOf((self) => [run("save"), back(self, word("ok"))]);
    expect(statementsFor(body)).toEqual(["step", "if ok", "return"]);
  });

  it("makes one statement of the steps between two branches", () => {
    const body = bodyOf((self) => [
      run("a"),
      run("b"),
      when("c", []),
      run("d"),
      run("e"),
      unwritten(back(self)),
    ]);
    expect(statementsFor(body)).toEqual(["step", "if c", "step"]);
  });
});

describe("statementsOfPaths, arms", () => {
  it("puts an empty arm that falls together with the next one", () => {
    const body = bodyOf((self) => [
      choose(
        arm("a", [], { falls: true }),
        arm("b", [run("save")]),
        arm(null, [run("skip")]),
      ),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "save", "skip", "done")).toEqual({
      save: ["a or b"],
      skip: ["not a or b"],
      done: ["always"],
    });
  });

  it("jumps out of the middle of an arm", () => {
    const body = bodyOf((self) => [
      block((exit) => [
        choose(
          arm("a", [when("b", [leave(exit)]), run("save")]),
          arm(null, [run("skip")]),
        ),
      ]),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "save", "skip", "done")).toEqual({
      save: ["a, not b"],
      skip: ["not a"],
      done: ["always"],
    });
  });

  it("needs no jump at the end of an arm", () => {
    const body = bodyOf((self) => [
      block((exit) => [
        choose(
          arm("a", [when("b", [run("save"), leave(exit)], [leave(exit)])]),
          arm("c", [leave(exit)]),
        ),
      ]),
      back(self),
    ]);
    expect(statementsFor(body)).toEqual([
      "case a",
      "  if b",
      "    step",
      "  else",
      "case c",
      "return",
    ]);
  });

  it("gives up on an arm for what's left that isn't the last", () => {
    const body = bodyOf(() => [
      choose(arm(null, [run("skip")]), arm("a", [run("save")])),
    ]);
    expect(() => statementsFor(body)).toThrow(UnmodeledFlow);
  });
});

describe("statementsOfPaths, loops", () => {
  // `for (const x of xs) { if (a) continue; save(); if (b) break; }`
  it("ends the path where a round or the loop ends", () => {
    const body = bodyOf((self) => [
      block((exit) => [
        loop("xs", [
          block((round) => [
            when("a", [leave(round)]),
            run("save"),
            when("b", [leave(exit)]),
          ]),
        ]),
      ]),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "save", "done")).toEqual({
      save: ["some iteration of: xs, not a"],
      done: ["always"],
    });
    expect(statementsFor(body)).toEqual([
      "loop xs",
      "  if a",
      "    ends the round",
      "  step",
      "  if b",
      "    ends the round",
      "return",
    ]);
  });

  it("skips the `else` of a loop when something breaks out of it", () => {
    const body = bodyOf((self) => [
      block((exit) => [loop("xs", [when("a", [leave(exit)])]), run("missing")]),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "missing", "done")).toEqual({
      missing: ["not loop exited via break: xs"],
      done: ["always"],
    });
  });

  it("skips what comes after an inner loop at a labelled `continue`", () => {
    const body = bodyOf((self) => [
      loop("rows", [
        block((outerRound) => [
          loop("cells", [when("a", [leave(outerRound)]), run("save")]),
          run("next"),
        ]),
      ]),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "save", "next", "done")).toEqual({
      save: ["some iteration of: rows, some iteration of: cells, not a"],
      next: ["some iteration of: rows, not loop exited via break: cells"],
      done: ["always"],
    });
  });

  it("needs no jump for one that skips nothing", () => {
    const body = bodyOf((self) => [
      loop("rows", [
        block((outerRound) => [
          run("start"),
          loop("cells", [when("a", [leave(outerRound)]), run("save")]),
        ]),
      ]),
      back(self),
    ]);
    expect(statementsFor(body)).toEqual([
      "loop rows",
      "  step",
      "  loop cells",
      "    if a",
      "      ends the round",
      "    step",
      "return",
    ]);
  });

  // `while (await next()) save();`
  it("keeps the steps of a loop's own test out of its rounds", () => {
    const body = bodyOf((self) => [
      block((exit) => {
        const test = when(not("t"), [unwritten(leave(exit))]);
        const before = keep(call("next"));
        const own = { ...unwritten(test), end: before.end };
        return [loop(null, [before, own, run("save")])];
      }),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "next", "save", "done")).toEqual({
      next: ["always"],
      save: ["some iteration of: forever"],
      done: ["always"],
    });
  });

  // `begin; work; rescue Busy; retry if a; log; end`
  it("runs what `retry` starts again only once", () => {
    const body = bodyOf((self) => [
      block((exit) => [
        unwritten(
          loop(null, [
            block((again) => [
              attempt(
                [run("work")],
                [handler("Busy", [when("a", [leave(again)]), run("log")])],
              ),
              unwritten(leave(exit)),
            ]),
          ]),
        ),
      ]),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "work", "log", "done")).toEqual({
      work: ["always"],
      log: ["catch, not a"],
      done: ["always", "catch, not a"],
    });
  });

  it("writes what a loop gives without a jump over it", () => {
    const body = bodyOf((self) => [
      block((exit) => [
        loop("xs", [when("a", [keep(word("x")), leave(exit)])]),
        keep(word("nil")),
      ]),
      back(self, word("t")),
    ]);
    expect(statementsFor(body)).toEqual([
      "loop xs",
      "  if a",
      "    ends the round",
      "return",
    ]);
  });

  // `while True: if a: break; save()`
  it("gets past a loop without a test only by a jump", () => {
    const body = bodyOf((self) => [
      block((exit) => [loop(null, [when("a", [leave(exit)]), run("save")])]),
      back(self, call("done")),
    ]);
    expect(statementsFor(body)).toEqual([
      "block",
      "  loop forever",
      "    if a",
      "      leave",
      "    step",
      "return",
    ]);
    expect(pathsTo(body, "save", "done")).toEqual({
      save: ["some iteration of: forever, not a"],
      done: ["always"],
    });
  });

  it("doesn't get past one that only a `return` ends", () => {
    const body = bodyOf((self) => [
      loop(null, [when("a", [back(self, call("early"))]), run("save")]),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "early", "done")).toEqual({
      early: ["some iteration of: forever, a"],
      done: [],
    });
  });

  it("jumps out of a labelled block", () => {
    const body = bodyOf((self) => [
      block((exit) => [when("a", [leave(exit)]), run("save")]),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "save", "done")).toEqual({
      save: ["not a"],
      done: ["always"],
    });
  });
});

describe("statementsOfPaths, tries", () => {
  it("goes on into the handler from a throw", () => {
    const body = bodyOf((self) => [
      attempt(
        [when("a", [raise("Busy")]), run("save")],
        [handler(null, [run("log")])],
      ),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "save", "log", "done")).toEqual({
      save: ["not a"],
      log: ["catch", "a"],
      done: ["always", "catch"],
    });
  });

  // `try: save() except: log() else: raise Busy()`
  it("doesn't go into the handler from what runs when nothing failed", () => {
    const body = bodyOf((self) => [
      attempt([run("save")], [handler(null, [run("log")])], {
        otherwise: [run("report"), raise("Busy")],
      }),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "report", "log", "done")).toEqual({
      report: ["always"],
      log: ["catch"],
      done: ["catch"],
    });
  });

  it("goes past a handler that takes something else", () => {
    const body = bodyOf((self) => [
      attempt(
        [when("a", [raise("Busy")]), run("save")],
        [
          handler("Lost", [run("lost")]),
          handler("Unknown", [run("maybe")]),
          handler("Busy", [run("busy")]),
        ],
      ),
      back(self),
    ]);
    expect(pathsTo(body, "lost", "maybe", "busy")).toEqual({
      lost: ["catch"],
      maybe: ["catch", "a"],
      busy: ["catch", "a"],
    });
  });

  it.each([
    ["a throw", raise("Busy"), ["always"]],
    ["a call that always throws", run("fail"), ["always"]],
    [
      "a call whose argument may throw first",
      run(call("fail", call("load"))),
      ["catch", "always"],
    ],
    [
      "a call that may run a function first",
      run(
        call(
          "fail",
          fn(() => []),
        ),
      ),
      ["catch", "always"],
    ],
  ])("goes into the handler of a try that starts with %s", (_, first, log) => {
    const body = bodyOf(() => [
      attempt([first, run("save")], [handler(null, [run("log")])]),
    ]);
    expect(pathsTo(body, "log")).toEqual({ log });
  });

  it("goes into a handler that only may take the first throw both ways", () => {
    const body = bodyOf(() => [
      attempt([raise("Busy")], [handler("Unknown", [run("maybe")])]),
    ]);
    expect(pathsTo(body, "maybe")).toEqual({ maybe: ["catch", "always"] });
  });

  it("says which lines a throw skips on its way to the handler", () => {
    const thrown = raise("Busy");
    const last = run("save");
    const tried = attempt([thrown, last], [handler(null, [])]);
    const { statements } = statementsOfPaths(
      bodyOf(() => [tried]),
      [],
      QUESTIONS,
    );
    expect(statements).toMatchObject([
      {
        kind: "try",
        tryBody: [
          {
            exit: "throw",
            caughtIn: [
              {
                site: tried,
                handlers: [0],
                surely: true,
                skipped: { start: thrown.end + 1, end: last.end },
              },
            ],
          },
          { kind: "opaque" },
        ],
      },
    ]);
  });

  it("runs the cleanup after a try that nothing leaves", () => {
    const body = bodyOf((self) => [
      attempt([keep(word("a"))], [], {
        cleanup: [back(self, call("last"))],
      }),
    ]);
    expect(pathsTo(body, "last")).toEqual({ last: ["always"] });
  });

  // `try: if a: return early; save() finally: return last`
  it("returns what the cleanup returns, whatever ended the path before", () => {
    const body = bodyOf((self) => [
      attempt([when("a", [back(self, word("early"))]), run("save")], [], {
        cleanup: [back(self, word("last"))],
      }),
    ]);
    expect(statementsFor(body)).toEqual([
      "try",
      "  if a",
      "    return",
      "  step",
      "cleanup",
      "  return",
    ]);
    expect(resultsOf(body)).toEqual({ last: ["always"] });
  });

  it("loses an error the same way", () => {
    const body = bodyOf((self) => [
      attempt([raise("Busy")], [], { cleanup: [back(self, word("last"))] }),
    ]);
    expect(resultsOf(body)).toEqual({ last: ["always"] });
  });

  // `finally: if b: return last`
  it("keeps what a cleanup returns only sometimes under its condition", () => {
    const body = bodyOf((self) => [
      attempt([when("a", [back(self, word("early"))])], [], {
        cleanup: [when("b", [back(self, word("last"))])],
      }),
      back(self, word("done")),
    ]);
    expect(resultsOf(body)).toEqual({
      early: ["a, not b"],
      last: ["a, b", "not a, b"],
      done: ["not a, not b"],
    });
  });

  // `def show; value; ensure; return last; end`
  it("replaces a result that nobody wrote a `return` for", () => {
    const body = bodyOf((self) => [
      attempt([unwritten(back(self, word("value")))], [], {
        cleanup: [back(self, word("last"))],
      }),
    ]);
    expect(resultsOf(body)).toEqual({ last: ["always"] });
  });

  // `with translated: if a: raise Lost; save()`
  it("throws another error where the object of a `with` does", () => {
    const body = bodyOf((self) => [
      attempt(
        [when("a", [raise("Lost")]), run("save")],
        [decidedBy("translated")],
      ),
      back(self, word("done")),
    ]);
    expect(statementsFor(body)).toEqual([
      "try",
      "  if a",
      "    throw",
      "  step",
      "handler",
      "  throw",
      "return",
    ]);
    expect(resultsOf(body)).toEqual({
      Lost: ["a"],
      NotFound: ["catch", "a"],
      done: ["not a"],
    });
  });

  it("goes on into the handler for the new error, and not the old one", () => {
    const body = bodyOf((self) => [
      attempt(
        [
          attempt(
            [when("a", [raise("Lost")]), when("b", [raise("Busy")])],
            [decidedBy("translated")],
          ),
        ],
        [
          handler("Lost", [run("lost")]),
          handler("NotFound", [run("missing")]),
          handler("Busy", [run("busy")]),
        ],
      ),
      back(self),
    ]);
    expect(pathsTo(body, "lost", "missing", "busy")).toEqual({
      lost: ["catch"],
      missing: ["catch", "catch", "a"],
      busy: ["catch", "not a, b"],
    });
  });

  it("takes an unknown object to stop errors only for code that couldn't run otherwise", () => {
    const managed = (self: Parameters<Parameters<typeof bodyOf>[0]>[0]) =>
      attempt([back(self, call("early"))], [decidedBy("manager")]);
    const withoutMore = bodyOf((self) => [
      managed(self),
      unwritten(back(self)),
    ]);
    expect(statementsFor(withoutMore)).toEqual(["return"]);
    const withMore = bodyOf((self) => [
      managed(self),
      back(self, call("done")),
    ]);
    expect(pathsTo(withMore, "early", "done")).toEqual({
      early: ["always"],
      done: ["catch"],
    });
  });

  it("always goes on after an object that is known to stop errors", () => {
    const body = bodyOf((self) => [
      attempt([run("work")], [decidedBy("suppress")]),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "work", "done")).toEqual({
      work: ["always"],
      done: ["always", "catch"],
    });
  });
});

describe("statementsOfPaths, calls that end the path", () => {
  it("ends the path at one, and lists nothing after it in the step", () => {
    const body = bodyOf((self) => [
      when("a", [run(call("save", call("quit"), call("never")))]),
      back(self, call("done")),
    ]);
    expect(pathsTo(body, "quit", "done")).toEqual({
      quit: ["a"],
      done: ["not a"],
    });
  });

  it("throws where a call throws, also into a handler", () => {
    const body = bodyOf((self) => [
      attempt(
        [when("a", [back(self, call("fail"))]), run("save")],
        [handler(null, [run("log")])],
      ),
      back(self),
    ]);
    expect(pathsTo(body, "fail", "save", "log")).toEqual({
      fail: ["a"],
      save: ["not a"],
      log: ["catch", "a"],
    });
  });

  // `try { if (a) process.exit(1); save(); } catch { log(); } finally { close(); }`
  it("runs no handler and no cleanup after one that ends the process", () => {
    const body = bodyOf(() => [
      attempt(
        [when("a", [run("halt")]), run("save")],
        [handler(null, [run("log")])],
        { cleanup: [run("close")] },
      ),
    ]);
    expect(pathsTo(body, "halt", "save", "log", "close")).toEqual({
      halt: ["a"],
      save: ["not a"],
      log: ["catch"],
      close: ["not a", "catch"],
    });
  });

  it("runs the cleanup after one that only ends the function", () => {
    const body = bodyOf(() => [
      attempt([when("a", [run("quit")]), run("save")], [], {
        cleanup: [run("close")],
      }),
    ]);
    expect(pathsTo(body, "quit", "close")).toEqual({
      quit: ["a"],
      close: ["a", "not a"],
    });
  });

  it("goes on after one that comes back sometimes", () => {
    const body = bodyOf((self) => [run("check"), back(self, call("done"))]);
    expect(pathsTo(body, "check", "done")).toEqual({
      check: ["not check"],
      done: ["check"],
    });
  });
});

describe("statementsOfPaths, functions passed to a call", () => {
  // `rows.each { |row| next if a; save; return early if b }`
  it("runs a block for each round, and a `return` in it can end the method", () => {
    const body = bodyOf((method) => [
      run(
        call(
          "each",
          fn((self) => [
            when("a", [back(self)]),
            run("save"),
            when("b", [back(method, call("early"))]),
            unwritten(back(self)),
          ]),
        ),
      ),
      back(method, call("done")),
    ]);
    expect(pathsTo(body, "each", "save", "early", "done")).toEqual({
      each: ["always"],
      save: ["some iteration of: each, not a"],
      early: ["some iteration of: each, not a, b"],
      done: ["not loop exited via return: each"],
    });
  });

  it("ends the rounds of a block at a `break`", () => {
    const body = bodyOf((method) => [
      block((exit) => [
        run(
          call(
            "each",
            fn((self) => [
              when("a", [leave(exit)]),
              run("save"),
              unwritten(back(self)),
            ]),
          ),
        ),
      ]),
      back(method, call("done")),
    ]);
    expect(pathsTo(body, "save", "done")).toEqual({
      save: ["some iteration of: each, not a"],
      done: ["always"],
    });
  });

  it("stops the errors that the call stops", () => {
    const body = bodyOf((method) => [
      run(
        call(
          "transaction",
          fn((self) => [
            run("save"),
            when("a", [raise("Rollback")]),
            run("sent"),
            unwritten(back(self)),
          ]),
        ),
      ),
      back(method, call("done")),
    ]);
    expect(pathsTo(body, "save", "sent", "done")).toEqual({
      save: ["always"],
      sent: ["not a"],
      done: ["always", "catch"],
    });
  });

  it("has no handler when nothing the call stops is thrown", () => {
    const body = bodyOf((method) => [
      run(
        call(
          "transaction",
          fn((self) => [when("a", [raise("Busy")]), unwritten(back(self))]),
        ),
      ),
      back(method),
    ]);
    expect(statementsFor(body)).toEqual([
      "try",
      "  if a",
      "    throw",
      "step",
      "return",
    ]);
  });

  // `await prisma.$transaction(async (tx) => { ... })`
  it("lets an error out of a function that runs in place, and keeps its `return`", () => {
    const body = bodyOf((method) => [
      attempt(
        [
          run(
            call(
              "once",
              fn((self) => [
                when("a", [back(self)]),
                run("save"),
                raise("Busy"),
              ]),
            ),
          ),
        ],
        [handler(null, [run("log")])],
      ),
      back(method, call("done")),
    ]);
    expect(pathsTo(body, "save", "log", "done")).toEqual({
      save: ["not a"],
      log: ["catch", "not a"],
      done: ["always", "catch"],
    });
  });

  // `loop do ... end`
  const forever = (make: Parameters<typeof fn>[0]) =>
    run(call("forever", fn(make)));

  it("gets past a block that runs until something stops it only by a `break`", () => {
    const body = bodyOf((method) => [
      block((exit) => [
        forever((self) => [
          when("a", [back(method, call("early"))]),
          when("b", [leave(exit)]),
          run("save"),
          unwritten(back(self)),
        ]),
      ]),
      back(method, call("done")),
    ]);
    expect(statementsFor(body)).toEqual([
      "block",
      "  try",
      "    loop forever",
      "      if a",
      "        return",
      "      if b",
      "        leave",
      "      step",
      "  step",
      "return",
    ]);
    expect(pathsTo(body, "early", "save", "done")).toEqual({
      early: ["some iteration of: forever, a"],
      save: ["some iteration of: forever, not a, not b"],
      done: ["not loop exited via return: forever"],
    });
  });

  it("gets past it by the error that the call stops", () => {
    const body = bodyOf((method) => [
      forever((self) => [
        when("a", [raise("Stop")]),
        run("save"),
        unwritten(back(self)),
      ]),
      back(method, call("done")),
    ]);
    expect(pathsTo(body, "done")).toEqual({
      done: ["catch", "some iteration of: forever, a"],
    });
  });

  it("gets nothing past a block that nothing stops", () => {
    const body = bodyOf((method) => [
      forever((self) => [run("save"), unwritten(back(self))]),
      back(method, call("done")),
    ]);
    expect(pathsTo(body, "save", "done")).toEqual({
      save: ["some iteration of: forever"],
      done: [],
    });
  });

  it("goes on after a call that stops the errors of other functions too", () => {
    const body = bodyOf((method) => [
      run(
        call(
          "safely",
          fn(() => [back(method, call("early"))]),
        ),
      ),
      back(method, call("done")),
    ]);
    expect(pathsTo(body, "early", "done")).toEqual({
      early: ["always"],
      done: ["catch"],
    });
  });

  // `def translated; yield; rescue Lost; raise NotFound; end`
  it("throws another error where the call around the block does", () => {
    const body = bodyOf((method) => [
      run(
        call(
          "translated",
          fn((self) => [
            when("a", [raise("Lost")]),
            when("b", [raise("Busy")]),
            unwritten(back(self)),
          ]),
        ),
      ),
      back(method, word("done")),
    ]);
    expect(resultsOf(body)).toEqual({
      Lost: ["a"],
      Busy: ["not a, b"],
      NotFound: ["catch", "a"],
      done: ["not a, not b"],
    });
  });

  it("runs a function once or not at all", () => {
    const body = bodyOf((method) => [
      run(
        call(
          "perhaps",
          fn((self) => [run("save"), unwritten(back(self))]),
        ),
      ),
      back(method, call("done")),
    ]);
    expect(pathsTo(body, "save", "done")).toEqual({
      save: ["it runs"],
      done: ["always"],
    });
  });

  it("runs one of several functions, and throws when none fits", () => {
    const show = (name: string) =>
      fn((self) => [run(name), unwritten(back(self))]);
    const body = bodyOf((method) => [
      run(
        call(
          "respond_to",
          fn((self) => [
            run(call("json", show("asJson"))),
            run(call("html", show("asHtml"))),
            unwritten(back(self)),
          ]),
        ),
      ),
      back(method, call("done")),
    ]);
    expect(pathsTo(body, "asJson", "asHtml", "done")).toEqual({
      asJson: ["json"],
      asHtml: ["not json, html"],
      done: ["json", "not json, html"],
    });
  });

  it("keeps the ways out of a callback in the callback", () => {
    const body = bodyOf((method) => [
      run(
        call(
          "later",
          fn((self) => [when("a", [back(self)]), run("save"), raise("Busy")]),
        ),
      ),
      back(method, call("done")),
    ]);
    expect(pathsTo(body, "save", "done")).toEqual({
      save: ["not a"],
      done: ["always"],
    });
  });

  it("keeps both arms of a callback apart in a return around it", () => {
    const body = bodyOf((method) => [
      back(
        method,
        call(
          "later",
          fn((self) => [
            when("a", [run("save")], [run("skip")]),
            unwritten(back(self)),
          ]),
        ),
      ),
    ]);
    expect(resultsOf(body)).toEqual({ later: ["always", "a", "not a"] });
  });

  it("tells a function that is only stored from one that a call gets", () => {
    const testing = () => fn((self) => [when("a", [back(self)]), end(self)]);
    const kept = { ...keep(testing()), isWritten: true };
    const body = bodyOf((self) => [
      kept,
      run(call("later", testing())),
      end(self),
    ]);
    const { statements } = statementsOfPaths(body, [], QUESTIONS);
    expect(
      statements.map(({ callbacks = [], stored = [] }) => ({
        callbacks: callbacks.length,
        stored: stored.length,
      })),
    ).toEqual([
      { callbacks: 0, stored: 1 },
      { callbacks: 1, stored: 0 },
    ]);
  });

  it("keeps the branches of a function that is given back out of the return", () => {
    const body = bodyOf((method) => [
      back(
        method,
        fn((self) => [
          when("a", [back(self)]),
          when("b", [run("save")], [back(self)]),
          when("c", [back(self)]),
          run("skip"),
          end(self),
        ]),
      ),
    ]);
    expect(resultsOf(body)).toEqual({ function: ["always"] });
    expect(pathsTo(body, "save", "skip")).toEqual({
      save: ["not a, b"],
      skip: ["not a, b, not c"],
    });
  });

  // `return function walk() { if (a) return; };`
  it("does the same for one that is given back by its own name", () => {
    const walk = fn((self) => [when("a", [back(self)]), end(self)]);
    const body = bodyOf((method) => [
      keep(walk),
      back(method, { ...word("walk"), start: walk.start, end: walk.end }),
    ]);
    const { statements } = statementsOfPaths(body, [], QUESTIONS);
    expect(statements.map(({ kind }) => kind)).toEqual(["exit"]);
    expect(resultsOf(body)).toEqual({ walk: ["always"] });
  });

  describe("in a step that nobody wrote", () => {
    const testing = (name: string) =>
      fn((own) => [
        when(name, [run("save")], [run("skip")]),
        unwritten(back(own)),
      ]);
    // `row(button(() => { ... }), label ?? "none")` in the statement given.
    const withParts = (whole: Step): Step[] =>
      within(whole, [
        keep(call("later", testing("a"))),
        unwritten(when("label", [keep(word("none"))])),
      ]);

    it("splits the return around it", () => {
      const body = bodyOf((self) => withParts(back(self, call("row"))));
      expect(resultsOf(body)).toEqual({ row: ["always", "a", "not a"] });
    });

    it("splits the return around it from an arm too", () => {
      const button = call("later", testing("a"));
      const body = bodyOf((self) =>
        within(back(self, call("row")), [
          when("inline", [keep(button)], [keep(word("none"))]),
        ]),
      );
      expect(resultsOf(body)).toEqual({ row: ["always", "a", "not a"] });
    });

    // `label or button(...)`, and then another statement.
    it("leaves a statement that is made of parts only to itself", () => {
      const button = call("later", testing("a"));
      const body = bodyOf((self) => [
        unwritten(when("label", [], [keep(button)])),
        back(self, call("row")),
      ]);
      const { statements } = statementsOfPaths(body, [], QUESTIONS);
      expect(statements.map(({ callbacks = [] }) => callbacks.length)).toEqual([
        1, 0,
      ]);
    });

    it("leaves nothing on the next statement", () => {
      const body = bodyOf((self) => [
        ...withParts(run("row")),
        run("done"),
        end(self),
      ]);
      const { statements } = statementsOfPaths(body, [], QUESTIONS);
      expect(statements.map(({ callbacks = [] }) => callbacks.length)).toEqual([
        1, 0,
      ]);
    });

    it("runs after one that is written before it in the statement", () => {
      const first = testing("b");
      const body = bodyOf((self) =>
        withParts(back(self, call("later", first))),
      );
      expect(resultsOf(body)["later"]?.at(-1)).toBe("not b, not a");
    });

    it("runs before a call that ends every path", () => {
      const body = bodyOf((self) => [
        ...withParts(run("quit")),
        back(self, call("row")),
      ]);
      const { statements } = statementsOfPaths(body, [], QUESTIONS);
      expect(statements.map(({ callbacks = [] }) => callbacks.length)).toEqual([
        1, 0, 0,
      ]);
    });
  });

  // `if (a) save(); list?.clear();`
  it("merges the paths before a call that a branch nobody wrote may leave out", () => {
    const body = bodyOf((self) => [
      when("a", [run("save")], [run("skip")]),
      unwritten(when("list", [run("clear")])),
      end(self),
    ]);
    const { statements } = statementsOfPaths(body, [], QUESTIONS);
    expect(statements.map(({ kind }) => kind)).toEqual(["if", "opaque"]);
  });

  it("keeps the last branch apart from the end of the function", () => {
    const body = bodyOf((self) => [
      when("a", [back(self)]),
      when("b", [run("save")], [run("skip")]),
      end(self),
    ]);
    const [first] = body.steps;
    const asked = first?.kind === "if" ? first.steps : [];
    const { statements } = statementsOfPaths(body, asked, QUESTIONS);
    expect(statements.map(({ kind }) => kind)).toEqual(["if", "if"]);
  });

  it("leaves a function that doesn't run here in its step", () => {
    const define = () =>
      call(
        "define",
        fn((self) => [back(self, call("inner"))]),
      );
    const alone = bodyOf((method) => [run(define()), back(method)]);
    expect(statementsFor(alone)).toEqual(["step", "return"]);
    expect(pathsTo(alone, "inner")).toEqual({ inner: ["always"] });

    const inComprehension = bodyOf((method) => [
      unwritten(loop("rows", [keep(define())])),
      back(method),
    ]);
    expect(pathsTo(inComprehension, "inner")).toEqual({ inner: ["always"] });
  });

  /** A function that keeps its branches to itself, in a step of each kind. */
  const STEPS_WITH: Record<string, (value: Expression) => Step> = {
    "a step that runs it": run,
    "the type of a declaration": (value) => ({
      ...run(value),
      kind: "declare",
      variable: {
        name: "order",
        declaredBy: "outside",
        nth: 0,
        isMember: false,
      },
      type: value,
    }),
    "what is unset": (value) => ({
      ...run(value),
      kind: "unset",
      what: { ...value, kind: "member", object: value, name: "id" },
    }),
    "what a generator gives out": (value) => ({
      ...run(value),
      kind: "giveOut",
      each: false,
      into: null,
    }),
    "syntax nobody knows": (value) => ({
      ...run(value),
      kind: "unknown",
      steps: [run(value)],
    }),
    "a comprehension": (value) => unwritten(loop("rows", [keep(value)])),
    "the test of a loop": (value) => ({
      ...run(value),
      kind: "loop",
      over: null,
      test: { ...value, kind: "isTrue", of: value },
      testsLast: false,
      steps: [],
      next: [],
    }),
    "what an arm runs before its test": (value) => ({
      ...run(value),
      kind: "switch",
      arms: [
        {
          ...arm("b", [run("log")]),
          start: value.start,
          before: [keep(value)],
        },
      ],
    }),
  };

  it.each(Object.entries(STEPS_WITH))(
    "keeps the branches of a function in %s",
    (_where, make) => {
      const saving = fn((own) => [
        when("a", [run("save")]),
        unwritten(back(own)),
      ]);
      for (const value of [saving, call("later", saving)]) {
        const body = bodyOf((method) => [make(value), back(method)]);
        expect(pathsTo(body, "save")).toEqual({ save: ["a"] });
      }
    },
  );
});

describe("statementsOfSteps", () => {
  const kindsOf = (stepsIn: (self: Body) => Step[]): string[] => {
    const unit = bodyOf((self) => [back(self)]);
    const { statements } = statementsOfSteps(
      unit,
      stepsIn(unit),
      [],
      QUESTIONS,
    );
    return statements.map(({ kind }) => kind);
  };

  it("reads the steps of a handler alone", () => {
    expect(kindsOf(() => [when("a", [raise("Busy")]), run("log")])).toEqual([
      "if",
      "opaque",
    ]);
  });

  it("ends the path at a jump to something around the steps", () => {
    const around = block((exit) => [leave(exit)]);
    expect(kindsOf(() => [...around.steps])).toEqual(["exit"]);
  });

  it("runs to the end of the steps where the body gives back a value that nobody returned", () => {
    expect(kindsOf((self) => [run("log"), unwritten(back(self))])).toEqual([
      "opaque",
    ]);
    expect(kindsOf((self) => [run("log"), back(self)])).toEqual([
      "opaque",
      "exit",
    ]);
  });
});

describe("terminalsByStatement", () => {
  it("throws for a node that no statement is made for", () => {
    const { homeOf } = statementsOfPaths(
      bodyOf((self) => [back(self)]),
      [],
      QUESTIONS,
    );
    const elsewhere = { start: -5, end: -2 };
    expect(() => terminalsByStatement([elsewhere], homeOf)).toThrow(
      UnmodeledFlow,
    );
  });
});
