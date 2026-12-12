import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { field, readCallArgs } from "./ast.js";
import {
  collectFileConstants,
  emitConstantBindings,
} from "./facts/constants.js";
import { emitValueFacts } from "./facts/values.js";
import { classesListedIn } from "./listedClasses.js";
import { parseRuby } from "./parser.js";
import { nestingAt } from "./scope.js";
import { bindEvaluator, methodDefinitionsIn } from "./values/evaluator.js";

import type { RbNode } from "./parser.js";

async function listedFrom(
  source: string,
  options: { acceptStrings?: boolean } = {},
): Promise<{ names: string[]; someUnread: boolean }> {
  const root = (await parseRuby(source)).rootNode as unknown as RbNode;
  const db = new Database();
  emitValueFacts(db, "f.rb", root);
  emitConstantBindings(db, [collectFileConstants("f.rb", root)]);
  bindEvaluator(db, {
    files: [{ file: "f.rb", root }],
    definitions: methodDefinitionsIn("f.rb", root),
  });
  const call = root
    .descendantsOfType("call")
    .find((node) => field(node, "method")?.text === "rescue_from");
  if (call === undefined) {
    throw new Error("no rescue_from call in fixture");
  }
  const args = readCallArgs(field(call, "arguments")).positional;
  const result = classesListedIn(args, nestingAt(call), db, options);
  return {
    names: result.refs.map((ref) => ref.candidates[0] ?? ref.text),
    someUnread: result.someUnread,
  };
}

describe("classesListedIn", () => {
  it("resolves a splatted constant array with .freeze, .dup and .uniq", async () => {
    expect(
      await listedFrom(`
module Net
  class Timeout < StandardError; end
  class Reset < StandardError; end
  ERRORS = [Timeout, Reset].uniq.freeze
end
rescue_from(*Net::ERRORS)
`),
    ).toEqual({
      names: ["Net::Timeout", "Net::Reset"],
      someUnread: false,
    });
  });

  it("resolves concatenated constant arrays with +, | and nested splats", async () => {
    expect(
      await listedFrom(`
module Client
  class Timeout < StandardError; end
  ERRORS = [Timeout].freeze
end

module Server
  class Overload < StandardError; end
  ERRORS = [Overload].freeze
end

ALL_PLUS = (Client::ERRORS + Server::ERRORS).freeze

rescue_from(*ALL_PLUS)
`),
    ).toEqual({
      names: ["Client::Timeout", "Server::Overload"],
      someUnread: false,
    });

    expect(
      await listedFrom(`
A = [KeyError].freeze
B = [IOError].freeze
ALL = A | B
rescue_from(*ALL)
`),
    ).toEqual({
      names: ["KeyError", "IOError"],
      someUnread: false,
    });

    expect(
      await listedFrom(`
A = [KeyError].freeze
ALL = [*A, IOError].freeze
rescue_from(*ALL)
`),
    ).toEqual({
      names: ["KeyError", "IOError"],
      someUnread: false,
    });
  });

  it("resolves inline splatted array and concatenated expressions directly", async () => {
    expect(
      await listedFrom(`
A = [KeyError].freeze
B = [IOError].freeze
rescue_from(*(A + B))
`),
    ).toEqual({
      names: ["KeyError", "IOError"],
      someUnread: false,
    });

    expect(
      await listedFrom(`
rescue_from(*[KeyError, IOError].freeze)
`),
    ).toEqual({
      names: ["KeyError", "IOError"],
      someUnread: false,
    });
  });

  it("keeps the classes it can read when one side of a concatenation is unread", async () => {
    expect(
      await listedFrom(`
KNOWN = [KeyError].freeze
ALL = (KNOWN + ExternalGem::ERRORS).freeze
rescue_from(*ALL)
`),
    ).toEqual({
      names: ["KeyError"],
      someUnread: true,
    });
  });

  it("stops on cyclic splats and cyclic concatenations without looping", async () => {
    expect(
      await listedFrom(`
A = [*B, KeyError]
B = [*A, IOError]
rescue_from(*A)
`),
    ).toEqual({
      names: ["IOError", "KeyError"],
      someUnread: true,
    });

    expect(
      await listedFrom(`
A = A + [KeyError]
rescue_from(*A)
`),
    ).toEqual({
      names: ["KeyError"],
      someUnread: true,
    });
  });

  it("reads string class names when acceptStrings is enabled", async () => {
    expect(
      await listedFrom(
        `
ERRORS = ["ActiveRecord::RecordNotFound", KeyError].freeze
rescue_from(*ERRORS)
`,
        { acceptStrings: true },
      ),
    ).toEqual({
      names: ["ActiveRecord::RecordNotFound", "KeyError"],
      someUnread: false,
    });
  });
});
