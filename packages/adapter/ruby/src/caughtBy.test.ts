import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import { raiseLeaves } from "@suss/extractor";

import { field } from "./ast.js";
import {
  catchersIn,
  classesRaisedAgain,
  handlersIn,
  underHandlers,
} from "./caughtBy.js";
import { emitPresenceMethodFacts } from "./defaulted.js";
import { RUBY_EXCEPTIONS, RunExceptions } from "./exceptionClasses.js";
import {
  collectFileConstants,
  emitConstantBindings,
} from "./facts/constants.js";
import { emitValueFacts } from "./facts/values.js";
import { parseRuby } from "./parser.js";
import { raisesIn } from "./raises.js";
import { returnTerminal } from "./responseStatus.js";
import { bindEvaluator, methodDefinitionsIn } from "./values/evaluator.js";

import type { RbNode } from "./parser.js";

/** Whether what `read` raises gets out of the method it is called in. */
async function leaves(
  body: string,
  raised = "KeyError",
  exceptions: RunExceptions = RUBY_EXCEPTIONS,
): Promise<string> {
  const root = (await parseRuby(`def show\n${body}\nend\n`))
    .rootNode as unknown as RbNode;
  return leavesIn(root, raised, exceptions);
}

/** The same, read with the run's facts, which a kept error and a splatted constant are followed through. */
async function leavesWithFacts(body: string, prelude = ""): Promise<string> {
  const root = (await parseRuby(`${prelude}\ndef show\n${body}\nend\n`))
    .rootNode as unknown as RbNode;
  const db = new Database();
  emitValueFacts(db, "f.rb", root);
  emitConstantBindings(db, [collectFileConstants("f.rb", root)]);
  emitPresenceMethodFacts(db, [{ "present?": true, "blank?": false }]);
  bindEvaluator(db, {
    files: [{ file: "f.rb", root }],
    definitions: methodDefinitionsIn("f.rb", root),
  });
  return leavesIn(root, "KeyError", RUBY_EXCEPTIONS, db);
}

function leavesIn(
  root: RbNode,
  raised: string,
  exceptions: RunExceptions,
  facts?: Database,
): string {
  const method = root.descendantsOfType("method")[0] as RbNode;
  const read = root
    .descendantsOfType("identifier")
    .find((node) => node?.text === "read") as RbNode;
  const exception = exceptions.read({ text: raised, candidates: [raised] });
  return raiseLeaves({
    terminal: returnTerminal({ start: 1, end: 1 }),
    ...underHandlers([handlersIn(method, exceptions, facts)(read)], exception),
  });
}

