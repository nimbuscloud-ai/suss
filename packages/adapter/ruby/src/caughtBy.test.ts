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
import { readGemfileLock } from "./gemfileLock.js";
import { parseRuby } from "./parser.js";
import { factsForFile } from "./project.js";
import { raisesIn } from "./raises.js";
import { returnTerminal } from "./responseStatus.js";
import { bindEvaluator, methodDefinitionsIn } from "./values/evaluator.js";

import type { GemfileLock } from "./gemfileLock.js";
import type { RubyPack } from "./pack.js";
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

/** The same, for `show` written in a class after `prelude`, read with the facts a run with these packs states. */
async function leavesWithPacks(
  body: string,
  raised: string,
  packs: readonly RubyPack[],
  prelude = "",
  lock: GemfileLock | null = null,
): Promise<string> {
  const root = (
    await parseRuby(`class Orders\n${prelude}\ndef show\n${body}\nend\nend\n`)
  ).rootNode as unknown as RbNode;
  const db = factsForFile({ file: "f.rb", root, packs, lock });
  return leavesIn(root, raised, RUBY_EXCEPTIONS, db);
}

function leavesIn(
  root: RbNode,
  raised: string,
  exceptions: RunExceptions,
  facts?: Database,
): string {
  const method = root
    .descendantsOfType("method")
    .find((one) => field(one as RbNode, "name")?.text === "show") as RbNode;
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

const ROLLBACK = "ActiveRecord::Rollback";

const TRANSACTIONS: RubyPack = {
  name: "transactions",
  protocol: "postgresql",
  discovery: [],
  suppressingCalls: [
    { method: "transaction", classes: [ROLLBACK] },
    { method: "with_lock", classes: [ROLLBACK] },
  ],
};

describe("a call a pack lists as rescuing what its block raises", () => {
  it.each([
    ["no", ROLLBACK, "transaction do\n  read\nend"],
    ["no", ROLLBACK, "Order.transaction { read }"],
    ["no", ROLLBACK, "order.transaction(requires_new: true) do\n  read\nend"],
    ["no", ROLLBACK, "Order.transaction do\n  items.each { |item| read }\nend"],
    ["no", ROLLBACK, "order.with_lock do\n  read\nend"],
    ["yes", "KeyError", "Order.transaction do\n  read\nend"],
    ["yes", ROLLBACK, "Order.transaction(read)"],
    ["yes", ROLLBACK, "Order.transaction do\n  save\nend\nread"],
  ])("lets %s out when it raises %s in %j", async (answer, raised, body) => {
    expect(await leavesWithPacks(body, raised, [TRANSACTIONS])).toBe(answer);
  });

  it("is a call like any other when no pack lists it", async () => {
    expect(
      await leavesWithPacks("Order.transaction do\n  read\nend", ROLLBACK, []),
    ).toBe("yes");
  });

  it("reads a project's own method of the same name as that method", async () => {
    const own = "def transaction\n  log\n  yield\nend";
    expect(
      await leavesWithPacks(
        "transaction do\n  read\nend",
        ROLLBACK,
        [TRANSACTIONS],
        own,
      ),
    ).toBe("yes");
  });

  it("records the classes the pack lists on the call's clause", async () => {
    const root = (
      await parseRuby(
        "def show\n  Order.transaction do\n    read\n  end\nend\n",
      )
    ).rootNode as unknown as RbNode;
    const facts = factsForFile({ file: "f.rb", root, packs: [TRANSACTIONS] });
    const method = root.descendantsOfType("method")[0] as RbNode;
    const read = root
      .descendantsOfType("identifier")
      .find((node) => node?.text === "read") as RbNode;
    expect(handlersIn(method, RUBY_EXCEPTIONS, facts)(read)).toMatchObject([
      { clauses: [{ catches: [ROLLBACK] }] },
    ]);
  });
});

describe("ActiveSupport's suppress, which rescues the classes it's given", () => {
  it.each([
    ["no", "KeyError", "suppress(KeyError) { read }"],
    ["no", "KeyError", "suppress(IOError, KeyError) do\n  read\nend"],
    ["no", "IOError", "suppress(IOError, KeyError) do\n  read\nend"],
    ["yes", "KeyError", "suppress(IOError) { read }"],
    ["yes", "KeyError", "logger.suppress(KeyError) { read }"],
    ["yes", "KeyError", "suppress(KeyError)\nread"],
  ])("lets %s out when it raises %s in %j", async (answer, raised, body) => {
    expect(await leavesWithPacks(body, raised, [])).toBe(answer);
  });

  it("reads classes spread from a splatted constant", async () => {
    const errors = "ERRORS = [IOError, KeyError].freeze";
    expect(
      await leavesWithPacks(
        "suppress(*ERRORS) { read }",
        "KeyError",
        [],
        errors,
      ),
    ).toBe("no");
    expect(
      await leavesWithPacks(
        "suppress(*ERRORS) { read }",
        "TypeError",
        [],
        errors,
      ),
    ).toBe("yes");
  });

  it("covers a project method that runs its block inside it", async () => {
    const quietly = "def quietly\n  suppress(KeyError) { yield }\nend";
    const body = "quietly do\n  read\nend";
    expect(await leavesWithPacks(body, "KeyError", [], quietly)).toBe("no");
    expect(await leavesWithPacks(body, "IOError", [], quietly)).toBe("yes");
  });

  it("reads the classes off the call a wrapper hands its block on to", async () => {
    const quietly = "def quietly(&block)\n  suppress(KeyError, &block)\nend";
    const body = "quietly do\n  read\nend";
    expect(await leavesWithPacks(body, "KeyError", [], quietly)).toBe("no");
    expect(await leavesWithPacks(body, "IOError", [], quietly)).toBe("yes");
  });

  it("reads a project's own method of the same name as that method", async () => {
    const own = "def suppress(*classes)\n  yield\nend";
    expect(
      await leavesWithPacks("suppress(KeyError) { read }", "KeyError", [], own),
    ).toBe("yes");
  });
});

describe("a project method that runs its block under a call that rescues what the block raises", () => {
  const atomically = (...lines: string[]) =>
    ["def atomically(&block)", ...lines.map((line) => `  ${line}`), "end"].join(
      "\n",
    );

  it.each([
    ["yield", atomically("Order.transaction do", "  yield", "end")],
    ["block.call", atomically("Order.transaction { block.call }")],
    ["block.()", atomically("Order.transaction { block.() }")],
    ["block[]", atomically("Order.transaction { block[] }")],
    ["block.yield", atomically("Order.transaction { block.yield }")],
    ["block&.call", atomically("Order.transaction { block&.call }")],
    ["&block", atomically("Order.transaction(&block)")],
    ["&", "def atomically(&)\n  Order.transaction(&)\nend"],
    ["...", "def atomically(...)\n  Order.transaction(...)\nend"],
    ["a lock", atomically("order.with_lock { yield }")],
  ])(
    "stops what the block raises when it runs it with %s",
    async (_, prelude) => {
      const body = "atomically do\n  read\nend";
      expect(
        await leavesWithPacks(body, ROLLBACK, [TRANSACTIONS], prelude),
      ).toBe("no");
      expect(
        await leavesWithPacks(body, "KeyError", [TRANSACTIONS], prelude),
      ).toBe("yes");
    },
  );

  it("composes hop by hop", async () => {
    const prelude = [
      atomically("Order.transaction { yield }"),
      "def settle",
      "  atomically { yield }",
      "end",
      "def close_out(&block)",
      "  settle(&block)",
      "end",
    ].join("\n");
    expect(
      await leavesWithPacks(
        "close_out do\n  read\nend",
        ROLLBACK,
        [TRANSACTIONS],
        prelude,
      ),
    ).toBe("no");
  });

  it("stops only what every run of the block is stopped from raising", async () => {
    const prelude = atomically(
      "Order.transaction { yield }",
      `suppress(KeyError, ${ROLLBACK}) { yield }`,
    );
    const body = "atomically do\n  read\nend";
    expect(await leavesWithPacks(body, ROLLBACK, [TRANSACTIONS], prelude)).toBe(
      "no",
    );
    expect(
      await leavesWithPacks(body, "KeyError", [TRANSACTIONS], prelude),
    ).toBe("yes");
  });

  it.each([
    ["the parent first", "StandardError", "KeyError"],
    ["the parent second", "KeyError", "StandardError"],
  ])(
    "stops a class one run stops by name and the other by its parent, with %s",
    async (_, first, second) => {
      const prelude = atomically(
        `suppress(${first}) { yield }`,
        `suppress(${second}) { yield }`,
      );
      const body = "atomically do\n  read\nend";
      expect(await leavesWithPacks(body, "KeyError", [], prelude)).toBe("no");
      expect(await leavesWithPacks(body, "IOError", [], prelude)).toBe("yes");
    },
  );

  it("stops it at a call nested in another call of the same method", async () => {
    const prelude = atomically("Order.transaction { yield }");
    const body = "atomically do\n  atomically do\n    read\n  end\nend";
    expect(await leavesWithPacks(body, ROLLBACK, [TRANSACTIONS], prelude)).toBe(
      "no",
    );
    expect(
      await leavesWithPacks(body, "KeyError", [TRANSACTIONS], prelude),
    ).toBe("yes");
  });

  it("reads a method that runs its block under a call of itself by the other calls around the run", async () => {
    const prelude = atomically("Order.transaction { atomically { yield } }");
    const body = "atomically do\n  read\nend";
    expect(await leavesWithPacks(body, ROLLBACK, [TRANSACTIONS], prelude)).toBe(
      "no",
    );
    expect(
      await leavesWithPacks(body, "KeyError", [TRANSACTIONS], prelude),
    ).toBe("yes");
  });

  it.each([
    ["outside the call", atomically("Order.transaction { log }", "yield")],
    [
      "both inside and outside it",
      atomically("Order.transaction { yield }", "yield"),
    ],
    ["inside a call that isn't listed", atomically("items.each { yield }")],
    ["in a block it hands on to an unlisted call", atomically("run(&block)")],
  ])("doesn't count when it runs the block %s", async (_, prelude) => {
    expect(
      await leavesWithPacks(
        "atomically do\n  read\nend",
        ROLLBACK,
        [TRANSACTIONS],
        prelude,
      ),
    ).toBe("yes");
  });
});

describe("a call a pack lists from a version of a gem", () => {
  const FIND_OR_CREATE: RubyPack = {
    ...TRANSACTIONS,
    suppressingCalls: [
      ...(TRANSACTIONS.suppressingCalls ?? []),
      {
        method: "find_or_create_by",
        classes: [ROLLBACK],
        from: { gem: "activerecord", version: "7.2" },
      },
    ],
  };
  const lockedAt = (version: string) =>
    readGemfileLock(
      [
        "GEM",
        "  remote: https://rubygems.org/",
        "  specs:",
        `    activerecord (${version})`,
        "",
        "DEPENDENCIES",
        "  activerecord",
        "",
      ].join("\n"),
    );
  const body = "Order.find_or_create_by(name: name) do\n  read\nend";
  const reason =
    "suss couldn't read which version of activerecord the project locks, and only 7.2 and later stop ActiveRecord::Rollback raised in the block of find_or_create_by";

  it.each([
    ["yes", "6.1.7.10"],
    ["no", "7.2.3.1"],
    ["no", "8.1.4"],
  ])("lets %s out with the gem locked at %s", async (answer, version) => {
    expect(
      await leavesWithPacks(
        body,
        ROLLBACK,
        [FIND_OR_CREATE],
        "",
        lockedAt(version),
      ),
    ).toBe(answer);
  });

  it("may stop it when the project has no Gemfile.lock, or one without the gem", async () => {
    expect(await leavesWithPacks(body, ROLLBACK, [FIND_OR_CREATE])).toBe(
      "maybe",
    );
    const other = readGemfileLock("GEM\n  specs:\n    rack (3.1.0)\n");
    expect(
      await leavesWithPacks(body, ROLLBACK, [FIND_OR_CREATE], "", other),
    ).toBe("maybe");
  });

  it("says why on the handler it may not stop it at", async () => {
    const root = (await parseRuby(`def show\n${body}\nend\n`))
      .rootNode as unknown as RbNode;
    const facts = factsForFile({
      file: "f.rb",
      root,
      packs: [FIND_OR_CREATE],
    });
    const method = root.descendantsOfType("method")[0] as RbNode;
    const read = root
      .descendantsOfType("identifier")
      .find((node) => node?.text === "read") as RbNode;
    expect(handlersIn(method, RUBY_EXCEPTIONS, facts)(read)).toMatchObject([
      { clauses: [{ catches: [ROLLBACK] }], thrown: "may", reason },
    ]);
  });

  it("walks a raise it may not stop into its own handler, and on into the rescue around it", async () => {
    const source = [
      "def show",
      "begin",
      "  Order.find_or_create_by(name: name) do",
      "    raise ActiveRecord::Rollback if bad",
      "  end",
      "rescue StandardError",
      "  nil",
      "end",
      "end",
    ].join("\n");
    const root = (await parseRuby(source)).rootNode as unknown as RbNode;
    const facts = factsForFile({
      file: "f.rb",
      root,
      packs: [FIND_OR_CREATE],
    });
    const method = root.descendantsOfType("method")[0] as RbNode;
    const calls = root.descendantsOfType("call") as RbNode[];
    const raise = calls.find((node) => field(node, "method")?.text === "raise");
    const call = calls.find(
      (node) => field(node, "method")?.text === "find_or_create_by",
    );
    const begin = root.descendantsOfType("begin")[0] as RbNode;
    expect(
      catchersIn(method, RUBY_EXCEPTIONS, facts)?.(raise as RbNode),
    ).toMatchObject([
      { site: call?.id, handlers: [0], surely: false },
      { site: begin.id, handlers: [0], surely: false },
    ]);
  });

  it("passes the doubt to a project method that runs its block inside the call", async () => {
    const prelude =
      "def ensure_order\n  Order.find_or_create_by(id: 1) { yield }\nend";
    const wrapped = "ensure_order do\n  read\nend";
    expect(
      await leavesWithPacks(wrapped, ROLLBACK, [FIND_OR_CREATE], prelude),
    ).toBe("maybe");
    expect(
      await leavesWithPacks(
        wrapped,
        ROLLBACK,
        [FIND_OR_CREATE],
        prelude,
        lockedAt("8.0.5"),
      ),
    ).toBe("no");
  });

  it("drops the doubt where a call around the same run surely stops it", async () => {
    const prelude = [
      "def ensure_order",
      "  Order.transaction do",
      "    Order.find_or_create_by(id: 1) { yield }",
      "  end",
      "end",
    ].join("\n");
    expect(
      await leavesWithPacks(
        "ensure_order do\n  read\nend",
        ROLLBACK,
        [FIND_OR_CREATE],
        prelude,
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
    ...["next", "break"].map((jump): [string, string] => [
      "maybe",
      `error = nil\nitems.each do |item|\n  read\nrescue KeyError => e\n  error = e\n  ${jump}\nend\nraise error if error`,
    ]),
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
  async function catchersOfEachRaise(
    body: string,
    packs: RubyPack[] = [],
    after = "",
  ): Promise<unknown[]> {
    const root = (await parseRuby(`def show\n${body}\nend\n${after}`))
      .rootNode as unknown as RbNode;
    const method = root.descendantsOfType("method")[0] as RbNode;
    const facts = factsForFile({ file: "f.rb", root, packs });
    const catchers = catchersIn(method, RUBY_EXCEPTIONS, facts);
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

  it("goes into the call that surely stops the raise, skipping the rest of its block, and no rescue outside it", async () => {
    const raises = await catchersOfEachRaise(
      [
        "begin",
        "  Ledger.transaction do",
        "    raise ActiveRecord::Rollback unless ok",
        "    save",
        "    raise KeyError if missing",
        "  end",
        "rescue StandardError",
        "  nil",
        "end",
      ].join("\n"),
      [TRANSACTIONS],
    );

    expect(raises).toEqual([
      [{ handlers: [0], surely: true, skipped: { start: 5, end: 6 } }],
      [{ handlers: [0], surely: true, skipped: { start: 7, end: 7 } }],
    ]);
  });

  it("skips nothing in the block of a project method, which may run it again", async () => {
    const raises = await catchersOfEachRaise(
      [
        "atomically do",
        "  raise ActiveRecord::Rollback unless ok",
        "  save",
        "end",
      ].join("\n"),
      [TRANSACTIONS],
      "def atomically\n  Ledger.transaction { yield }\nend\n",
    );

    expect(raises).toEqual([
      [{ handlers: [0], surely: true, skipped: undefined }],
    ]);
  });
});
