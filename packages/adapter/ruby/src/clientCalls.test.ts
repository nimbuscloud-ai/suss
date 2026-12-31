import { describe, expect, it, vi } from "vitest";

import {
  evalPredicate,
  fieldsWithDefault,
  neededKeys,
  optionalShape,
  replacePredicateRefs,
  shapeWhereSent,
} from "@suss/behavioral-ir";
import { Database, profileEvaluationAsync } from "@suss/datalog";
import { argumentsLeftAloneBy, assessConfidence } from "@suss/extractor";
import {
  constructedFrom,
  httpRequests,
  imported,
  requestRecognizersOf,
  verbs,
} from "@suss/recognize";
import { spanOfKey } from "@suss/resolution";

import {
  hostArguments,
  httpClientTestPack,
  requestCalls,
  wrappedUrls,
} from "./__fixtures__/httpClientRequests.js";
import { clientCallUnits } from "./clientCalls.js";
import { createFileCache, discoverUnits } from "./discovery.js";
import {
  collectFileConstants,
  emitConstantBindings,
} from "./facts/constants.js";
import { emitValueFacts } from "./facts/values.js";
import { parseRuby } from "./parser.js";
import { bindResponseClasses } from "./paths/statusClasses.js";
import { emitPresenceMethodFacts } from "./presence.js";
import { bindEvaluator, methodDefinitionsIn } from "./values/evaluator.js";

import type { TypeShape, ValueRef } from "@suss/behavioral-ir";
import type {
  RawBranch,
  RawCodeStructure,
  RawCondition,
} from "@suss/extractor";
import type { HttpRequests } from "@suss/recognize";
import type { RubyPack } from "./pack.js";
import type { RbNode } from "./parser.js";

const PACK = httpClientTestPack();

const FILE = "app/clients/order_client.rb";

/** The file's tree, with the facts a run of these packs states about it. */
async function factsFor(
  source: string,
  packs: readonly RubyPack[] = [],
): Promise<{ root: RbNode; facts: Database }> {
  const tree = await parseRuby(source);
  const facts = new Database();
  emitValueFacts(facts, FILE, tree.rootNode);
  emitConstantBindings(facts, [collectFileConstants(FILE, tree.rootNode)]);
  bindEvaluator(
    facts,
    {
      files: [{ file: FILE, root: tree.rootNode }],
      definitions: methodDefinitionsIn(FILE, tree.rootNode),
    },
    argumentsLeftAloneBy(packs),
  );
  bindResponseClasses(facts, packs);
  emitPresenceMethodFacts(
    facts,
    packs.map(({ presenceMethods = {} }) => presenceMethods),
  );
  return { root: tree.rootNode, facts };
}

async function unitsIn(
  source: string,
  requests: readonly HttpRequests[] = requestCalls(),
): Promise<RawCodeStructure[]> {
  return unitsOf(source, httpClientTestPack(requests));
}

async function unitsOf(
  source: string,
  ...packs: RubyPack[]
): Promise<RawCodeStructure[]> {
  const { root, facts } = await factsFor(source, packs);
  return clientCallUnits(root, packs, { filePath: FILE, facts });
}

/** The sets of keys a caller needs one of, off this member of the response. */
function keysNeededIn(
  unit: RawCodeStructure | undefined,
  member: string,
): string[][] {
  const reads = unit?.branches[0]?.expectedInput;
  const body = reads?.type === "record" ? reads.properties[member] : undefined;
  return body?.type === "record" ? neededKeys(body) : [["nothing read"]];
}

/** The response fields a caller has a default for, each choice as `a|b.c`. */
function choicesWithDefaultIn(unit: RawCodeStructure | undefined): string[] {
  const reads = unit?.branches[0]?.expectedInput ?? { type: "unknown" };
  return fieldsWithDefault(reads).map((paths) =>
    paths.map((path) => path.join(".")).join("|"),
  );
}

/** Each branch of a unit as its terminal kind and the conditions on it. */
function outline(unit: RawCodeStructure | undefined): string[] {
  return (unit?.branches ?? []).map(
    (branch) =>
      `${branch.terminal.kind} ${branch.conditions
        .map((condition) => `${condition.polarity} ${condition.sourceText}`)
        .join(" & ")}`,
  );
}

/** Each branch as `outline` gives it, with the calls that run on it. */
function withCalls(unit: RawCodeStructure | undefined): string[] {
  return outline(unit).map((line, at) => {
    const effects = unit?.branches[at]?.effects ?? [];
    const calls = effects.flatMap((effect) =>
      effect.type === "invocation" ? [effect.callee] : [],
    );
    return `${line} | ${calls.join(", ")}`;
  });
}

/** Each branch as `outline` gives it, with the fields of the body that are read on it. */
function withReads(unit: RawCodeStructure | undefined): string[] {
  return outline(unit).map((line, at) => {
    const reads = unit?.branches[at]?.expectedInput;
    const body = reads?.type === "record" ? reads.properties["body"] : null;
    const fields = body?.type === "record" ? Object.keys(body.properties) : [];
    return `${line} | ${fields.join(", ")}`;
  });
}

/** The method and path of the first unit. */
function boundary(units: RawCodeStructure[]): {
  method: string | null;
  path: string | null;
} {
  const semantics = units[0]?.boundaryBinding?.semantics;
  if (semantics?.name !== "rest") {
    throw new Error(
      `expected a REST boundary, got ${JSON.stringify(semantics)}`,
    );
  }
  return { method: semantics.method, path: semantics.path };
}

/** Every unit's REST path, sorted, with the empty string for a unit bound to something else. */
function paths(units: RawCodeStructure[]): string[] {
  return units
    .map((unit) => {
      const semantics = unit.boundaryBinding?.semantics;
      return semantics?.name === "rest" ? (semantics.path ?? "") : "";
    })
    .sort();
}

describe("a method whose request comes from its parameters", () => {
  it("says which value of the parameter picks each request, and lists the parameters with their defaults", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def send_it(url, verb = :get)",
        "    if verb == :post",
        "      HttpClient.post(url)",
        "    else",
        "      HttpClient.get(url)",
        "    end",
        "  end",
        "end",
      ].join("\n"),
    );
    const verbIsPost = {
      type: "comparison",
      left: { type: "input", inputRef: "verb", path: [] },
      op: "eq",
      right: { type: "literal", value: "post" },
    };
    const urlHost = {
      type: "derived",
      from: { type: "input", inputRef: "url", path: [] },
      derivation: { type: "propertyAccess", property: "host" },
    };

    expect(
      units.map((unit) => ({
        host: unit.bindingFrom?.host,
        when: unit.bindingFrom?.when?.map((one) => [
          one.polarity,
          one.structured,
        ]),
      })),
    ).toEqual([
      { host: [urlHost], when: [["positive", verbIsPost]] },
      { host: [urlHost], when: [["negative", verbIsPost]] },
    ]);
    expect(units[0]?.parameters).toEqual([
      { name: "url", position: 0, role: "url", typeText: null },
      {
        name: "verb",
        position: 1,
        role: "verb",
        typeText: null,
        default: { type: "literal", value: "get" },
      },
    ]);
  });

  it("says which value of the parameter picks each request when a case on it picks one", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def send_it(url, verb = :get)",
        "    case verb",
        "    when :get then HttpClient.get(url)",
        "    when :post, :create then HttpClient.post(url)",
        "    end",
        "  end",
        "end",
      ].join("\n"),
    );
    const verbIs = (value: string) => ({
      type: "comparison",
      left: { type: "input", inputRef: "verb", path: [] },
      op: "eq",
      right: { type: "literal", value },
    });

    expect(
      units.map((unit) => [
        boundary([unit]).method,
        unit.bindingFrom?.when?.map((one) => [one.polarity, one.structured]),
      ]),
    ).toEqual([
      ["GET", [["positive", verbIs("get")]]],
      [
        "POST",
        [
          [
            "positive",
            {
              type: "compound",
              op: "or",
              operands: [verbIs("post"), verbIs("create")],
            },
          ],
        ],
      ],
    ]);
  });

  it("records nothing for a method with no parameters", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    HttpClient.get("https://api.example.com/orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(units[0]?.bindingFrom).toBeUndefined();
    expect(units[0]?.parameters).toEqual([]);
  });
});

const MEMBER_VALUES: Record<string, (status: number) => number | boolean> = {
  code: (status) => status,
  "success?": (status) => status >= 200 && status < 300,
};

/** The last member read, off a variable or off a call. */
function memberReadBy(ref: ValueRef): string {
  if (ref.type === "dependency") {
    return ref.accessChain.at(-1) ?? "";
  }
  return ref.type === "derived" && ref.derivation.type === "propertyAccess"
    ? ref.derivation.property
    : "";
}

/** Whether a response with this status can take a path under this condition. */
function allows(condition: RawCondition, status: number): boolean {
  if (condition.structured === null) {
    return true;
  }
  const settled = replacePredicateRefs(condition.structured, (ref) => {
    const value = MEMBER_VALUES[memberReadBy(ref)]?.(status);
    return value === undefined ? ref : { type: "literal", value };
  });
  const fails = condition.polarity === "positive" ? "false" : "true";
  return evalPredicate(settled, {}) !== fails;
}

/** Which of 200, 302, 404 and 500 can take each branch, as `return 200 302`. */
function statusesByPath(unit: RawCodeStructure | undefined): string[] {
  return (unit?.branches ?? []).map(({ terminal, conditions }) => {
    const allowed = [200, 302, 404, 500].filter((status) =>
      conditions.every((condition) => allows(condition, status)),
    );
    return [terminal.kind, ...allowed].join(" ");
  });
}

