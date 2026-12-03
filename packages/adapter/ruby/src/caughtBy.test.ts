import { describe, expect, it } from "vitest";

import { raiseLeaves } from "@suss/extractor";

import { handlersIn, underHandlers } from "./caughtBy.js";
import { RUBY_EXCEPTIONS, RunExceptions } from "./exceptionClasses.js";
import { parseRuby } from "./parser.js";
import { returnTerminal } from "./responseStatus.js";

import type { RbNode } from "./parser.js";

/** Whether what `read` raises gets out of the method it is called in. */
async function leaves(
  body: string,
  raised = "KeyError",
  exceptions: RunExceptions = RUBY_EXCEPTIONS,
): Promise<string> {
  const root = (await parseRuby(`def show\n${body}\nend\n`))
    .rootNode as unknown as RbNode;
  const method = root.descendantsOfType("method")[0] as RbNode;
  const read = root
    .descendantsOfType("identifier")
    .find((node) => node?.text === "read") as RbNode;
  const exception = exceptions.read({ text: raised, candidates: [raised] });
  return raiseLeaves({
    terminal: returnTerminal({ start: 1, end: 1 }),
    ...underHandlers([handlersIn(method, exceptions)(read)], exception),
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
      { clauses: [{ catches: ["Shop::Missing"] }] },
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