describe("what a handler in Ruby stops", () => {
  it.each([
    ["no", "begin\n  read\nrescue KeyError\n  nil\nend"],
    ["no", "begin\n  read\nrescue IndexError\n  nil\nend"],
    ["no", "begin\n  read\nrescue IOError, KeyError => e\n  nil\nend"],
    ["no", "begin\n  read\nrescue IOError\n  1\nrescue KeyError\n  2\nend"],
    ["yes", "begin\n  read\nrescue IOError\n  nil\nend"],
    ["no", "begin\n  read\nrescue\n  nil\nend"],
    ["no", "begin\n  read\nrescue => e\n  nil\nend"],
    ["maybe", "begin\n  read\nrescue *LISTED\n  nil\nend"],
    ["no", "begin\n  read\nrescue *LISTED, KeyError\n  nil\nend"],
    ["no", "  read\nrescue KeyError\n  nil"],
    ["no", "value = read rescue nil"],
    ["no", "items.each do |item|\n  read\nrescue KeyError\n  nil\nend"],
    ["no", "begin\n  items.each { read }\nrescue KeyError\n  nil\nend"],
    ["maybe", "begin\n  defer -> { read }\nrescue KeyError\n  nil\nend"],
    ["yes", "begin\n  save\nrescue KeyError\n  read\nend"],
    ["yes", "begin\n  save\nrescue KeyError\n  1\nelse\n  read\nend"],
    ["yes", "begin\n  save\nrescue KeyError\n  1\nensure\n  read\nend"],
    [
      "no",
      "begin\n  begin\n    read\n  rescue IOError\n    1\n  end\nrescue KeyError\n  2\nend",
    ],
    ["no", "suppress(KeyError) { read }"],
    ["no", "suppress(IOError, KeyError) do\n  read\nend"],
    ["yes", "suppress(IOError) { read }"],
  ])("lets %s out of %j", async (answer, body) => {
    expect(await leaves(body)).toBe(answer);
  });

  it.each([
    ["yes", "raise"],
    ["yes", "raise e"],
    ["yes", "raise(e)"],
    ["yes", "raise $!"],
    ["yes", 'raise e, "why"'],
    ["yes", 'raise e.class, "why"'],
    ["yes", 'raise e.class.new("why")'],
    ["yes", "log(e)\nraise"],
    ["yes", "fail e"],
    ["yes", "retry if again?\nraise"],
    ["yes", "items.each { |item| next if item }\nraise"],
    ["no", "raise Gone"],
    ["no", "raise Gone.new(e)"],
    ["no", "e = Gone.new\nraise e"],
    ["maybe", "e = wrap(e)\nraise e"],
    ["no", "nil"],
    ["no", "return"],
    ["maybe", "raise if ready?"],
    ["maybe", "raise e unless ready? && e.is_a?(KeyError)"],
    ["yes", "raise e if e.is_a?(KeyError)"],
    ["yes", "raise e if e.kind_of?(IndexError)"],
    ["no", "raise e if e.is_a?(IOError)"],
    ["no", "raise e unless e.is_a?(KeyError)"],
    ["yes", "return if e.is_a?(IOError)\nraise"],
    ["no", "return if IndexError === e\nraise"],
    ["yes", "raise if e.is_a?(IOError) || e.is_a?(KeyError)"],
    ["no", "raise unless e.is_a?(IOError) or e.is_a?(KeyError)"],
    ["no", "raise if !(e.is_a?(KeyError))"],
    ["yes", "if not e.is_a?(IOError)\n  raise\nend"],
    ["maybe", "raise if e.instance_of?(KeyError)"],
    ["maybe", "raise if other.is_a?(KeyError)"],
    ["no", "case e\nwhen IOError then raise\nelse nil\nend"],
    ["yes", "case e\nwhen IOError, KeyError then raise\nelse nil\nend"],
    ["yes", "case e\nwhen IOError then nil\nelse raise\nend"],
    ["yes", "case\nwhen e.is_a?(KeyError) then raise\nend"],
    ["yes", "case e\nin KeyError then raise\nin IOError then nil\nend"],
    ["maybe", "case e\nin KeyError if ready? then raise\nelse nil\nend"],
    ["no", "begin\n  save\nrescue IOError\n  raise\nend"],
    ["yes", "begin\n  save\nrescue IOError\n  raise e\nend\nraise e"],
    ["no", "begin\n  save\nrescue IOError => other\n  raise other\nend"],
    ["maybe", "begin\n  raise e\nrescue KeyError\n  nil\nend"],
    ["no", "-> { raise e }"],
  ])("lets %s out of a rescue that runs %j", async (answer, handler) => {
    expect(await leaves(`begin\n  read\nrescue => e\n${handler}\nend`)).toBe(
      answer,
    );
  });

  it.each([
    ["yes", "log"],
    ["no", "return 1"],
    ["maybe", "return 1 if done?"],
    ["yes", "items.each { |item| next if item }"],
    ["yes", "while again?\n  break\nend"],
  ])("lets %s out of an ensure that runs %j", async (answer, cleanup) => {
    expect(await leaves(`begin\n  read\nensure\n${cleanup}\nend`)).toBe(answer);
  });

  it.each([
    ["yes", "read rescue raise"],
    ["no", "read rescue (log; nil)"],
    ["yes", "read rescue (log; raise)"],
  ])("lets %s out of %j", async (answer, body) => {
    expect(await leaves(`value = ${body}`)).toBe(answer);
  });

  it("does not know whether a rescue stops a class the run did not read", async () => {
    const rescuing = (listed: string) =>
      leaves(`begin\n  read\nrescue ${listed}\n  nil\nend`, "Gem::Failed");
    expect(await rescuing("Gem::Failed")).toBe("no");
    expect(await rescuing("StandardError")).toBe("maybe");
    expect(await rescuing("Exception")).toBe("no");
  });

  it("does not let an exit signal be caught by a rescue without a class list", async () => {
    expect(await leaves("begin\n  read\nrescue\n  1\nend", "Interrupt")).toBe(
      "yes",
    );
  });

  it("reads the class of a project, and looks it up from the class the method is written in", async () => {
    const exceptions = new RunExceptions(
      new Map([
        [
          "Shop::Missing",
          [
            { type: "bodies", name: "Shop::Missing", blocks: [] },
            { type: "unfollowed", name: "KeyError" },
          ],
        ],
      ]),
      {},
    );
    const root = (
      await parseRuby(
        "module Shop\n  class Orders\n    def show\n      read\n    rescue Missing\n      nil\n    end\n  end\nend\n",
      )
    ).rootNode as unknown as RbNode;
    const method = root.descendantsOfType("method")[0] as RbNode;
    const read = root
      .descendantsOfType("identifier")
      .find((node) => node?.text === "read") as RbNode;
    expect(handlersIn(method, exceptions)(read)).toEqual([
      {
        clauses: [
          {
            catches: ["Shop::Missing"],
            catchesAncestry: {
              "Shop::Missing": {
                ancestors: [
                  "KeyError",
                  "IndexError",
                  "StandardError",
                  "Exception",
                ],
              },
            },
          },
        ],
      },
    ]);
    expect(
      await leaves(
        "begin\n  read\nrescue IndexError\n  nil\nend",
        "Shop::Missing",
        exceptions,
      ),
    ).toBe("no");
  });
});