describe("a field read behind a test in the same statement", () => {
  const LIBRARY = httpClientTestPack(
    requestCalls({
      response: {
        statusCode: ["code"],
        success: ["success?"],
        body: ["body"],
        raisesOnFailure: {
          method: "check!",
          passes: [200, 299],
          raises: "HttpClient::Error",
        },
      },
    }),
  );
  const TITLE = 'JSON.parse(r.body)["title"]';

  async function readsIn(...body: string[]): Promise<string[]> {
    const units = await unitsOf(
      [
        "class ItemClient",
        "  def fetch(wanted)",
        '    r = HttpClient.get("/item")',
        ...body.map((line) => `    ${line}`),
        "  end",
        "  def ensure_ok(response)",
        "    response.check!",
        "  end",
        "end",
      ].join("\n"),
      LIBRARY,
    );
    return withReads(units[0]).sort();
  }

  /** The path that takes the arms together where they meet again, which has only what all of them do. */
  const REJOINED = "return  | ";
  const ON_SUCCESS = [
    REJOINED,
    "return negative r.success? | ",
    "return positive r.success? | title",
  ];

  it.each([
    ["a ternary", `r.success? ? ${TITLE} : nil`],
    ["a ternary that is assigned", `title = r.success? ? ${TITLE} : nil`],
    ["a ternary that is an argument", `puts(r.success? ? ${TITLE} : nil)`],
    ["an `&&`", `r.success? && ${TITLE}`],
    ["an `and`", `x = (r.success? and ${TITLE})`],
  ])("is on the path where %s lets it run", async (_title, line) => {
    expect(await readsIn(line, "nil")).toEqual(ON_SUCCESS);
  });

  it("is on the path where an `||` goes on to it", async () => {
    expect(await readsIn(`!r.success? || ${TITLE}`, "nil")).toEqual([
      REJOINED,
      "return negative !r.success? | title",
      "return positive !r.success? | ",
    ]);
  });

  it("is on the path both of two tests let it run on", async () => {
    expect(
      await readsIn(
        `r.code == 404 ? nil : (r.success? ? ${TITLE} : nil)`,
        "nil",
      ),
    ).toEqual([
      REJOINED,
      "return negative r.code == 404 & negative r.success? | ",
      "return negative r.code == 404 & positive r.success? | title",
      "return positive r.code == 404 | ",
    ]);
  });

  it("is found behind a test of something else", async () => {
    expect(
      await readsIn(`wanted ? (r.success? ? ${TITLE} : nil) : nil`, "nil"),
    ).toEqual([
      REJOINED,
      "return negative wanted | ",
      "return positive wanted & negative r.success? | ",
      "return positive wanted & positive r.success? | title",
    ]);
  });

  it("is on every path when the test isn't of the status", async () => {
    expect(await readsIn(`wanted ? ${TITLE} : nil`, "nil")).toEqual([
      "return  | title",
    ]);
  });

  it("comes after a call that raises for a failure", async () => {
    const raised = [
      "return positive r.check! | title",
      "throw negative r.check! | ",
    ];
    expect(await readsIn("r.check!", TITLE)).toEqual(raised);
    expect(await readsIn("if r.check!.nil?", "end", TITLE)).toEqual(raised);
    expect(await readsIn("title = [r.check!]", TITLE)).toEqual(raised);
  });

  it("comes after a helper that makes that call", async () => {
    expect(await readsIn("ensure_ok(r)", TITLE)).toEqual([
      "return positive response.check! | title",
      "throw negative response.check! | ",
    ]);
  });

  it("is on the failing path too when it comes before that call", async () => {
    expect(await readsIn(`title = ${TITLE}`, "r.check!", "title")).toEqual([
      "return positive r.check! | title",
      "throw negative r.check! | title",
    ]);
  });
});

describe("the ways a caller tests a status", () => {
  const LIBRARY: RubyPack = {
    ...httpClientTestPack(
      requestCalls({
        response: {
          statusCode: ["code"],
          success: ["success?"],
          body: ["body"],
        },
      }),
    ),
    responseClasses: {
      statusMember: "code",
      statuses: {
        "HttpClient::Success": [200, 299],
        "HttpClient::NotFound": [404, 404],
      },
    },
  };
  const GET = 'r = HttpClient.get("/item")';
  const ALL = "return 200 302 404 500";
  const MISSING_ONLY = ["return 404", "return 200 302 500"];
  const NOT_SUCCESS = ["return 302 404 500", "return 200"];

  async function statuses(...body: string[]): Promise<string[]> {
    const units = await unitsOf(
      [
        "class ItemClient",
        "  MISSING = [404, 410].freeze",
        "  FINE = (200..299).freeze",
        "  def fetch(other)",
        ...body.map((line) => `    ${line}`),
        "  end",
        "end",
      ].join("\n"),
      LIBRARY,
    );
    return statusesByPath(units[0]);
  }

  const guardedBy = (test: string) =>
    statuses(GET, `return nil if ${test}`, "r.body");

  it.each([
    "r.code == 404",
    'r.code == "404"',
    'r.code.to_i == 404 || r.code == "410"',
    "[404, 410].include?(r.code)",
    "[404, 410].member?(r.code.to_i)",
    "%w[404 410].include?(r.code)",
    "MISSING.include?(r.code)",
    "(404..410).cover?(r.code)",
    "(404...411).include?(r.code)",
    "(404..410) === r.code",
    "r.code.between?(404, 410)",
    "r.is_a?(HttpClient::NotFound)",
    "r.kind_of?(::HttpClient::NotFound)",
    "HttpClient::NotFound === r",
  ])("reads `%s` as a test for 404", async (test) => {
    expect(await guardedBy(test)).toEqual(MISSING_ONLY);
  });

  it.each([
    "!r.success?",
    "!(200..299).cover?(r.code)",
    "!FINE.cover?(r.code)",
    "(300..).cover?(r.code)",
    "!(..299).cover?(r.code)",
    "!r.is_a?(HttpClient::Success)",
  ])("reads `%s` as a test for anything but a success", async (test) => {
    expect(await guardedBy(test)).toEqual(NOT_SUCCESS);
  });

  it.each([
    "[404, other].include?(r.code)",
    "(other..410).cover?(r.code)",
    "(nil..nil).cover?(r.code)",
    "r.code.between?(404, other)",
    "r.is_a?(OtherClass)",
    "OtherClass === r",
  ])(
    "leaves `%s` unread, since suss can't tell what it tests",
    async (test) => {
      expect(await guardedBy(test)).toEqual([ALL, ALL]);
    },
  );

  it("reads a test of a local the status was copied into", async () => {
    expect(
      await statuses(
        GET,
        "status = r.code",
        "return nil if status == 404",
        "r.body",
      ),
    ).toEqual(MISSING_ONLY);
  });

  it("leaves a local that two statements set unread", async () => {
    expect(
      await statuses(
        GET,
        "status = r.code",
        "status = 1 if other",
        "return nil if status == 404",
        "r.body",
      ),
    ).toEqual(expect.arrayContaining([ALL]));
  });

  it.each([
    [["status = r.code if other"]],
    [["if other", "  status = r.code", "end"]],
    [["other && (status = r.code)"]],
    [["other.each { |one| status = r.code }"]],
    [["begin", "  other.call", "rescue", "  status = r.code", "end"]],
  ])(
    "leaves a local that %j may not set unread, since it can be nil",
    async (lines) => {
      const seen = await statuses(
        GET,
        ...lines,
        "return nil if status == 404",
        "r.body",
      );
      expect(new Set(seen)).toEqual(new Set([ALL]));
    },
  );

  it.each([
    [["begin", "  status = r.code", "end", "return nil if status == 404"]],
    [["return nil if (status = r.code) && status == 404"]],
    [
      [
        "if other",
        "  status = r.code",
        "  return nil if status == 404",
        "  return r.body",
        "end",
      ],
    ],
  ])("reads a local that %j sets before the test", async (lines) => {
    expect(await statuses(GET, ...lines, "r.body")).toEqual(
      expect.arrayContaining(["return 404"]),
    );
  });

  it("reads the ranges, constants and classes a `when` lists", async () => {
    expect(
      await statuses(
        GET,
        "case r.code",
        "when FINE then return r.body",
        "when 500.. then return other",
        "end",
        "nil",
      ),
    ).toEqual(["return 200", "return 500", "return 302 404"]);
    expect(
      await statuses(
        GET,
        "case r",
        "when HttpClient::Success then return r.body",
        "when HttpClient::NotFound then return nil",
        "end",
        "other",
      ),
    ).toEqual(["return 200", "return 404", "return 302 500"]);
  });

  it.each([
    [GET, "r.code == 404 ? nil : r.body"],
    [GET, "return r.code == 404 ? nil : r.body"],
    [GET, "found = r.code == 404 ? nil : r.body", "found"],
    [GET, "r.code == 404"],
    [GET, "return r.code == 404"],
  ])(
    "lists both ways through a test inside a statement (%#)",
    async (...body) => {
      expect(await statuses(...body)).toEqual(
        expect.arrayContaining(MISSING_ONLY),
      );
    },
  );

  it("lists both ways through a test on the call itself", async () => {
    expect(await statuses('HttpClient.get("/item").success?')).toEqual(
      expect.arrayContaining(["return 200", "return 302 404 500"]),
    );
  });

  it("keeps the arguments of two calls whose statuses one method tests", async () => {
    const units = await unitsOf(
      [
        "class ItemClient",
        "  def fetch",
        '    return 1 if HttpClient.get("/a").code.to_i == 404',
        '    return 2 if HttpClient.get("/b").code.to_i == 404',
        "    3",
        "  end",
        "end",
      ].join("\n"),
      LIBRARY,
    );

    expect(units).toHaveLength(2);
    for (const { branches } of units) {
      const [first, second] = (branches[1]?.conditions ?? []).map((one) =>
        JSON.stringify(one.structured),
      );
      expect(first).toContain("/a");
      expect(second).toContain("/b");
    }
  });

  it("reads a copy of a converted status, and a conversion of a copy", async () => {
    const guard = ["return nil if status == 404", "r.body"];
    expect(await statuses(GET, "status = r.code.to_i", ...guard)).toEqual(
      MISSING_ONLY,
    );
    expect(
      await statuses(
        GET,
        "status = r.code",
        "return nil if status.to_i == 404",
        "r.body",
      ),
    ).toEqual(MISSING_ONLY);
  });

  it.each([
    [
      "something other than the response",
      [GET, "status = other.code", "other.reload"],
    ],
    [
      "another response of the same name",
      [GET, "r = other.send_it", "status = r.code"],
    ],
    ["a status the method sets", [GET, "status = r.code", "r.code = 200"]],
  ])("leaves a copy of %s under the local's name", async (_, lines) => {
    const units = await unitsOf(
      [
        "class ItemClient",
        "  def fetch",
        "    other = make",
        ...lines.map((line) => `    ${line}`),
        "    return nil if status == 404",
        "    1",
        "  end",
        "end",
      ].join("\n"),
      LIBRARY,
    );

    expect(units[0]?.branches[0]?.conditions[0]?.structured).toMatchObject({
      left: { type: "unresolved", sourceText: "status" },
    });
  });

  it("reads a copy made before the method sends another request", async () => {
    expect(
      await statuses(
        GET,
        "status = r.code",
        "r = other.send_it",
        "return nil if status.to_i == 404",
        "1",
      ),
    ).toEqual(MISSING_ONLY);
  });

  it("lists both ways through a test an arm ends with", async () => {
    expect(
      await statuses("if other", `  ${GET}`, "  r.success?", "end"),
    ).toEqual(expect.arrayContaining(["return 200", "return 302 404 500"]));
  });

  it("makes one path of a method that returns the status", async () => {
    expect(await statuses(GET, "r.code")).toEqual([ALL]);
  });
});

