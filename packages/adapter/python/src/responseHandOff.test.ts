import { describe, expect, it } from "vitest";

import { field } from "./ast.js";
import { parsePython } from "./parser.js";
import { invocationSites } from "./paths/effects.js";
import { raisesOnFailure } from "./responseHandOff.js";

import type { PyNode } from "./parser.js";

/** The text of each raising call found in a function whose request is `client.get(url)`, read without facts. */
async function raisesWithoutFacts(
  ...lines: readonly string[]
): Promise<string[]> {
  const tree = await parsePython(
    ["def load():", ...lines.map((line) => `    ${line}`)].join("\n"),
  );
  const load = tree.rootNode.namedChildren[0] as PyNode;
  const request = load
    .descendantsOfType("call")
    .find(
      (call) => call !== null && field(call, "function")?.text === "client.get",
    );
  return raisesOnFailure(invocationSites(load), {
    request: request as PyNode,
    response: {},
    bodyMethods: ["json"],
    raisesOnFailure: {
      method: "raise_for_status",
      passes: [100, 399],
      raises: "client.HTTPError",
    },
    statusMember: "status_code",
    facts: undefined,
    readHelper: () => [],
  }).map(({ statement }) => statement.text);
}

describe("a raise for a failed response, read without the facts of a run", () => {
  it("is found on the request call itself", async () => {
    expect(
      await raisesWithoutFacts("client.get(url).raise_for_status()"),
    ).toEqual(["client.get(url).raise_for_status()"]);
  });

  it("is left out on a variable, since nothing says what the variable is", async () => {
    expect(
      await raisesWithoutFacts(
        "with client.get(url) as response:",
        "    response.raise_for_status()",
      ),
    ).toEqual([]);
  });
});