describe("a Ruby rescue that keeps what it caught, and one that splats a list", () => {
  const kept = (keeps: string, after: string) =>
    `error = nil\nbegin\n  read\nrescue KeyError => e\n  ${keeps}\nend\n${after}`;

  it.each([
    ["yes", kept("error = e", "raise error if error")],
    ["yes", kept("error ||= e", "raise error if error.present?")],
    ["yes", kept("error = e", "return if error.blank?\nraise error")],
    [
      "yes",
      "error = nil\nitems.each do |item|\n  read\nrescue KeyError => e\n  error ||= e\nend\nraise error unless error.nil?",
    ],
    ["maybe", kept("error = e if strict?", "raise error if error")],
    ["maybe", kept("error = e", "return if quiet?\nraise error if error")],
    ["maybe", kept("error = e", "raise error if error && strict?")],
    ["maybe", kept("error = e", "return if error.nil? || quiet?\nraise error")],
    ["no", kept("log(e)", "raise error if error")],
  ])("lets %s out of %j", async (answer, body) => {
    expect(await leavesWithFacts(body)).toBe(answer);
  });

  it.each([
    ["no", "LISTED = [KeyError].freeze", "*LISTED"],
    ["yes", "LISTED = [IOError, ArgumentError].freeze", "*LISTED"],
    ["no", "LISTED = [KeyError].freeze", "IOError, *LISTED"],
    ["yes", "LISTED = [IOError].freeze", "ArgumentError, *LISTED"],
    ["maybe", "LISTED = build_list", "*LISTED"],
  ])(
    "lets %s out after %j for `rescue %s`",
    async (answer, prelude, listed) => {
      expect(
        await leavesWithFacts(
          `begin\n  read\nrescue ${listed}\n  nil\nend`,
          prelude,
        ),
      ).toBe(answer);
    },
  );
});