describe("a method that calls a request method", () => {
  it("is a client of the boundary the call states", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    HttpClient.get("/orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(units).toHaveLength(1);
    expect(units[0]?.identity.exportPath).toEqual(["load"]);
    expect(boundary(units)).toEqual({ method: "GET", path: "/orders" });
  });

  it("reads the URL written under the keyword", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    HttpClient.get(url: "/orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(boundary(units).path).toBe("/orders");
  });

  it("is a client of both boundaries when it calls twice", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def sync",
        '    HttpClient.get("/orders")',
        '    HttpClient.post("/audit")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(
      units.map((unit) => {
        const semantics = unit.boundaryBinding?.semantics;
        return semantics?.name === "rest"
          ? `${semantics.method} ${semantics.path}`
          : "";
      }),
    ).toEqual(["GET /orders", "POST /audit"]);
  });

  it("reads a call on a value one of the library's builders made", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    conn = HttpClient.build(base: "https://api.example.com/v2")',
        '    conn.get("orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(boundary(units).path).toBe("/v2/orders");
  });

  it("takes a builder's bare host as no path at all", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    conn = HttpClient.build(base: "https://api.example.com/")',
        '    conn.get("/orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(boundary(units).path).toBe("/orders");
  });

  it("keeps the host of an absolute URL, from the call or from the builder", async () => {
    const units = await unitsIn(
      [
        "class SearchClient",
        "  def search(query)",
        '    HttpClient.get("https://www.example.net/customsearch/v1?q=#{query}")',
        "  end",
        "  def keys",
        '    conn = HttpClient.build(base: "https://keys.example.org")',
        '    conn.get("/auth/keys")',
        "  end",
        "  def mirror",
        '    conn = HttpClient.build(base: "https://keys.example.org/v2")',
        '    conn.get("https://mirror.example.org/auth/keys")',
        "  end",
        "  def local",
        '    HttpClient.get("/orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(
      units.map((unit) => {
        const semantics = unit.boundaryBinding?.semantics;
        return semantics?.name === "rest"
          ? [semantics.path, semantics.host ?? null]
          : null;
      }),
    ).toEqual([
      ["/customsearch/v1", "www.example.net"],
      ["/auth/keys", "keys.example.org"],
      ["/auth/keys", "mirror.example.org"],
      ["/orders", null],
    ]);
  });

  it("finds no path in a URL whose scheme and authority are both holes", async () => {
    const units = await unitsIn(
      [
        "class UploadCheck",
        "  def verify(upload)",
        '    HttpClient.get("#{scheme}:#{upload.url}")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(units).toHaveLength(1);
    expect(boundary(units)).toEqual({ method: "GET", path: null });
  });

  it("is a client with no path for a URL made only of holes", async () => {
    const units = await unitsIn(
      [
        "class ProxyClient",
        "  def get(base_url, path)",
        '    HttpClient.get("#{base_url}#{path}")',
        "  end",
        "  def get_under(base_url, path)",
        '    HttpClient.get("#{base_url}/#{path}")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(paths(units)).toEqual(["", ""]);
  });

  it("keeps a path made only of holes at a host suss read, from the call or from the builder", async () => {
    const units = await unitsIn(
      [
        "class KeyClient",
        "  def key(kid)",
        '    HttpClient.get("https://keys.example.com/#{kid}")',
        "  end",
        "  def key_on(kid)",
        '    conn = HttpClient.build(base: "https://keys.example.com/v1")',
        '    conn.get("#{kid}")',
        "  end",
        "  def key_anywhere(base, kid)",
        "    conn = HttpClient.build(base: base)",
        '    conn.get("#{kid}")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(
      units.map((unit) => {
        const semantics = unit.boundaryBinding?.semantics;
        return semantics?.name === "rest"
          ? [semantics.host ?? null, semantics.path]
          : null;
      }),
    ).toEqual([
      ["keys.example.com", "/{kid}"],
      ["keys.example.com", "/v1/{kid}"],
      [null, null],
    ]);
  });

  it("says nothing about a receiver the library did not build", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        "    conn = something_else",
        '    conn.get("/orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("says nothing about a builder call on another constant", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    conn = OtherClient.build(base: "/v2")',
        '    conn.get("/orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("says which members of the response mean what, when the pack said", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    HttpClient.get("/orders")',
        "  end",
        "end",
      ].join("\n"),
      requestCalls({
        response: {
          statusCode: ["status"],
          success: ["success?"],
          body: ["body"],
          failureDelivery: "response",
          redirectDelivery: "response",
        },
      }),
    );

    expect(units[0]).toMatchObject({
      statusAccessors: ["status"],
      successAccessors: ["success?"],
      bodyAccessors: ["body"],
      failureDelivery: "response",
      redirectDelivery: "response",
    });
  });

  it("records the body fields a caller reads, through whatever name it gives the parsed body", async () => {
    const units = await unitsIn(
      [
        "class InvoiceClient",
        "  PAYER = 'payer_name'",
        "",
        "  def named(id)",
        '    response = HttpClient.get("/invoices/#{id}")',
        "    invoice = JSON.parse(response.body)",
        "    invoice[PAYER]",
        "  end",
        "",
        "  def inline(id)",
        '    response = HttpClient.get("/receipts/#{id}")',
        "    JSON.parse(response.body, symbolize_names: true).fetch(:payer_name)",
        "  end",
        "",
        "  def nested(id)",
        '    response = HttpClient.get("/refunds/#{id}")',
        '    lines = JSON.parse(response.body)["lines"]',
        '    [lines.dig("first", "name"), response.status]',
        "  end",
        "",
        "  def parsed_by_the_client(id)",
        '    response = HttpClient.get("/credits/#{id}")',
        '    response.body["payer_name"]',
        "  end",
        "end",
      ].join("\n"),
      requestCalls({ response: { statusCode: ["status"], body: ["body"] } }),
    );

    expect(
      units.map(
        (unit) =>
          `${unit.identity.name}: ${JSON.stringify(unit.branches.map((branch) => branch.expectedInput ?? null))}`,
      ),
    ).toEqual([
      'named: [{"type":"record","properties":{"body":{"type":"record","properties":{"payer_name":{"type":"unknown"}}}}}]',
      'inline: [{"type":"record","properties":{"body":{"type":"record","properties":{"payer_name":{"type":"unknown"}}}}}]',
      'nested: [{"type":"record","properties":{"body":{"type":"record","properties":{"lines":{"type":"record","properties":{"first":{"type":"record","properties":{"name":{"type":"unknown"}},"nullSafe":true}}}}}}}]',
      'parsed_by_the_client: [{"type":"record","properties":{"body":{"type":"record","properties":{"payer_name":{"type":"unknown"}}}}}]',
    ]);
  });

  const unknown: TypeShape = { type: "unknown" };
  const record = (
    properties: Record<string, TypeShape>,
    more: { nullSafe?: true } = {},
  ): TypeShape => ({ type: "record", properties, ...more });

  it.each<[string, string[], Record<string, TypeShape>]>([
    [
      "what its variable is at that line",
      ['kind = body["kind"]', 'body = body["data"]'],
      { kind: unknown, data: record({ items: unknown }) },
    ],
    [
      "both of its values when an `if` may have unwrapped the body",
      ['kind = body["kind"]', 'body = body["data"] if is_wrapped'],
      {
        kind: unknown,
        data: record({ items: optionalShape(unknown) }, { nullSafe: true }),
        items: optionalShape(unknown),
      },
    ],
  ])("reads a body field off %s", async (_title, lines, properties) => {
    const [unit] = await unitsIn(
      [
        "class OrderClient",
        "  def load(is_wrapped)",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        ...lines.map((line) => `    ${line}`),
        '    [kind, body["items"]]',
        "  end",
        "end",
      ].join("\n"),
      requestCalls({ response: { statusCode: ["status"], body: ["body"] } }),
    );
    expect(unit?.branches.map((branch) => branch.expectedInput)).toEqual([
      record({ body: record(properties) }),
    ]);
  });

  it.each([
    ['body["message"]', [["message"]]],
    ['body["message"] || body["error"]', [["message", "error"]]],
    ['(body["message"] or body["error"])', [["message", "error"]]],
    ['body["message"] || "failed"', []],
    ['body["message"].to_s || body["error"]', [["message"]]],
    ['body["items"] ? 1 : 0', []],
    ['body["items"] && 1', []],
    ['body.fetch("message", "failed")', []],
    ['body.fetch("message") { "failed" }', []],
    ['body.fetch("message", body["error"])', [["message", "error"]]],
    ['body.fetch("message", body.fetch("error"))', [["error"]]],
    ['body.fetch("message") || "failed"', [["message"]]],
    ['HttpClient.fetch("/x", body["id"])', [["id"]]],
    ['body.fetch("error", {}).fetch("message", "failed")', []],
    ['body.fetch("error", {}).fetch("message")', [["error"]]],
    ['body.dig("error", "message") || "failed"', []],
    ['body["error"]["message"] || "failed"', [["error"]]],
  ])("needs of the body what %s can't do without", async (expression, keys) => {
    const [unit] = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        `    ${expression}`,
        "  end",
        "end",
      ].join("\n"),
      requestCalls({ response: { statusCode: ["status"], body: ["body"] } }),
    );
    expect(keysNeededIn(unit, "body")).toEqual(keys);
  });

  const loading = (lines: string, presenceMethods = {}) =>
    unitsOf(
      [
        "class OrderClient",
        "  def load(options)",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    m = "F"',
        lines,
        "    m",
        "  end",
        "end",
      ].join("\n"),
      {
        ...httpClientTestPack(
          requestCalls({
            response: { statusCode: ["status"], body: ["body"] },
          }),
        ),
        presenceMethods,
      },
    );

  /** What a client with these lines after the request needs of the body, on any of its paths. */
  const neededAfter = async (
    lines: string,
    presenceMethods?: Record<string, boolean>,
  ): Promise<string[]> => {
    const [unit] = await loading(lines, presenceMethods);
    const needed = (unit?.branches ?? []).flatMap(({ expectedInput }) => {
      const body =
        expectedInput?.type === "record"
          ? expectedInput.properties.body
          : undefined;
      return body?.type === "record" ? neededKeys(body) : [];
    });
    return [...new Set(needed.map((keys) => keys.join("|")))];
  };

  it.each([
    'if body["error"]\n m = body["error"]["message"]\nelsif body["message"]\n m = body["message"]\nend',
    'm = body["error"]["message"] if body["error"]',
    'unless body["error"].nil?\n m = body["error"]["message"]\nend',
    'if body.key?("error")\n m = body["error"]["message"]\nend',
    'unless body.key?("error")\n m = "G"\nelse\n m = body["error"]["message"]\nend',
    'return nil unless body.include?("error")\nm = body["error"]["message"]',
    'if body["error"].is_a?(Hash)\n m = body["error"]["message"]\nend',
    'if body.dig("error", "message")\n m = body["error"]["message"]\nend',
    'if body["error"] && options\n m = body["error"]["message"]\nend',
    'if body["error"]\n options.each { |one| m = body["error"]["message"] }\nend',
    'error = body["error"]\nif error\n m = error["message"]\nend',
    'error = body["error"]\nif error.is_a?(Hash)\n m = error["message"]\nelsif error.is_a?(String)\n m = error\nend',
    'if (error = body["error"])\n m = error["message"]\nend',
    'm = body.key?("error") ? body["error"]["message"] : "G"',
    'm = body["error"] && body["error"]["message"]',
    'case body["error"]\nwhen Hash\n m = body["error"]["message"]\nwhen String\n m = body["error"]\nend',
    'begin\n m = body.fetch("error").fetch("message")\nrescue KeyError\n m = "G"\nend',
    'm = body.fetch("error", nil) || "G"',
  ])("copes without a field after the test in %j", async (lines) => {
    expect(await neededAfter(lines)).toEqual([]);
  });

  it("counts a presence method as a test where a pack declares it", async () => {
    const lines =
      'if body["error"].present?\n m = body["error"]["message"]\nend';
    expect(await neededAfter(lines, { "present?": true })).toEqual([]);
    expect(await neededAfter(lines)).toEqual(["error"]);
  });

  it.each([
    ['m = body["error"]', ["error"]],
    ['error = body["error"]\nm = error', ["error"]],
    ['m = body.fetch("error", nil)', ["error"]],
    ['unless body["error"]\n m = body["error"]["message"]\nend', ["error"]],
    [
      'if body.key?("error")\n m = "G"\nelse\n m = body["error"]["message"]\nend',
      ["error"],
    ],
    ['if body["error"]\n m = "G"\nend\nm = body["error"]', ["error"]],
    ['m = body["error"]\nm = "G" if body["error"]', ["error"]],
    ['if body["error"]["message"]\n m = "G"\nend', ["error"]],
    [
      'if body["error"]\n m = body["error"]\nend\nm = m + body["detail"]',
      ["detail"],
    ],
    ['m = "G" if options["error"]\nm = body["error"]', ["error"]],
    ['m = "limit" if body["code"] == "LIMIT"', ["code"]],
    // `rescue StandardError` catches every bug as well, so it isn't about the key.
    [
      'begin\n m = body.fetch("error")\nrescue StandardError\n m = "G"\nend',
      ["error"],
    ],
    [
      'begin\n m = body.fetch("error")\nrescue ArgumentError\n m = "G"\nend',
      ["error"],
    ],
  ])("needs a field with no test in front of it in %j", async (lines, keys) => {
    expect(await neededAfter(lines)).toEqual(keys);
  });

  it.each([
    [
      'part = body["error"]\nreturn 1 unless part\npart = body["detail"]\nm = part["text"]',
      ["detail"],
    ],
    [
      'part = body["error"]\nm = part\npart = body["detail"]\nm = part["text"] if part',
      ["error"],
    ],
    ['part = body["detail"]\npart = "G" if options\nm = part', ["detail"]],
    [
      'inner = body\ninner = body.fetch("data", {}) if options\nm = inner["error"]["text"] if inner["error"]',
      [],
    ],
  ])("goes by the value a name has at the read in %j", async (lines, keys) => {
    expect(await neededAfter(lines)).toEqual(keys);
  });

  it.each([
    ['raise ArgumentError unless body["ok"]', ["ok"]],
    ['case body["ok"]\nwhen nil\n raise ArgumentError\nend', ["ok"]],
    [
      'raise ArgumentError unless body["error"]\nm = body["error"]["message"]',
      ["error"],
    ],
    [
      'error = body["error"]\nraise ArgumentError if error.nil?\nm = error["message"]',
      ["error"],
    ],
    [
      'return body["error"]["message"] if body.key?("error")\nraise ArgumentError',
      ["error"],
    ],
    [
      'if body["error"]\n m = body["error"]\nelsif options\n m = "G"\nelse\n raise ArgumentError\nend',
      ["error"],
    ],
    [
      'case body["error"]\nwhen Hash\n m = body["error"]["message"]\nelse\n raise ArgumentError\nend',
      ["error"],
    ],
    [
      'case body["error"]\nwhen Hash\n return body["error"]["message"]\nend\nraise ArgumentError',
      ["error"],
    ],
  ])("needs a field it raises without in %j", async (lines, keys) => {
    expect(await neededAfter(lines)).toEqual(keys);
  });

  it.each([
    'raise ArgumentError unless body["error"]\nraise ArgumentError, body["error"]["message"]',
    'm = body["error"]["message"] if body["error"]\nraise ArgumentError, m',
    'm = body["error"] ? body["error"]["message"] : "G"\nraise ArgumentError, m',
    'raise ArgumentError, body["error"]["message"] if body["error"]',
    'case body["error"]\nwhen nil\n m = "G"\nwhen Hash\n m = body["error"]["message"]\nelse\n raise ArgumentError\nend',
  ])(
    "copes without a field it raises with or goes on without in %j",
    async (lines) => {
      expect(await neededAfter(lines)).toEqual([]);
    },
  );

  // A read behind a test of anything but its own field is left out of every path.
  it.fails(
    "needs a field that is read after a test of another one",
    async () => {
      expect(
        await neededAfter('if body["message"]\n m = body["detail"]\nend'),
      ).toEqual(["detail"]);
    },
  );

  // `fetch` raises for a missing message, so its `||` isn't read as a default for the error.
  it.fails("copes without an error that a `&.fetch` goes past", async () => {
    expect(
      await neededAfter('m = body["error"]&.fetch("message") || "G"'),
    ).toEqual([]);
  });

  it.each([
    ['page = body["page"]\nm = page ? page["next"] : nil', true],
    ['page = body["page"]\nm = page["next"] unless page.nil?', true],
    ['m = body["page"] && body["page"]["next"]', true],
    ['m = body["page"]&.fetch("next")', true],
    ['m = body["page"]["next"]', false],
    ['m = body["page"]["next"] if body.key?("page")', false],
    ['page = body["page"]\nm = page ? "G" : page["next"]', false],
  ])("copes with null for the page in %j: %j", async (lines, copes) => {
    const [unit] = await loading(lines);
    const reads = unit?.branches.at(-1)?.expectedInput;
    const body = reads?.type === "record" ? reads.properties.body : undefined;
    const page = body?.type === "record" ? body.properties.page : undefined;
    const sent = page === undefined ? undefined : shapeWhereSent(page);
    expect(sent?.type === "record" && sent.nullSafe === true).toBe(copes);
  });

  it.each([
    ['body["items"] || []', ["body.items"]],
    ['body.fetch("items", [])', ["body.items"]],
    ['body.fetch("items") { [] }', ["body.items"]],
    ['body["items"] || body["results"] || []', ["body.items|body.results"]],
    ['body.dig("page", "total") || 0', ["body.page.total"]],
    ['body["items"]', []],
    ['body["items"] || body', []],
    ['body["items"] || body.values', []],
    ['body.fetch("items", body)', []],
    ['body["items"] || body.fetch("results")', []],
  ])("lists what %s has a default for", async (expression, choices) => {
    const [unit] = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        `    ${expression}`,
        "  end",
        "end",
      ].join("\n"),
      requestCalls({ response: { statusCode: ["status"], body: ["body"] } }),
    );
    expect(choicesWithDefaultIn(unit)).toEqual(choices);
  });

  it("reads a field off a fetch and off its default in the body, and leaves it out when the default is another variable, a call or a non-empty hash", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        '  FALLBACK_HASH = { "items" => [] }',
        '  FALLBACK_TEXT = "none"',
        "  EMPTY_HASH = {}",
        "",
        "  def make_default",
        '    { "items" => [] }',
        "  end",
        "",
        "  def or_body",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body["data"] || body',
        '    out["items"]',
        "  end",
        "",
        "  def dig_or_body",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.dig("data") || body',
        '    out["items"]',
        "  end",
        "",
        "  def dig_nested_or_body",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.dig("data", "inner") || body',
        '    out["items"]',
        "  end",
        "",
        "  def fetch_body",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.fetch("data", body)',
        '    out["items"]',
        "  end",
        "",
        "  def fetch_body_inline",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    body.fetch("data", body)["items"]',
        "  end",
        "",
        "  def fetch_block_body",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.fetch("data") { body }',
        '    out["items"]',
        "  end",
        "",
        "  def fetch_block_body_inline",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    body.fetch("data") { body }["items"]',
        "  end",
        "",
        "  def fetch_do_block_body",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.fetch("data") do |_key|',
        "      body",
        "    end",
        '    out["items"]',
        "  end",
        "",
        "  def fetch_other_field",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.fetch("data", body["payload"])',
        '    out["items"]',
        "  end",
        "",
        "  def fetch_other_var(other)",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.fetch("data", other)',
        '    out["items"]',
        "  end",
        "",
        "  def fetch_call",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.fetch("data", make_default)',
        '    out["items"]',
        "  end",
        "",
        "  def fetch_block_call",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.fetch("data") { make_default }',
        '    out["items"]',
        "  end",
        "",
        "  def fetch_const_hash",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.fetch("data", FALLBACK_HASH)',
        '    out["items"]',
        "  end",
        "",
        "  def fetch_empty_hash",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.fetch("data", {})',
        '    out["items"]',
        "  end",
        "",
        "  def or_empty_hash",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body["data"] || {}',
        '    out["items"]',
        "  end",
        "",
        "  def fetch_const_empty_hash",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.fetch("data", EMPTY_HASH)',
        '    out["items"]',
        "  end",
        "",
        "  def fetch_empty_array",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.fetch("data", [])',
        '    out["items"]',
        "  end",
        "",
        "  def fetch_nil",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.fetch("data", nil)',
        '    out["items"]',
        "  end",
        "",
        "  def fetch_const_text",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.fetch("data", FALLBACK_TEXT)',
        '    out["items"]',
        "  end",
        "",
        "  def fetch_raising_block",
        '    body = JSON.parse(HttpClient.get("/orders").body)',
        '    out = body.fetch("data") { raise KeyError }',
        '    out["items"]',
        "  end",
        "end",
      ].join("\n"),
      requestCalls({ response: { statusCode: ["status"], body: ["body"] } }),
    );

    const byName = new Map(
      units.map((unit) => [
        unit.identity.name,
        (
          unit.branches.find((branch) => branch.terminal.kind === "return") ??
          unit.branches[0]
        )?.expectedInput ?? null,
      ]),
    );
    const dataField = (name: string) => {
      const root = byName.get(name);
      if (root?.type !== "record") {
        return null;
      }
      const body = root.properties.body;
      const record =
        body?.type === "union"
          ? body.variants.find((variant) => variant.type === "record")
          : body;
      return record?.type === "record" ? record.properties.data : null;
    };

    const optionalUnknown = {
      type: "union",
      variants: [{ type: "unknown" }, { type: "undefined" }],
    };
    const needsItems = {
      type: "record",
      properties: { items: { type: "unknown" } },
    };

    const itemsIfThere = { items: optionalShape(unknown) };
    const oneOfTwo = optionalShape(record(itemsIfThere, { nullSafe: true }));

    for (const name of [
      "or_body",
      "dig_or_body",
      "fetch_body",
      "fetch_body_inline",
      "fetch_block_body",
      "fetch_block_body_inline",
      "fetch_do_block_body",
    ]) {
      const read = record({ ...itemsIfThere, data: oneOfTwo });
      expect(byName.get(name), name).toEqual(
        record({ body: optionalShape(read) }),
      );
    }
    expect(dataField("dig_nested_or_body")).toEqual(
      record({ inner: oneOfTwo }, { nullSafe: true }),
    );
    expect(byName.get("fetch_other_field")).toEqual(
      record({ body: record({ data: oneOfTwo, payload: oneOfTwo }) }),
    );

    for (const name of [
      "fetch_other_var",
      "fetch_call",
      "fetch_block_call",
      "fetch_const_hash",
    ]) {
      expect(dataField(name), name).toEqual(optionalUnknown);
    }

    for (const name of [
      "fetch_empty_hash",
      "or_empty_hash",
      "fetch_const_empty_hash",
      "fetch_empty_array",
      "fetch_nil",
      "fetch_const_text",
      "fetch_raising_block",
    ]) {
      expect(dataField(name), name).toEqual(needsItems);
    }
  });

  it("gives one branch per path the caller takes after the call", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    response = HttpClient.get("/orders")',
        "    return nil if response.status == 404",
        "",
        "    response.body",
        "  end",
        "end",
      ].join("\n"),
    );

    expect(units[0]?.branches).toHaveLength(2);
    expect(units[0]?.branches[0]?.conditions[0]?.structured).toMatchObject({
      type: "comparison",
      left: { type: "dependency", name: "response", accessChain: ["status"] },
      right: { type: "literal", value: 404 },
    });
  });

  it("gives each arm of a case on the status a branch, with the status it tests", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    response = HttpClient.get("/orders")',
        "    case response.status",
        "    when 200 then @orders = response.body",
        "    when 404, 410 then @orders = []",
        "    end",
        "  end",
        "end",
      ].join("\n"),
      requestCalls({ response: { statusCode: ["status"] } }),
    );

    expect(outline(units[0])).toEqual([
      "return ",
      "return positive response.status == 200",
      "return positive response.status == 404 || response.status == 410",
      "return negative response.status == 200 & negative response.status == 404 || response.status == 410",
    ]);
    const status = {
      type: "dependency",
      name: "response",
      accessChain: ["status"],
    };
    expect(units[0]?.branches[2]?.conditions[0]?.structured).toEqual({
      type: "compound",
      op: "or",
      operands: [404, 410].map((value) => ({
        type: "comparison",
        left: status,
        op: "eq",
        right: { type: "literal", value },
      })),
    });
  });

  it("gives each arm of a success test a branch when neither arm returns", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def refresh",
        '    response = HttpClient.get("/orders")',
        "    if response.success?",
        "      @orders = response.body",
        "    else",
        "      @orders = []",
        "    end",
        "    @loaded = true",
        "  end",
        "end",
      ].join("\n"),
      requestCalls({ response: { success: ["success?"] } }),
    );

    const conditions = (units[0]?.branches ?? []).map((branch) =>
      branch.conditions.map(
        (condition) => `${condition.polarity} ${condition.sourceText}`,
      ),
    );
    expect(conditions).toEqual([
      [],
      ["positive response.success?"],
      ["negative response.success?"],
    ]);
  });

  it("keeps each arm of a case on the status when the arms rejoin and the body goes on", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def refresh",
        '    response = HttpClient.get("/orders")',
        "    case response.status",
        "    when 200 then @orders = response.body",
        "    else @orders = []",
        "    end",
        "    @loaded = true",
        "  end",
        "end",
      ].join("\n"),
      requestCalls({ response: { statusCode: ["status"] } }),
    );

    expect(outline(units[0])).toEqual([
      "return ",
      "return positive response.status == 200",
      "return negative response.status == 200",
    ]);
  });

  it("ends a path where the caller raises on a failed response", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    response = HttpClient.get("/orders")',
        '    raise NotFound, "no orders" if response.status == 404',
        "    begin",
        '      raise "caught here"',
        "    rescue StandardError",
        "      nil",
        "    end",
        "    response.body",
        "  end",
        "end",
      ].join("\n"),
    );

    // The raise in the begin block is caught there, so its path goes on through the rescue to the return.
    expect(outline(units[0])).toEqual([
      "throw positive response.status == 404",
      "return negative response.status == 404 & positive catch",
      "return negative response.status == 404",
    ]);
    expect(units[0]?.branches[0]?.terminal).toMatchObject({
      exceptionType: "NotFound",
      message: "no orders",
    });
  });

  it("ends a raise the rescue catches on the rescue's value, under the raise's test", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        "    begin",
        '      response = HttpClient.get("/orders")',
        '      raise ArgumentError, "bad status" unless response.status == 200',
        "      response.body",
        "    rescue ArgumentError",
        "      nil",
        "    end",
        "  end",
        "end",
      ].join("\n"),
    );

    expect(outline(units[0])).toEqual([
      "return ",
      "return positive response.status == 200",
      "return positive catch",
      "return negative response.status == 200",
    ]);
  });

  it("gives a raise of what the rescue caught the class of the raise that reached the rescue", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    response = HttpClient.get("/orders")',
        '    raise NotFound, "no orders" if response.status == 404',
        "    response.body",
        "  rescue NotFound => e",
        "    log(e)",
        "    raise e",
        "  end",
        "end",
      ].join("\n"),
    );

    expect(outline(units[0])).toEqual([
      "throw positive catch",
      "throw positive response.status == 404",
      "return negative response.status == 404",
    ]);
    expect(units[0]?.branches[1]?.terminal).toMatchObject({
      exceptionType: "NotFound",
      message: "no orders",
      location: { start: 8, end: 8 },
    });
  });

  it("leaves the calls a rescued raise jumped over off the rescue's path, past two tests and out of a block", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load(cache)",
        "    begin",
        '      response = HttpClient.get("/orders")',
        "      if response.status >= 400",
        '        raise ArgumentError, "bad status" if response.status != 404',
        "      end",
        "      response.body.each do |order|",
        '        raise ArgumentError, "empty order" if order.nil?',
        "      end",
        "      cache.store(response)",
        "      response",
        "    rescue ArgumentError",
        "      return nil",
        "    end",
        "  end",
        "end",
      ].join("\n"),
    );

    expect(withCalls(units[0])).toEqual([
      "return positive catch | HttpClient.get, cache.store",
      "return positive response.status >= 400 & positive response.status != 404 | HttpClient.get",
      "return positive response.status >= 400 & negative response.status != 404 & positive some iteration of: response.body.each & positive order.nil? | HttpClient.get",
      "return negative response.status >= 400 & positive some iteration of: response.body.each & positive order.nil? | HttpClient.get",
      "return positive response.status >= 400 & negative response.status != 404 & negative loop exited via throw: response.body.each | HttpClient.get, cache.store",
      "return negative response.status >= 400 & negative loop exited via throw: response.body.each | HttpClient.get, cache.store",
    ]);
  });

  it("reads the status test in a helper the caller hands the response to", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def check_response(resp)",
        '    raise "request failed" if resp.status >= 400',
        "    resp.body",
        "  end",
        "",
        "  def load",
        '    response = HttpClient.get("/orders")',
        "    check_response(response)",
        "  end",
        "end",
      ].join("\n"),
    );

    expect(outline(units[0])).toEqual([
      "throw positive resp.status >= 400",
      "return negative resp.status >= 400",
    ]);
    expect(units[0]?.branches[0]?.conditions[0]?.structured).toMatchObject({
      left: { type: "dependency", name: "response", accessChain: ["status"] },
    });
    expect(units[0]?.branches[0]?.terminal).toMatchObject({
      exceptionType: "RuntimeError",
      location: { start: 9, end: 9 },
    });
  });

  const checkResponse = [
    "class OrderClient",
    "  def check_response(resp)",
    '    raise "request failed" if resp.status >= 400',
    "    resp",
    "  end",
    "",
  ];

  it("keeps the guard around a hand-off, written after the call or around it, and the path where it was false", async () => {
    const guarded = [
      "  def load(strict)",
      '    response = HttpClient.get("/orders")',
      "    check_response(response) if strict",
      "    response.body",
      "  end",
      "",
      "  def load_block(strict)",
      '    response = HttpClient.get("/orders")',
      "    if strict",
      "      check_response(response)",
      "    end",
      "    response.body",
      "  end",
      "end",
    ];
    const units = await unitsIn([...checkResponse, ...guarded].join("\n"));

    for (const unit of units) {
      expect(outline(unit)).toEqual([
        "throw positive strict & positive resp.status >= 400",
        "return positive strict & negative resp.status >= 400",
        "return negative strict",
      ]);
    }
    expect(units).toHaveLength(2);
  });

  it("ends a path at the hand-off with what the caller did before the call, and nothing after it", async () => {
    const units = await unitsIn(
      [
        ...checkResponse,
        "  def load(verbose)",
        '    response = HttpClient.get("/orders")',
        "    check_response(response)",
        "    record(response)",
        "    return response.body if verbose",
        "    response",
        "  end",
        "end",
      ].join("\n"),
    );

    expect(outline(units[0])).toEqual([
      "throw positive resp.status >= 400",
      "return positive verbose & negative resp.status >= 400",
      "return negative verbose & negative resp.status >= 400",
    ]);
    const callees = (branch: RawBranch | undefined) =>
      (branch?.effects ?? []).flatMap((effect) =>
        effect.type === "invocation" ? [effect.callee] : [],
      );
    expect(callees(units[0]?.branches[0])).not.toContain("record");
    expect(callees(units[0]?.branches[1])).toContain("record");
  });

  it("reads the status test in a helper handed the request call itself, by position or keyword", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def check_response(resp)",
        '    raise "request failed" if resp.status >= 400',
        "    resp.body",
        "  end",
        "",
        "  def ensure_ok(resp:)",
        '    raise "server error" if resp.status >= 500',
        "  end",
        "",
        "  def load",
        '    check_response(HttpClient.get("/orders"))',
        "  end",
        "",
        "  def load_checked",
        '    ensure_ok(resp: HttpClient.get("/orders"))',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(units.map(outline)).toEqual([
      [
        "throw positive resp.status >= 400",
        "return negative resp.status >= 400",
      ],
      [
        "throw positive resp.status >= 500",
        "return negative resp.status >= 500",
      ],
    ]);
    expect(units[0]?.branches[0]?.conditions[0]?.structured).toMatchObject({
      left: {
        type: "dependency",
        name: "HttpClient.get",
        accessChain: ["status"],
      },
    });
  });

  it("follows a helper handed the response by keyword, or its parsed body", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def unwrap(payload)",
        "    raise payload.error if payload.error",
        "    payload.data",
        "  end",
        "",
        "  def ensure_ok(label, resp:)",
        '    raise "server error" if resp.status >= 500',
        "  end",
        "",
        "  def load",
        '    response = HttpClient.get("/orders")',
        '    ensure_ok("orders", resp: response)',
        "    payload = response.body",
        "    unwrap(payload)",
        "  end",
        "end",
      ].join("\n"),
      requestCalls({ response: { body: ["body"] } }),
    );

    expect(outline(units[0])).toEqual([
      "throw positive resp.status >= 500",
      "throw negative resp.status >= 500 & positive payload.error",
      "return negative resp.status >= 500 & negative payload.error",
    ]);
  });

  it("leaves the caller alone when the helper never tests what it got", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def record(resp, label)",
        '    raise "no label" if label.nil?',
        "  end",
        "",
        "  def load",
        '    response = HttpClient.get("/orders")',
        '    record(response, "orders")',
        "    response",
        "  end",
        "end",
      ].join("\n"),
    );

    expect(outline(units[0])).toEqual(["return "]);
  });

  it("says nothing about a receiverless call of the same name", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    get("/orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("says nothing about a call whose receiver is itself a call", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    registry.connection.get("/orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("says nothing about a method with an empty body", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        "  end",
        "  def other",
        '    conn.get("/orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("says nothing about a method the pack declares no request for", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    HttpClient.stream("/orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("says nothing about a call with no arguments", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        "    HttpClient.get",
        "  end",
        "end",
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("reads a call on a constant written with its namespace", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    Net::HTTP.get("/orders")',
        "  end",
        "end",
      ].join("\n"),
      requestCalls({ constant: "Net::HTTP" }),
    );

    expect(boundary(units).method).toBe("GET");
  });

  it("reads a call inside a method defined on the class itself", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def self.load",
        '    HttpClient.get("/orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(units).toHaveLength(1);
    expect(units[0]?.identity.name).toBe("load");
  });

  it("takes no builder calls when the pack declares no builder", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    conn = HttpClient.build(base: "/v2")',
        '    conn.get("/orders")',
        "  end",
        "end",
      ].join("\n"),
      requestCalls({ built: false }),
    );

    expect(units).toEqual([]);
  });

  it("takes a builder with no URL keyword declared as no prefix", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    conn = HttpClient.build(base: "/v2")',
        '    conn.get("/orders")',
        "  end",
        "end",
      ].join("\n"),
      [
        httpRequests({
          client: constructedFrom({ from: ["HttpClient"], named: ["build"] }),
        })
          .methods({ get: { sends: "GET", url: { at: 0 } } })
          .baseUrl({ at: 0, joins: "resolved" }),
      ],
    );

    expect(boundary(units).path).toBe("/orders");
  });

  it("reads the request an endless method makes", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        '  def load = HttpClient.get("/orders")',
        "end",
      ].join("\n"),
    );

    expect(units.map((unit) => unit.identity.name)).toEqual(["load"]);
    expect(boundary(units)).toEqual({ method: "GET", path: "/orders" });
  });

  it("reads calls on a library class the project reopens", async () => {
    const units = await unitsIn(
      [
        "class HttpClient",
        "  def extra; end",
        "end",
        "",
        "class OrderClient",
        "  def load",
        '    HttpClient.get("/orders")',
        "  end",
        "  def save",
        '    conn = HttpClient.build(base: "https://api.example.com/v2")',
        '    conn.post("orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(paths(units)).toEqual(["/orders", "/v2/orders"]);
  });

  it("reads a call on a value the builder made in place", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    HttpClient.build(base: "https://api.example.com/v2").get("orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(boundary(units).path).toBe("/v2/orders");
  });

  it("reads a builder's base URL however its key is written", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    conn = HttpClient.build(:base => "https://api.example.com/v2")',
        '    conn.get("orders")',
        "  end",
        "  def save",
        '    conn = HttpClient.build("base" => "https://api.example.com/v3")',
        '    conn.post("orders")',
        "  end",
        "end",
      ].join("\n"),
    );

    expect(paths(units)).toEqual(["/v2/orders", "/v3/orders"]);
  });
});

const WRAPPED_URLS = wrappedUrls();

describe("a library that sends a request object", () => {
  it("reads a URL the standard library wrapped in a URI", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    HttpClient.get(URI("https://api.example.com/orders"))',
        "  end",
        "end",
      ].join("\n"),
      WRAPPED_URLS,
    );

    expect(boundary(units)).toEqual({ method: "GET", path: "/orders" });
  });

  it("reads the request object a call was handed", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load(body)",
        "    conn = HttpClient.build",
        '    request = HttpClient::Post.new(URI("https://api.example.com/orders"))',
        "    conn.send_it(request)",
        "  end",
        "end",
      ].join("\n"),
      WRAPPED_URLS,
    );

    expect(boundary(units)).toEqual({ method: "POST", path: "/orders" });
  });

  it("reads a request object a method of the file returned", async () => {
    const units = await unitsIn(
      [
        "def load(body)",
        "  conn = HttpClient.build",
        "  conn.send_it(order_request())",
        "end",
        "",
        "def order_request",
        '  HttpClient::Post.new(URI("https://api.example.com/orders"))',
        "end",
      ].join("\n"),
      WRAPPED_URLS,
    );

    expect(boundary(units)).toEqual({ method: "POST", path: "/orders" });
  });

  it("reads the last request object written to a name", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load(body)",
        "    conn = HttpClient.build",
        '    request = HttpClient::Post.new(URI("https://api.example.com/drafts"))',
        '    request = HttpClient::Post.new(URI("https://api.example.com/orders"))',
        "    conn.send_it(request)",
        "  end",
        "end",
      ].join("\n"),
      WRAPPED_URLS,
    );

    expect(boundary(units).path).toBe("/orders");
  });

  it("says nothing about a request object of a class the pack does not declare", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load(body)",
        "    conn = HttpClient.build",
        '    conn.send_it(OurOwn::Post.new(URI("https://api.example.com/orders")))',
        "  end",
        "end",
      ].join("\n"),
      WRAPPED_URLS,
    );

    expect(units).toEqual([]);
  });

  it("says nothing about a request object a class method other than new made", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load(body)",
        "    conn = HttpClient.build",
        '    conn.send_it(HttpClient::Post.create(URI("https://api.example.com/orders")))',
        "  end",
        "end",
      ].join("\n"),
      WRAPPED_URLS,
    );

    expect(units).toEqual([]);
  });

  it("says nothing about a request call handed no argument at all", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        "    conn = HttpClient.build",
        "    conn.send_it",
        "  end",
        "end",
      ].join("\n"),
      WRAPPED_URLS,
    );

    expect(units).toEqual([]);
  });

  it("is a client with no path for a URL handed in whole", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load(target)",
        "    HttpClient.get(URI(target))",
        "  end",
        "end",
      ].join("\n"),
      WRAPPED_URLS,
    );

    expect(units).toHaveLength(1);
    expect(boundary(units)).toEqual({ method: "GET", path: null });
  });

  it("reads a plain string where the library also takes one", async () => {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        '    HttpClient.get("/orders")',
        "  end",
        "end",
      ].join("\n"),
      WRAPPED_URLS,
    );

    expect(boundary(units).path).toBe("/orders");
  });
});