describe("the classes a Ruby raise of what a rescue caught raises", () => {
  const LISTED = "LISTED = [KeyError, ArgumentError].freeze";
  const clause = (listed: string, handled: string) =>
    `begin\n  read\nrescue ${listed}\n  ${handled}\nend`;

  it.each([
    [
      ["IOError", "KeyError", "ArgumentError"],
      clause("IOError, *LISTED => e", "raise e unless quiet?"),
    ],
    [["IOError"], clause("IOError => e", "log(e)\n  raise()")],
    [["IOError"], clause("IOError => e", "raise $!")],
    [
      ["IOError", "KeyError"],
      clause("IOError, KeyError => e", 'raise e.class, "why"'),
    ],
    [["IOError"], clause("IOError => e", 'raise e.class.new("why")')],
    [["StandardError"], clause("=> e", "raise e")],
    [
      ["KeyError"],
      `error = nil\n${clause("KeyError => e", "error = e")}\nraise error if error`,
    ],
  ])("reads %j from %j", async (classes, body) => {
    expect(await raisedAgainWithFacts(body, LISTED)).toEqual({
      classes,
      someUnread: false,
    });
  });

  it("reads only the clause a raise is written in when other clauses catch into the same name", async () => {
    const clauses = (first: string, second: string) =>
      `begin\n  read\nrescue IOError, *LISTED => e\n  ${first}\nrescue Timeout::Error => e\n  ${second}\nend`;

    expect(
      await raisedAgainWithFacts(
        clauses("raise e unless quiet?", "log(e)"),
        LISTED,
      ),
    ).toEqual({
      classes: ["IOError", "KeyError", "ArgumentError"],
      someUnread: false,
    });
    expect(
      await raisedAgainWithFacts(clauses("log(e)", "raise e"), LISTED),
    ).toEqual({ classes: ["Timeout::Error"], someUnread: false });
  });

  it("reads nothing when a clause inside the handler catches into the name again", async () => {
    expect(
      await raisedAgainWithFacts(
        clause(
          "IOError => e",
          "begin\n    retry_read\n  rescue KeyError => e\n    log(e)\n  end\n  raise e",
        ),
      ),
    ).toBeNull();
  });

  it("adds a class the run couldn't read when the list has one", async () => {
    expect(
      await raisedAgainWithFacts(clause("IOError, *built => e", "raise e")),
    ).toEqual({ classes: ["IOError"], someUnread: true });
  });

  it("reads nothing for a raise of something else, or of a name the clause writes again", async () => {
    expect(
      await raisedAgainWithFacts(clause("IOError => e", "raise Gone")),
    ).toBeNull();
    expect(
      await raisedAgainWithFacts(
        clause("IOError => e", "e = Wrapped.new(e)\n  raise e"),
      ),
    ).toBeNull();
    expect(await raisedAgainWithFacts("raise()")).toBeNull();
  });
});

/** What the first raise in the method raises again, read with the run's facts. */
async function raisedAgainWithFacts(
  body: string,
  prelude = "",
): Promise<{ classes: string[]; someUnread: boolean } | null> {
  const root = (await parseRuby(`${prelude}\ndef show\n${body}\nend\n`))
    .rootNode as unknown as RbNode;
  const db = new Database();
  emitValueFacts(db, "f.rb", root);
  emitConstantBindings(db, [collectFileConstants("f.rb", root)]);
  bindEvaluator(db, {
    files: [{ file: "f.rb", root }],
    definitions: methodDefinitionsIn("f.rb", root),
  });
  const method = root.descendantsOfType("method")[0] as RbNode;
  const raise = raisesIn(method)[0];
  if (raise === undefined) {
    throw new Error("the method has no raise");
  }
  const read = classesRaisedAgain(raise, method, RUBY_EXCEPTIONS, db);
  return read === null
    ? null
    : {
        classes: read.classes.map((one) => one.name),
        someUnread: read.someUnread,
      };
}

describe("the Ruby rescues a raise goes into, and the lines it jumps over", () => {
  /** For each raise in the method, in order, the rescues that may catch it. */
  async function catchersOfEachRaise(body: string): Promise<unknown[]> {
    const root = (await parseRuby(`def show\n${body}\nend\n`))
      .rootNode as unknown as RbNode;
    const method = root.descendantsOfType("method")[0] as RbNode;
    const catchers = catchersIn(method);
    return root
      .descendantsOfType("call")
      .filter((node) => field(node as RbNode, "method")?.text === "raise")
      .map((raise) =>
        (catchers?.(raise as RbNode) ?? []).map(
          ({ handlers, surely, skipped }) => ({ handlers, surely, skipped }),
        ),
      );
  }

  it("skips the rest of the body, leaves a raise in a lambda or the else alone, and skips nothing past a modifier", async () => {
    const raises = await catchersOfEachRaise(
      [
        "begin",
        "  if bad",
        '    raise ArgumentError, "bad"',
        "  end",
        "  save",
        '  check = -> { raise ArgumentError, "later" }',
        "rescue ArgumentError",
        "  nil",
        "else",
        '  raise ArgumentError, "late"',
        "end",
        'value = (raise ArgumentError, "inline") rescue nil',
      ].join("\n"),
    );

    expect(raises).toEqual([
      [{ handlers: [0], surely: true, skipped: { start: 5, end: 7 } }],
      [],
      [],
      [{ handlers: [0], surely: true, skipped: undefined }],
    ]);
  });
});