describe("a path under the base its connection was built with", () => {
  /** The path `conn.get(path)` goes to on a connection built on `base`. */
  async function pathUnder(base: string, path: string): Promise<string> {
    const units = await unitsIn(
      [
        "class OrderClient",
        "  def load",
        `    conn = HttpClient.build(base: "${base}")`,
        `    conn.get("${path}")`,
        "  end",
        "end",
      ].join("\n"),
    );
    return boundary(units).path ?? "";
  }

  it("goes after the base's path when it is relative", async () => {
    expect(await pathUnder("https://api.example.com/v1", "orders")).toBe(
      "/v1/orders",
    );
    expect(await pathUnder("https://api.example.com/v1/", "orders")).toBe(
      "/v1/orders",
    );
    expect(await pathUnder("https://api.example.com", "orders")).toBe(
      "/orders",
    );
  });

  it("replaces the base's path when it starts with a slash", async () => {
    expect(await pathUnder("https://api.example.com/v1", "/orders")).toBe(
      "/orders",
    );
  });

  it("drops a dot segment and takes a double dot back one segment", async () => {
    expect(await pathUnder("https://api.example.com/v1", "./orders")).toBe(
      "/v1/orders",
    );
    expect(
      await pathUnder("https://api.example.com/v1/beta", "../orders"),
    ).toBe("/v1/orders");
    expect(await pathUnder("https://api.example.com/v1", "orders/..")).toBe(
      "/v1/",
    );
  });

  it("keeps every segment of a base path written without a leading slash", async () => {
    expect(await pathUnder("v1/beta", "orders")).toBe("/v1/beta/orders");
  });

  it("keeps a base URL suss could not read in front of the call's path", async () => {
    expect(await pathUnder("#{root}/v1", "/orders")).toBe("{root}/orders");
    expect(await pathUnder("#{root}/v1", "orders")).toBe("{root}/v1/orders");
    expect(await pathUnder("#{root}", "/orders")).toBe("{root}/orders");
    expect(await pathUnder("#{root}", "orders")).toBe("{root}/orders");
  });
});

describe("a host given as an argument of its own", () => {
  const HOST_ARGUMENTS = hostArguments();

  /** The method, host and path of the one request `load` makes. */
  async function requestIn(lines: string[]): Promise<string> {
    const units = await unitsIn(
      ["class OrderClient", "  def load", ...lines, "  end", "end"].join("\n"),
      HOST_ARGUMENTS,
    );
    const semantics = units[0]?.boundaryBinding?.semantics;
    return semantics?.name === "rest"
      ? `${semantics.method} ${semantics.host ?? ""}${semantics.path}`
      : "none";
  }

  it("reads a host, a path and a port where the pack says the method takes them", async () => {
    expect(
      await requestIn([
        '    HttpClient.fetch("api.example.com", "/orders", 8080)',
      ]),
    ).toBe("GET api.example.com:8080/orders");
    expect(
      await requestIn([
        '    HttpClient.fetch("api.example.com", "/orders", nil)',
      ]),
    ).toBe("GET api.example.com/orders");
  });

  it("reads the first argument as the URL when the second is not a path", async () => {
    expect(
      await requestIn([
        '    HttpClient.fetch("https://api.example.com/orders", { "Accept" => "json" })',
      ]),
    ).toBe("GET api.example.com/orders");
    expect(
      await requestIn([
        '    HttpClient.fetch("https://api.example.com/orders")',
      ]),
    ).toBe("GET api.example.com/orders");
  });

  it("takes a host only on the constant, and only for the methods the pack lists", async () => {
    expect(
      await requestIn([
        '    HttpClient.get("https://api.example.com/orders", "/ignored")',
      ]),
    ).toBe("GET api.example.com/orders");
    expect(
      await requestIn([
        '    conn = HttpClient.build("api.example.com")',
        '    conn.fetch("/orders", "/ignored")',
      ]),
    ).toBe("GET api.example.com/orders");
  });

  it("sends a call on a built value to the host and port it was built with", async () => {
    expect(
      await requestIn([
        '    conn = HttpClient.build("api.example.com", 8443)',
        '    conn.get("orders")',
      ]),
    ).toBe("GET api.example.com:8443/orders");
    expect(
      await requestIn([
        "    conn = HttpClient.build",
        '    conn.get("/orders")',
      ]),
    ).toBe("GET /orders");
  });
});

describe("a connection the class builds in a method of its own", () => {
  it("serves the calls that go through it", async () => {
    const units = await unitsIn(`
      class OrderClient
        def self.conn
          HttpClient.build(base: "https://api.example.com/v1")
        end

        def self.show(id)
          conn.get("orders/#{id}")
        end
      end
    `);

    expect(boundary(units)).toEqual({
      method: "GET",
      path: "/v1/orders/{id}",
    });
  });

  it("follows a connection the class keeps after the first call", async () => {
    const units = await unitsIn(`
      class OrderClient
        def self.conn
          @conn ||= HttpClient.build(base: "https://api.example.com/v1")
        end

        def self.show(id)
          conn.get("orders/#{id}")
        end
      end
    `);

    expect(boundary(units)).toEqual({
      method: "GET",
      path: "/v1/orders/{id}",
    });
  });

  it("serves the calls that go through an instance variable", async () => {
    const units = await unitsIn(`
      class OrderClient
        def initialize
          @conn = HttpClient.build(base: "https://api.example.com/v1")
        end

        def show(id)
          @conn.get("orders/#{id}")
        end
      end
    `);

    expect(boundary(units)).toEqual({
      method: "GET",
      path: "/v1/orders/{id}",
    });
  });

  it("serves the calls that go through a memoised instance method", async () => {
    const units = await unitsIn(`
      class OrderClient
        def conn
          @conn ||= HttpClient.build(base: "https://api.example.com/v1")
        end

        def show(id)
          conn.get("orders/#{id}")
        end
      end
    `);

    expect(boundary(units)).toEqual({
      method: "GET",
      path: "/v1/orders/{id}",
    });
  });

  it("says nothing about an instance variable the library did not build", async () => {
    const units = await unitsIn(`
      class OrderClient
        def initialize
          @conn = something_else
        end

        def show
          @conn.get("/orders")
        end
      end
    `);

    expect(units).toEqual([]);
  });

  it("reads a base URL written as the first argument", async () => {
    const units = await unitsIn(`
      class OrderClient
        def self.conn
          HttpClient.build("https://api.example.com/v1")
        end

        def self.show(id)
          conn.get("orders/#{id}")
        end
      end
    `);

    expect(boundary(units)).toEqual({
      method: "GET",
      path: "/v1/orders/{id}",
    });
  });
});

describe("a URL the constructor was given", () => {
  const RESOURCE = `
      class Resource
        def initialize(base)
          @base = base
        end

        def list
          HttpClient.get(@base)
        end
      end
  `;

  it("gives one client per construction of the class", async () => {
    const units = await unitsIn(`${RESOURCE}
      USERS = Resource.new("/users")
      ORDERS = Resource.new("/orders")
    `);

    expect(paths(units)).toEqual(["/orders", "/users"]);
  });

  it("gives one client when the class is constructed once", async () => {
    const units = await unitsIn(`${RESOURCE}
      USERS = Resource.new("/users")
    `);

    expect(paths(units)).toEqual(["/users"]);
  });

  it("gives one client when two constructions state the same URL", async () => {
    const units = await unitsIn(`${RESOURCE}
      USERS = Resource.new("/users")
      SAME = Resource.new("/users")
    `);

    expect(paths(units)).toEqual(["/users"]);
  });

  it("gives one client with no path when nothing constructs the class", async () => {
    const units = await unitsIn(RESOURCE);

    expect(units).toHaveLength(1);
    expect(boundary(units)).toEqual({ method: "GET", path: null });
  });

  it("leaves out a construction whose URL says nothing, when another one does", async () => {
    const units = await unitsIn(`${RESOURCE}
      USERS = Resource.new("/users")

      def build(base)
        Resource.new(base)
      end
    `);

    expect(paths(units)).toEqual(["/users"]);
  });
});

describe("a pack declared with @suss/recognize", () => {
  const DECLARED: RubyPack = {
    name: "declared",
    protocol: "http",
    discovery: [],
    requestRecognizers: requestRecognizersOf([
      httpRequests({ client: imported({ from: ["HttpClient"], named: ["*"] }) })
        .methods(verbs({ get: "GET" }, { at: 0 }))
        .response({ statusCode: ["status"] }),
    ]),
  };

  /** Each unit's name and its request, in the order they come back. */
  function requests(units: RawCodeStructure[]): string[] {
    return units.map((unit) => {
      const semantics = unit.boundaryBinding?.semantics;
      return semantics?.name === "rest"
        ? `${unit.identity.name} ${semantics.method} ${semantics.path}`
        : unit.identity.name;
    });
  }

  it("makes a method that calls the library a client, with the response members it declares", async () => {
    const units = await unitsOf(
      [
        "class OrderClient",
        "  def load",
        '    HttpClient.get("/orders")',
        "  end",
        "end",
      ].join("\n"),
      DECLARED,
    );

    expect(requests(units)).toEqual(["load GET /orders"]);
    expect(units[0]?.statusAccessors).toEqual(["status"]);
  });

  it("keeps each pack's units together, in the order the packs run", async () => {
    const units = await unitsOf(
      [
        "class OrderClient",
        "  def first",
        '    HttpClient.get("/a")',
        "  end",
        "  def second",
        '    OtherClient.get("/b")',
        "  end",
        "  def third",
        '    HttpClient.get("/c")',
        "  end",
        "end",
      ].join("\n"),
      DECLARED,
      httpClientTestPack(requestCalls({ constant: "OtherClient" })),
    );

    expect(requests(units)).toEqual([
      "first GET /a",
      "third GET /c",
      "second GET /b",
    ]);
  });

  it("reads a pack's calls on the constant and on a built value in the order the file writes them", async () => {
    const units = await unitsOf(
      [
        "class OrderClient",
        "  def first",
        '    conn = HttpClient.build("api.example.com")',
        '    conn.get("/a")',
        "  end",
        "  def second",
        '    HttpClient.fetch("api.example.com", "/b")',
        "  end",
        "end",
      ].join("\n"),
      httpClientTestPack(hostArguments()),
    );

    expect(requests(units)).toEqual(["first GET /a", "second GET /b"]);
  });
});

describe("a file with several call sites", () => {
  /** A class that keeps one connection per name and calls through each of them. */
  function clientOver(names: readonly string[]): string {
    return [
      "class OrderClient",
      "  def initialize",
      ...names.map(
        (name) => `    @${name} = HttpClient.build(base: "/${name}")`,
      ),
      "  end",
      ...names.flatMap((name) => [
        `  def load_${name}`,
        `    @${name}.get("recent")`,
        "  end",
      ]),
      "end",
    ].join("\n");
  }

  async function discovered(source: string) {
    const { root, facts } = await factsFor(source);
    const added = vi.spyOn(facts, "add");
    const run = await profileEvaluationAsync(() =>
      discoverUnits(root, {
        packs: [PACK],
        filePath: FILE,
        cache: createFileCache(
          (text) => parseRuby(text).then((parsed) => parsed.rootNode),
          () => null,
        ),
        facts,
      }),
    );
    // Each value a question is about goes in as a row of `wanted`.
    const asked = added.mock.calls.flatMap(([relation, row]) =>
      relation === "wanted" ? [String(row[0])] : [],
    );
    return { ...run, asked };
  }

  /** The first line of what is written at each key. */
  function writtenAt(source: string, keys: readonly string[]): string[] {
    return keys.map((key) => {
      const span = spanOfKey(key);
      const written = span === null ? key : source.slice(span.start, span.end);
      return written.split("\n")[0] as string;
    });
  }

  it("asks the rules as many times for six sites as for three", async () => {
    const three = await discovered(clientOver(["carts", "orders", "users"]));
    const six = await discovered(
      clientOver(["carts", "items", "orders", "prices", "stock", "users"]),
    );

    expect(paths(three.result)).toEqual([
      "/carts/recent",
      "/orders/recent",
      "/users/recent",
    ]);
    expect(six.result).toHaveLength(6);
    expect(six.profile.evaluations).toEqual(three.profile.evaluations);
    // Two rounds, each of which asks a second time about a key the
    // first round settled on a call.
    expect(three.profile.evaluations).toBeLessThanOrEqual(4);
  });

  it("asks about the receiver of a request and of no call to a method no pack reads", async () => {
    const source = [
      "class OrderService",
      "  def close(order, repository, mailer)",
      "    lines = order.lines",
      "    total = lines.total",
      "    invoice = repository.invoice(total)",
      "    invoice.save",
      "    mailer.deliver(invoice)",
      "  end",
      "  def cancel(order, stock)",
      "    stock.release(order)",
      "    order.cancel",
      "  end",
      "  def load",
      '    connection = HttpClient.build(base: "/orders")',
      '    connection.get("recent")',
      "  end",
      "end",
    ].join("\n");
    const { result, asked } = await discovered(source);

    expect(paths(result)).toEqual(["/orders/recent"]);
    // `connection` has the key of its value.
    expect(writtenAt(source, asked)).toEqual([
      'HttpClient.build(base: "/orders")',
      "def load",
    ]);
  });
});

describe("a request a branch before the call picks", () => {
  /** Each unit's path and the condition texts it is sent under. */
  async function requestsIn(lines: string[]): Promise<string[]> {
    const units = await unitsIn(
      ["class OrderClient", ...lines.map((line) => `  ${line}`), "end"].join(
        "\n",
      ),
    );
    return units.map((unit) => {
      const semantics = unit.boundaryBinding?.semantics;
      const path = semantics?.name === "rest" ? semantics.path : "";
      const when = (unit.bindingFrom?.when ?? []).map(
        (one) =>
          `${one.polarity === "negative" ? "not " : ""}${one.sourceText}`,
      );
      return when.length === 0 ? `${path}` : `${path} when ${when.join(", ")}`;
    });
  }

  it("makes one client per URL a ternary picks, each under its arm", async () => {
    expect(
      await requestsIn([
        "def load(order_id)",
        '  url = order_id ? "/orders/#{order_id}" : "/orders"',
        "  HttpClient.get(url)",
        "end",
      ]),
    ).toEqual([
      "/orders/{order_id} when order_id",
      "/orders when not order_id",
    ]);
  });

  it("makes one client per arm of an unless, read the right way round", async () => {
    expect(
      await requestsIn([
        "def load(archived)",
        "  unless archived",
        '    url = "/orders/live"',
        "  else",
        '    url = "/orders/old"',
        "  end",
        "  HttpClient.get(url)",
        "end",
      ]),
    ).toEqual(["/orders/old when archived", "/orders/live when not archived"]);
  });

  it("makes one client per arm of a case, the else with no test of its own", async () => {
    expect(
      await requestsIn([
        "def load(kind)",
        "  case kind",
        '  when "open" then url = "/orders/open"',
        '  when "shut", "gone" then url = "/orders/shut"',
        '  else url = "/orders/all"',
        "  end",
        "  HttpClient.get(url)",
        "end",
      ]),
    ).toEqual([
      '/orders/open when kind == "open"',
      '/orders/shut when kind == "shut" || kind == "gone"',
      "/orders/all",
    ]);
  });

  it("keeps one client when the branch changes nothing the request says", async () => {
    expect(
      await requestsIn([
        "def ping(loud)",
        '  url = loud ? "/ping" : "/ping"',
        "  HttpClient.post(url)",
        "end",
      ]),
    ).toEqual(["/ping"]);
  });
});

describe("a method suss can't read", () => {
  const SENDING = [
    httpRequests({
      client: imported({ from: ["HttpClient"], named: ["*"] }),
    }).methods({
      send_request: { sends: { from: { at: 0 } }, url: { at: 1 } },
    }),
  ];

  /** Each unit's method and path, with `?` for a method suss couldn't read and `(low)` after a unit at low confidence. */
  async function sentIn(lines: string[]): Promise<string[]> {
    const units = await unitsIn(
      ["class OrderClient", ...lines, "end"].join("\n"),
      SENDING,
    );
    return units.map((unit) => {
      const semantics = unit.boundaryBinding?.semantics;
      const low = assessConfidence(unit).level === "low" ? " (low)" : "";
      return semantics?.name === "rest"
        ? `${semantics.method ?? "?"} ${semantics.path}${low}`
        : "";
    });
  }

  it("is unread for a parameter's default, which a caller may replace", async () => {
    expect(
      await sentIn([
        '  def defaulted(verb = "PUT")',
        '    HttpClient.send_request(verb, "/orders/defaulted")',
        "  end",
      ]),
    ).toEqual(["? /orders/defaulted"]);
  });

  it("is unread, and the call kept, when the method is one of several and no branch in the method picks it", async () => {
    expect(
      await sentIn([
        '  PICKED = ENV["LOUD"] ? "PUT" : "POST"',
        "  def picked",
        '    HttpClient.send_request(PICKED, "/orders/picked")',
        "  end",
      ]),
    ).toEqual(["? /orders/picked"]);
  });

  /** What `send_request` reads for the method after `call` changes the hash it was written in. */
  async function afterChange(call: string): Promise<string[]> {
    return sentIn([
      "  def changed",
      '    options = { method: "POST" }',
      `    ${call}`,
      '    HttpClient.send_request(options[:method], "/orders/changed")',
      "  end",
    ]);
  }

  it.each([
    "options.merge!(Settings.load)",
    "options.update(Settings.load)",
    "options.merge!(**Settings.load)",
    "options.merge!({ timeout: 3 }) { |_key, old, _new| old }",
  ])(
    "keeps it at low confidence after %s, which may replace any key",
    async (call) => {
      expect(await afterChange(call)).toEqual(["POST /orders/changed (low)"]);
    },
  );

  it.each([
    "options.replace(Settings.load)",
    "options.clear",
    "options.delete_if { |key, _| key == :timeout }",
    "options.keep_if { |key, _| key == :method }",
    "options.select! { |key, _| key == :method }",
    "options.filter! { |key, _| key == :method }",
    "options.reject! { |key, _| key == :timeout }",
    "options.compact!",
    "options.shift",
    "options.transform_keys!(&:to_s)",
    "options.transform_values!(&:upcase)",
    "options.compare_by_identity",
  ])(
    "is unread after %s, which changes the hash in a way suss doesn't follow",
    async (call) => {
      expect(await afterChange(call)).toEqual(["? /orders/changed"]);
    },
  );

  it.each([
    "options.merge!({ timeout: 3 })",
    "options.merge!(timeout: 3)",
    "options.update(timeout: 3)",
    "options.store(:timeout, 3)",
    "options.delete(:timeout)",
  ])("keeps it after %s, which changes only other keys", async (call) => {
    expect(await afterChange(call)).toEqual(["POST /orders/changed"]);
  });

  it("keeps it at low confidence after store under a key suss can't read, as after options[key] = value", async () => {
    expect(await afterChange("options.store(Settings.key, 3)")).toEqual([
      "POST /orders/changed (low)",
    ]);
  });

  it.each([
    'options.merge!({ method: "GET" })',
    'options.merge!(method: "GET")',
    'options.store(:method, "GET")',
  ])("reads the method %s writes", async (call) => {
    expect(await afterChange(call)).toEqual(["GET /orders/changed"]);
  });

  it("keeps a key written before a ** suss can't read at low confidence, and one after it outright", async () => {
    expect(
      await sentIn([
        "  def spread_after",
        '    options = { method: "POST", **Settings.load }',
        '    HttpClient.send_request(options[:method], "/orders/after")',
        "  end",
        "",
        "  def spread_before",
        '    options = { **Settings.load, method: "POST" }',
        '    HttpClient.send_request(options[:method], "/orders/before")',
        "  end",
      ]),
    ).toEqual(["POST /orders/after (low)", "POST /orders/before"]);
  });

  it("keeps a hash after a method that only reads it", async () => {
    expect(
      await sentIn([
        "  def asked",
        '    options = { method: "POST" }',
        "    options.key?(:timeout)",
        '    HttpClient.send_request(options[:method], "/orders/asked")',
        "  end",
      ]),
    ).toEqual(["POST /orders/asked"]);
  });

  it("keeps a hash that freeze hands back", async () => {
    expect(
      await sentIn([
        "  def frozen",
        '    options = { method: "POST" }.freeze',
        '    HttpClient.send_request(options[:method], "/orders/frozen")',
        "  end",
      ]),
    ).toEqual(["POST /orders/frozen"]);
  });

  it("keeps a hash an earlier request was given only when the pack says that request leaves its arguments alone", async () => {
    const twice = (marked: boolean) =>
      unitsIn(
        [
          "class OrderClient",
          "  def twice",
          '    options = { method: "POST" }',
          '    HttpClient.send_request("GET", "/orders/first", options)',
          '    HttpClient.send_request(options[:method], "/orders/second")',
          '    HttpClient.send_request(options[:method], "/orders/third")',
          "  end",
          "",
          "  def shifted",
          '    options = { method: "POST" }',
          "    Settings.log << options",
          '    HttpClient.send_request(options[:method], "/orders/shifted")',
          "  end",
          "end",
        ].join("\n"),
        [
          httpRequests({
            client: imported({ from: ["HttpClient"], named: ["*"] }),
          }).methods({
            send_request: {
              sends: { from: { at: 0 } },
              url: { at: 1 },
              ...(marked ? { leavesArgumentsAlone: true } : {}),
            },
          }),
        ],
      );
    const sent = (units: RawCodeStructure[]) =>
      units.map((unit) => {
        const semantics = unit.boundaryBinding?.semantics;
        return semantics?.name === "rest"
          ? `${semantics.method ?? "?"} ${semantics.path}`
          : "";
      });
    expect(sent(await twice(true))).toEqual([
      "GET /orders/first",
      "POST /orders/second",
      "POST /orders/third",
      "? /orders/shifted",
    ]);
    expect(sent(await twice(false))).toEqual([
      "GET /orders/first",
      "? /orders/second",
      "? /orders/third",
      "? /orders/shifted",
    ]);
  });

  it("drops reads of response keys the client sets first while keeping earlier reads and += writes", async () => {
    const units = await unitsIn(
      [
        "class ItemClient",
        "  def writes_then_reads(flag, dyn)",
        '    res = HttpClient.get("/item")',
        "    data = JSON.parse(res.body)",
        "    other = {}",
        '    other["ignored"] = 1',
        '    data["tag"] = 1',
        '    data["or_tag"] ||= 0',
        '    data.store("stored", 1)',
        "    other.store(dyn, 1)",
        '    data.merge!("merged" => 1, sym_key: 2)',
        '    data.update({ **other, "updated" => 1 })',
        "    other.merge!()",
        '    data["meta"] = { "inner" => 1 }',
        '    data["nested"] ||= {}',
        '    data["branch_tag"] = 1 if flag',
        '    1.times { data["block_tag"] }',
        '    data["block_tag"] = 1',
        "    while flag",
        '      _ = data["loop_tag"]',
        '      data["loop_tag"] = 1',
        "    end",
        '    [data["title"], data["tag"], data["or_tag"], data["stored"], data["merged"], data["sym_key"], data["updated"], data["meta"]["inner"], data["nested"]["missing_inner"], data["branch_tag"]]',
        "  end",
        "",
        "  def reads_before_write(flag)",
        '    res = HttpClient.get("/item")',
        "    data = JSON.parse(res.body)",
        '    before = data["read_first"]',
        '    data["read_first"] = 1',
        '    before_loop = data["read_before_loop"]',
        "    while flag",
        '      data["read_before_loop"] = 1',
        "    end",
        '    data["self_read"] = data["self_read"] + 1',
        '    data["total"] += 1',
        '    [before, before_loop, data["title"]]',
        "  end",
        "end",
      ].join("\n"),
      requestCalls({ response: { statusCode: ["status"], body: ["body"] } }),
    );
    expect(units[0]?.branches[0]?.expectedInput).toEqual({
      type: "record",
      properties: {
        body: {
          type: "record",
          properties: {
            title: { type: "unknown" },
            nested: {
              type: "record",
              properties: { missing_inner: { type: "unknown" } },
            },
          },
        },
      },
    });
    expect(keysNeededIn(units[1], "body").sort()).toEqual([
      ["read_before_loop"],
      ["read_first"],
      ["self_read"],
      ["title"],
      ["total"],
    ]);
  });
});
