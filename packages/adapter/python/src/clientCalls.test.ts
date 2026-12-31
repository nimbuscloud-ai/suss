import { describe, expect, it } from "vitest";

import {
  evalPredicate,
  fieldsWithDefault,
  neededKeys,
  optionalShape,
  replacePredicateRefs,
  shapeWhereSent,
} from "@suss/behavioral-ir";
import { assessConfidence, raiseLeaves } from "@suss/extractor";
import {
  anyOf,
  constructedFrom,
  httpRequests,
  imported,
  requestRecognizersOf,
  verbs,
} from "@suss/recognize";

import { clientCallUnits } from "./clientCalls.js";
import { parsePython } from "./parser.js";
import { factsForFile } from "./project.js";
import { bindModule } from "./scope.js";

import type { TypeShape, ValueRef } from "@suss/behavioral-ir";
import type {
  ClientResponse,
  RawBranch,
  RawCodeStructure,
  RawCondition,
} from "@suss/extractor";
import type { HttpRequests } from "@suss/recognize";
import type { PythonPack } from "./pack.js";

/**
 * A library like requests, declared the way a pack declares one: the
 * verbs and `send(method, url)` on the module and on a `Session`.
 */
function httpclient(
  response: ClientResponse = {},
  constructors: readonly string[] = ["Session"],
): HttpRequests {
  return httpRequests({
    client: anyOf(
      imported({ from: ["httpclient"], named: ["*", "get", "post", "send"] }),
      ...(constructors.length === 0
        ? []
        : [
            constructedFrom({ from: ["httpclient"], named: [...constructors] }),
          ]),
    ),
  })
    .methods({
      ...verbs({ get: "GET", post: "POST" }, { at: 0, keyword: "url" }),
      send: {
        sends: { from: { at: 0, keyword: "method" } },
        url: { at: 1, keyword: "url" },
      },
    })
    .response(response);
}

const PACK: PythonPack = {
  name: "httpclient",
  protocol: "http",
  discovery: [],
  contextManagers: [{ module: "httpclient", returnsSelf: ["Session"] }],
};

const FILE = "app/orders.py";

/**
 * The units, with the facts a project run hands discovery, since the
 * rules are what say a receiver was built by the library's constructor.
 */
async function unitsIn(
  source: string,
  requests: HttpRequests = httpclient(),
): Promise<RawCodeStructure[]> {
  return unitsOf(source, [
    { ...PACK, requestRecognizers: requestRecognizersOf([requests]) },
  ]);
}

async function unitsOf(
  source: string,
  packs: PythonPack[],
): Promise<RawCodeStructure[]> {
  const tree = await parsePython(source);
  const root = tree.rootNode;
  const module = bindModule(root);
  const facts = factsForFile({ file: FILE, root, module, packs });
  return clientCallUnits(root, packs, { filePath: FILE, facts });
}

/** The method and path of the first unit, for the common case. */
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

describe("a function that calls a request function", () => {
  it("is a client of the boundary the call states", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        '    return httpclient.get("/orders")',
      ].join("\n"),
    );

    expect(units).toHaveLength(1);
    expect(units[0]?.identity.kind).toBe("client");
    expect(units[0]?.identity.exportPath).toEqual(["load"]);
    expect(boundary(units)).toEqual({ method: "GET", path: "/orders" });
  });

  it("keeps the host of an absolute URL beside its path", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def photos(page):",
        '    return httpclient.get(f"https://photos.example.net/v2/list?page={page}")',
        "",
        "def orders():",
        '    return httpclient.get("/orders")',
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
      ["/v2/list", "photos.example.net"],
      ["/orders", null],
    ]);
  });

  it("reads the URL written under the keyword", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        '    return httpclient.get(url="/orders", timeout=5)',
      ].join("\n"),
    );

    expect(boundary(units).path).toBe("/orders");
  });

  it("reads the method written under its own keyword", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        '    return httpclient.send(method="PUT", url="/orders")',
      ].join("\n"),
    );

    expect(boundary(units)).toEqual({ method: "PUT", path: "/orders" });
  });

  it("is a client of both boundaries when it calls twice", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def sync():",
        '    httpclient.get("/orders")',
        '    return httpclient.post("/audit")',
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

  it("keeps a request whose method nothing settles, with no method", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        "    verb = pick_verb()",
        '    return httpclient.send(verb, "/orders")',
      ].join("\n"),
    );

    expect(units[0]?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: null,
      path: "/orders",
    });
    expect(units[0]?.bindingFrom).toBeUndefined();
  });

  it("keeps a request whose method is the function's own parameter, with no method", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load(verb):",
        '    return httpclient.send(verb, "/orders")',
      ].join("\n"),
    );

    expect(units[0]?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: null,
      path: "/orders",
    });
    expect(units[0]?.bindingFrom).toEqual({
      method: [{ type: "input", inputRef: "verb", path: [] }],
    });
  });

  it("says which value of the parameter picks each request when a match on it picks one", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        'def send_it(verb="get"):',
        "    match verb:",
        '        case "get":',
        '            return httpclient.get("/orders")',
        '        case "post" | "create":',
        '            return httpclient.post("/orders")',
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
        unit.boundaryBinding?.semantics.name === "rest"
          ? unit.boundaryBinding.semantics.method
          : null,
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

  it("says nothing about a call with no arguments at all", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        "    return httpclient.get()",
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("says nothing about a receiver the library did not build", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "client = object()",
        "",
        "def load():",
        '    return client.get("/orders")',
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("says nothing about a receiver bound to something that is not a call", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "client = SESSIONS[0]",
        "",
        "def load():",
        '    return client.get("/orders")',
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("says nothing about a call the pack declares no method for", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        '    return httpclient.stream("/orders")',
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("says nothing about a call whose callee is itself a call", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        '    return getattr(httpclient, "get")("/orders")',
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("reads a session call on a receiver a with block opened", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        "    with httpclient.Session() as session:",
        '        return session.get("/orders")',
      ].join("\n"),
    );

    expect(boundary(units)).toEqual({ method: "GET", path: "/orders" });
  });

  it("says nothing about a with block over a constructor no pack declared", async () => {
    const units = await unitsIn(
      [
        "import contextlib",
        "",
        "def load():",
        "    with contextlib.nullcontext() as session:",
        '        return session.get("/orders")',
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("reads a session call written inside a nested function", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "session = httpclient.Session()",
        "",
        "def outer():",
        "    def inner():",
        '        return session.get("/orders")',
        "    return inner",
      ].join("\n"),
    );

    expect(units.map((unit) => unit.identity.name)).toEqual(["inner"]);
  });

  it("says which members of the response mean what, when the pack said", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        '    return httpclient.get("/orders")',
      ].join("\n"),
      httpclient({
        statusCode: ["status_code"],
        success: ["ok"],
        body: ["json"],
        failureDelivery: "response",
        redirectDelivery: "followed",
      }),
    );

    expect(units[0]).toMatchObject({
      statusAccessors: ["status_code"],
      successAccessors: ["ok"],
      bodyAccessors: ["json"],
      failureDelivery: "response",
      redirectDelivery: "followed",
    });
  });

  it("records the body fields a caller reads, through whatever name it gives the parsed body", async () => {
    const units = await unitsIn(
      [
        "import json",
        "import httpclient",
        "",
        "PAYER = 'payer_name'",
        "",
        "def named(invoice_id):",
        '    resp = httpclient.get(f"/invoices/{invoice_id}")',
        "    invoice = resp.json()",
        "    return invoice[PAYER]",
        "",
        "def inline(invoice_id):",
        '    resp = httpclient.get(f"/receipts/{invoice_id}")',
        '    return resp.json().get("payer_name")',
        "",
        "def nested(invoice_id):",
        '    resp = httpclient.get(f"/refunds/{invoice_id}")',
        '    lines = resp.json()["lines"]',
        '    return lines["first"], resp.status_code',
        "",
        "def decoded(invoice_id):",
        '    resp = httpclient.get(f"/credits/{invoice_id}")',
        '    return json.loads(resp.text)["payer_name"]',
      ].join("\n"),
      httpclient({ statusCode: ["status_code"], body: ["json", "text"] }),
    );

    expect(
      units.map(
        (unit) =>
          `${unit.identity.name}: ${JSON.stringify(unit.branches.map((branch) => branch.expectedInput ?? null))}`,
      ),
    ).toEqual([
      'named: [{"type":"record","properties":{"json":{"type":"record","properties":{"payer_name":{"type":"unknown"}}}}}]',
      'inline: [{"type":"record","properties":{"json":{"type":"record","properties":{"payer_name":{"type":"unknown"}}}}}]',
      'nested: [{"type":"record","properties":{"json":{"type":"record","properties":{"lines":{"type":"record","properties":{"first":{"type":"unknown"}}}}}}}]',
      'decoded: [{"type":"record","properties":{"text":{"type":"record","properties":{"payer_name":{"type":"unknown"}}}}}]',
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
      ['kind = body["kind"]', "if is_wrapped:", '    body = body["data"]'],
      {
        kind: unknown,
        data: record({ items: optionalShape(unknown) }, { nullSafe: true }),
        items: optionalShape(unknown),
      },
    ],
  ])("reads a body field off %s", async (_title, lines, properties) => {
    const [unit] = await unitsIn(
      [
        "import httpclient",
        "",
        "def load(is_wrapped):",
        '    body = httpclient.get("/orders").json()',
        ...lines.map((line) => `    ${line}`),
        '    return kind, body["items"]',
      ].join("\n"),
      httpclient({ body: ["json"] }),
    );
    expect(unit?.branches.map((branch) => branch.expectedInput)).toEqual([
      record({ json: record(properties) }),
    ]);
  });

  it.each([
    ['body["message"]', [["message"]]],
    ['body.get("message")', [["message"]]],
    ['body.get("message", None)', [["message"]]],
    ['body.get("message") or body.get("error")', [["message", "error"]]],
    ['body.get("message") or body["error"]', [["message", "error"]]],
    ['body["message"] or body["error"]', [["message"]]],
    ['body.get("message", body.get("error"))', [["message", "error"]]],
    ['body.get("message", body["error"])', [["error"]]],
    ['(body.get("message")) or "failed"', []],
    ['body.get("message", "failed")', []],
    ['str(body.get("message")) or body.get("error")', [["message"]]],
    ['len(body["items"]) if body.get("items") else 0', []],
    ['body.get("items") and 1', []],
    ['httpclient.get("/x", body["id"])', [["id"]]],
    ['body.get("error", {}).get("message", "failed")', []],
    ['body.get("error", {}).get("message")', [["error"]]],
    ['body["error"].get("message", "failed")', [["error"]]],
  ])("needs of the body what %s can't do without", async (expression, keys) => {
    const [unit] = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        '    body = httpclient.get("/orders").json()',
        `    return ${expression}`,
      ].join("\n"),
      httpclient({ body: ["json"] }),
    );
    expect(keysNeededIn(unit, "json")).toEqual(keys);
  });

  /** What a client with these lines after the request needs of the body, on any of its paths. */
  const neededAfter = async (lines: string): Promise<string[]> => {
    const [unit] = await loading(lines);
    const needed = (unit?.branches ?? []).flatMap(({ expectedInput }) => {
      const body =
        expectedInput?.type === "record"
          ? expectedInput.properties.json
          : undefined;
      return body?.type === "record" ? neededKeys(body) : [];
    });
    return [...new Set(needed.map((keys) => keys.join("|")))];
  };

  const loading = (lines: string) =>
    unitsIn(
      [
        "import httpclient",
        "",
        "def load(options):",
        '    body = httpclient.get("/orders").json()',
        '    m = "F"',
        ...lines.split("\n").map((line) => `    ${line}`),
        "    return m",
      ].join("\n"),
      httpclient({ body: ["json"] }),
    );

  it.each([
    'if body.get("error"):\n    m = body["error"]["message"]',
    'if body.get("error"):\n    m = body["error"]\nelif body.get("message"):\n    m = body["message"]',
    'if "error" in body:\n    m = body["error"]["message"]',
    'if "error" not in body:\n    m = "G"\nelse:\n    m = body["error"]["message"]',
    'if "error" not in body:\n    return None\nm = body["error"]["message"]',
    'if isinstance(body.get("error"), dict):\n    m = body["error"]["message"]',
    'if body.get("error") is not None:\n    m = body["error"]["message"]',
    'if body.get("error") and options:\n    m = body["error"]["message"]',
    'if body.get("error"):\n    m = [body["error"]["message"] for one in options]',
    'error = body.get("error")\nif error:\n    m = error["message"]',
    'error = body.get("error")\nif isinstance(error, dict):\n    m = error["message"]\nelif isinstance(error, str):\n    m = error',
    'if (error := body.get("error")):\n    m = error["message"]',
    'm = body["error"] if "error" in body else None',
    'm = "error" in body and body["error"]["message"]',
    'match body.get("error"):\n    case None:\n        m = "G"\n    case _:\n        m = body["error"]["message"]',
    'try:\n    m = body["error"]["message"]\nexcept KeyError:\n    m = "G"',
    'try:\n    m = body["error"]\nexcept LookupError:\n    m = "G"',
  ])("copes without a field after the test in %j", async (lines) => {
    expect(await neededAfter(lines)).toEqual([]);
  });

  it.each([
    ['m = body["error"]', ["error"]],
    ['error = body.get("error")\nm = error', ["error"]],
    ['if "error" not in body:\n    m = body["error"]["message"]', ["error"]],
    [
      'if body.get("error"):\n    m = "G"\nelse:\n    m = body["error"]["message"]',
      ["error"],
    ],
    ['if body.get("error"):\n    m = "G"\nm = body["error"]', ["error"]],
    ['m = body["error"]\nif body.get("error"):\n    m = "G"', ["error"]],
    ['if body["error"]["message"]:\n    m = "G"', ["error"]],
    [
      'if body.get("error"):\n    m = body["error"]\nm = m + body["detail"]',
      ["detail"],
    ],
    ['if options.get("error"):\n    m = "G"\nm = body["error"]', ["error"]],
    ['if body.get("code") == "LIMIT":\n    m = "limit"', ["code"]],
    // `except Exception` catches every bug as well, so it isn't about the key.
    ['try:\n    m = body["error"]\nexcept Exception:\n    m = "G"', ["error"]],
    ['try:\n    m = body["error"]\nexcept ValueError:\n    m = "G"', ["error"]],
  ])("needs a field with no test in front of it in %j", async (lines, keys) => {
    expect(await neededAfter(lines)).toEqual(keys);
  });

  it.each([
    [
      'part = body.get("error")\nif not part:\n    return 1\npart = body.get("detail")\nm = part["text"]',
      ["detail"],
    ],
    [
      'part = body["error"]\nm = part\npart = body.get("detail")\nif part:\n    m = part["text"]',
      ["error"],
    ],
    [
      'part = body.get("detail")\nif options:\n    part = "G"\nm = part',
      ["detail"],
    ],
    [
      'inner = body\nif options:\n    inner = body.get("data", {})\nif inner.get("error"):\n    m = inner["error"]["text"]',
      [],
    ],
  ])("goes by the value a name has at the read in %j", async (lines, keys) => {
    expect(await neededAfter(lines)).toEqual(keys);
  });

  it.each([
    ['if not body.get("ok"):\n    raise ValueError()', ["ok"]],
    ['assert body.get("ok")', ["ok"]],
    [
      'match body.get("ok"):\n    case None:\n        raise ValueError()\n    case _:\n        m = "G"',
      ["ok"],
    ],
    [
      'if not body.get("error"):\n    raise ValueError()\nm = body["error"]["message"]',
      ["error"],
    ],
    [
      'error = body.get("error")\nif not error:\n    raise ValueError()\nm = error["message"]',
      ["error"],
    ],
    [
      'if "error" in body:\n    return body["error"]["message"]\nraise ValueError()',
      ["error"],
    ],
    [
      'if "error" in body:\n    m = body["error"]\nelif options:\n    m = "G"\nelse:\n    raise ValueError()',
      ["error"],
    ],
    [
      'match body.get("error"):\n    case None:\n        raise ValueError()\n    case _:\n        m = body["error"]["message"]',
      ["error"],
    ],
    [
      'match body.get("error"):\n    case dict():\n        return body["error"]["message"]\nraise ValueError()',
      ["error"],
    ],
  ])("needs a field it raises without in %j", async (lines, keys) => {
    expect(await neededAfter(lines)).toEqual(keys);
  });

  it.each([
    'if "error" not in body:\n    raise ValueError()\nraise ValueError(body["error"]["message"])',
    'if "error" in body:\n    m = body["error"]["message"]\nraise ValueError(m)',
    'm = body["error"]["message"] if "error" in body else "G"\nraise ValueError(m)',
    'if "error" in body:\n    raise ValueError(body["error"]["message"])',
    'match body.get("error"):\n    case None:\n        m = "G"\n    case dict():\n        m = body["error"]["message"]\n    case _:\n        raise ValueError()',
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
        await neededAfter('if "message" in body:\n    m = body["detail"]'),
      ).toEqual(["detail"]);
    },
  );

  it.each([
    ['page = body["page"]\nm = page["next"] if page else None', true],
    ['page = body["page"]\nif page is not None:\n    m = page["next"]', true],
    ['m = body["page"] and body["page"]["next"]', true],
    ['m = body["page"]["next"]', false],
    ['if "page" in body:\n    m = body["page"]["next"]', false],
    ['page = body["page"]\nm = "G" if page else page["next"]', false],
  ])("copes with null for the page in %j: %j", async (lines, copes) => {
    const [unit] = await loading(lines);
    const reads = unit?.branches.at(-1)?.expectedInput;
    const json = reads?.type === "record" ? reads.properties.json : undefined;
    const page = json?.type === "record" ? json.properties.page : undefined;
    const sent = page === undefined ? undefined : shapeWhereSent(page);
    expect(sent?.type === "record" && sent.nullSafe === true).toBe(copes);
  });

  it.each([
    ['body.get("items", [])', ["json.items"]],
    ['body.get("items") or []', ["json.items"]],
    [
      'body.get("items") or body.get("results") or []',
      ["json.items|json.results"],
    ],
    ['body.get("page", {}).get("total", 0)', ["json.page", "json.page.total"]],
    ['body.get("items")', []],
    ['body["items"] or []', []],
    ['body.get("items") or body', []],
    ['body.get("items", body)', []],
    ['body.get("items") or list(body.values())', []],
    ['body.get("items", body["results"])', []],
    ['body.get("items") or body.get("results")', []],
  ])("lists what %s has a default for", async (expression, choices) => {
    const [unit] = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        '    body = httpclient.get("/orders").json()',
        `    return ${expression}`,
      ].join("\n"),
      httpclient({ body: ["json"] }),
    );
    expect(choicesWithDefaultIn(unit)).toEqual(choices);
  });

  it("reads a field off a key lookup and off its default in the body, and leaves it out when the default is another variable, a call or a non-empty dict", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        'FALLBACK_DICT = {"items": []}',
        'FALLBACK_TEXT = "none"',
        "EMPTY_DICT = {}",
        "",
        "def make_default():",
        '    return {"items": []}',
        "",
        "def or_body():",
        '    body = httpclient.get("/orders").json()',
        '    out = body.get("data") or body',
        '    return out["items"]',
        "",
        "def get_body():",
        '    body = httpclient.get("/orders").json()',
        '    out = body.get("data", body)',
        '    return out["items"]',
        "",
        "def get_body_inline():",
        '    body = httpclient.get("/orders").json()',
        '    return body.get("data", body)["items"]',
        "",
        "def get_alias_body():",
        '    body = httpclient.get("/orders").json()',
        "    fallback = body",
        '    out = body.get("data", fallback)',
        '    return out["items"]',
        "",
        "def get_other_field():",
        '    body = httpclient.get("/orders").json()',
        '    out = body.get("data", body.get("payload"))',
        '    return out["items"]',
        "",
        "def get_other_var(other):",
        '    body = httpclient.get("/orders").json()',
        '    out = body.get("data", other)',
        '    return out["items"]',
        "",
        "def get_call():",
        '    body = httpclient.get("/orders").json()',
        '    out = body.get("data", make_default())',
        '    return out["items"]',
        "",
        "def get_const_dict():",
        '    body = httpclient.get("/orders").json()',
        '    out = body.get("data", FALLBACK_DICT)',
        '    return out["items"]',
        "",
        "def get_empty_dict():",
        '    body = httpclient.get("/orders").json()',
        '    out = body.get("data", {})',
        '    return out["items"]',
        "",
        "def or_empty_dict():",
        '    body = httpclient.get("/orders").json()',
        '    out = body.get("data") or {}',
        '    return out["items"]',
        "",
        "def get_const_empty_dict():",
        '    body = httpclient.get("/orders").json()',
        '    out = body.get("data", EMPTY_DICT)',
        '    return out["items"]',
        "",
        "def get_empty_list():",
        '    body = httpclient.get("/orders").json()',
        '    out = body.get("data", [])',
        '    return out["items"]',
        "",
        "def get_none():",
        '    body = httpclient.get("/orders").json()',
        '    out = body.get("data", None)',
        '    return out["items"]',
        "",
        "def get_const_text():",
        '    body = httpclient.get("/orders").json()',
        '    out = body.get("data", FALLBACK_TEXT)',
        '    return out["items"]',
      ].join("\n"),
      httpclient({ body: ["json"] }),
    );

    const byName = new Map(
      units.map((unit) => [
        unit.identity.name,
        unit.branches[0]?.expectedInput ?? null,
      ]),
    );
    const dataField = (name: string) => {
      const root = byName.get(name);
      if (root?.type !== "record") {
        return null;
      }
      const json = root.properties.json;
      const record =
        json?.type === "union"
          ? json.variants.find((variant) => variant.type === "record")
          : json;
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
      "get_body",
      "get_body_inline",
      "get_alias_body",
    ]) {
      const read = record({ ...itemsIfThere, data: oneOfTwo });
      expect(byName.get(name), name).toEqual(
        record({ json: optionalShape(read) }),
      );
    }
    expect(byName.get("get_other_field")).toEqual(
      record({ json: record({ data: oneOfTwo, payload: oneOfTwo }) }),
    );

    for (const name of ["get_other_var", "get_call", "get_const_dict"]) {
      expect(dataField(name), name).toEqual(optionalUnknown);
    }

    for (const name of [
      "get_empty_dict",
      "or_empty_dict",
      "get_const_empty_dict",
      "get_empty_list",
      "get_none",
      "get_const_text",
    ]) {
      expect(dataField(name), name).toEqual(needsItems);
    }
  });

  it("puts a read of a reused name on the request it has there", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def both():",
        '    resp = httpclient.get("/invoices")',
        '    payer = resp.json()["payer_name"]',
        '    resp = httpclient.get("/receipts")',
        '    return payer, resp.json()["total"]',
      ].join("\n"),
      httpclient({ body: ["json"] }),
    );

    const fields = units.map((unit) => {
      const semantics = unit.boundaryBinding?.semantics;
      const path = semantics?.name === "rest" ? semantics.path : null;
      const read = unit.branches.flatMap((branch) =>
        branch.expectedInput?.type === "record" &&
        branch.expectedInput.properties.json?.type === "record"
          ? Object.keys(branch.expectedInput.properties.json.properties)
          : [],
      );
      return `${path}: ${read.join(",")}`;
    });
    expect(fields).toEqual(["/invoices: payer_name", "/receipts: total"]);
  });

  it("reads whether one call follows redirects off the pack's keyword", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def check_session():",
        '    return httpclient.get("/session", allow_redirects=False)',
        "",
        "def load():",
        '    return httpclient.get("/orders")',
      ].join("\n"),
      httpclient({
        redirectDelivery: "followed",
        redirectOption: { name: "allow_redirects", handsBack: [false] },
      }),
    );

    const deliveryOf = (name: string) =>
      units.find((unit) => unit.identity.name === name)?.redirectDelivery;
    expect([deliveryOf("check_session"), deliveryOf("load")]).toEqual([
      "response",
      "followed",
    ]);
  });

  it("gives one branch per path the caller takes after the call", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        '    response = httpclient.get("/orders")',
        "    if response.status_code == 404:",
        "        return None",
        "    return response.json()",
      ].join("\n"),
    );

    expect(units[0]?.branches).toHaveLength(2);
    expect(units[0]?.branches[0]?.conditions[0]?.structured).toEqual({
      type: "comparison",
      left: {
        type: "dependency",
        name: "response",
        accessChain: ["status_code"],
      },
      op: "eq",
      right: { type: "literal", value: 404 },
    });
  });

  it("keeps one branch for a caller that returns nothing at all", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        '    httpclient.get("/orders")',
      ].join("\n"),
    );

    expect(units[0]?.branches).toHaveLength(1);
    expect(units[0]?.branches[0]?.isDefault).toBe(true);
  });

  it("gives each arm of a status test a branch in a caller that never returns", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def refresh(orders):",
        '    response = httpclient.get("/orders")',
        "    if response.status_code == 404:",
        "        orders.clear()",
        "    if orders:",
        "        orders.sort()",
        "    orders.mark_loaded()",
      ].join("\n"),
      httpclient({ statusCode: ["status_code"] }),
    );

    const conditions = (units[0]?.branches ?? []).map((branch) =>
      branch.conditions.map(
        (condition) => `${condition.polarity} ${condition.sourceText}`,
      ),
    );
    expect(conditions).toEqual([
      [],
      ["positive response.status_code == 404"],
      ["negative response.status_code == 404"],
    ]);
  });

  it("keeps each case of a match on the status when the cases rejoin and the body goes on", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def refresh(orders):",
        '    response = httpclient.get("/orders")',
        "    match response.status_code:",
        "        case 404:",
        "            orders.clear()",
        "        case _:",
        "            orders.sort()",
        "    orders.mark_loaded()",
      ].join("\n"),
      httpclient({ statusCode: ["status_code"] }),
    );

    const conditions = (units[0]?.branches ?? []).map((branch) =>
      branch.conditions.map(
        (condition) => `${condition.polarity} ${condition.sourceText}`,
      ),
    );
    expect(conditions).toEqual([
      [],
      ["positive response.status_code == 404"],
      ["negative response.status_code == 404"],
    ]);
  });

  it("keeps one branch for a caller that tests nothing", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        '    return httpclient.get("/orders")',
      ].join("\n"),
    );

    expect(units[0]?.branches).toHaveLength(1);
    expect(units[0]?.branches[0]?.isDefault).toBe(true);
  });

  it("ends a path where the caller raises on a failed response", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        '    response = httpclient.get("/orders")',
        "    if response.status_code >= 400:",
        '        raise RuntimeError("request failed")',
        "    return response.json()",
      ].join("\n"),
    );

    expect(outline(units[0])).toEqual([
      "throw positive response.status_code >= 400",
      "return negative response.status_code >= 400",
    ]);
    expect(units[0]?.branches[0]?.terminal.exceptionType).toBe("RuntimeError");
  });

  it("ends a raise the try around it catches on the handler's return, under the raise's test", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load():",
        "    try:",
        '        response = httpclient.get("/orders")',
        "        if response.status_code >= 400:",
        '            raise ValueError("request failed")',
        "        return response.json()",
        "    except ValueError:",
        "        return None",
      ].join("\n"),
    );

    // The raise keeps its branch here, and assembly drops it since nothing gets past the except.
    expect(outline(units[0])).toEqual([
      "throw positive response.status_code >= 400",
      "return negative response.status_code >= 400",
      "return positive catch",
      "return positive response.status_code >= 400",
    ]);
    const raised = units[0]?.branches[0];
    expect(raised === undefined ? null : raiseLeaves(raised)).toBe("no");
  });

  it("gives a raise of what was caught the class of the raise that reached the handler", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "class NotFound(Exception):",
        "    pass",
        "",
        "def load():",
        "    try:",
        '        response = httpclient.get("/orders")',
        "        if response.status_code == 404:",
        "            raise NotFound()",
        "        return response.json()",
        "    except NotFound as error:",
        "        print(error)",
        "        raise error",
      ].join("\n"),
    );

    expect(outline(units[0])).toEqual([
      "return negative response.status_code == 404",
      "throw positive catch",
      "throw positive response.status_code == 404",
    ]);
    const carried = units[0]?.branches[2];
    expect(carried?.terminal.exceptionType).toBe("NotFound");
    expect(carried?.location.start).toBe(14);
  });

  it("leaves the calls a caught raise jumped over off the handler's path, past two tests and out of a loop", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def load(cache):",
        "    try:",
        '        response = httpclient.get("/orders")',
        "        if response.status_code >= 400:",
        "            if response.status_code != 404:",
        '                raise ValueError("request failed")',
        "        for order in response.json():",
        "            if order is None:",
        '                raise ValueError("empty order")',
        "        cache.store(response)",
        "        return response",
        "    except ValueError:",
        "        return None",
      ].join("\n"),
    );

    const returns = withCalls(units[0]).filter((line) =>
      line.startsWith("return"),
    );
    expect(returns).toEqual([
      "return positive response.status_code >= 400 & negative response.status_code != 404 & negative loop exited via throw: response.json() | httpclient.get, response.json, ValueError, cache.store",
      "return negative response.status_code >= 400 & negative loop exited via throw: response.json() | httpclient.get, response.json, ValueError, cache.store",
      "return positive catch | httpclient.get, ValueError, response.json, ValueError, cache.store",
      "return positive response.status_code >= 400 & positive response.status_code != 404 | httpclient.get, ValueError",
      "return positive response.status_code >= 400 & negative response.status_code != 404 & positive some iteration of: response.json() & positive order is None | httpclient.get, response.json, ValueError",
      "return negative response.status_code >= 400 & positive some iteration of: response.json() & positive order is None | httpclient.get, response.json, ValueError",
    ]);
  });

  it("reads the status test in a helper the caller hands the response to", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def check_response(resp):",
        "    if resp.status_code >= 400:",
        '        raise RuntimeError("request failed")',
        "    return resp.json()",
        "",
        "def load():",
        '    response = httpclient.get("/orders")',
        "    return check_response(response)",
      ].join("\n"),
    );

    const thrown = units[0]?.branches.find(
      (branch) => branch.terminal.kind === "throw",
    );
    expect(thrown?.conditions[0]?.structured).toEqual({
      type: "comparison",
      left: {
        type: "dependency",
        name: "response",
        accessChain: ["status_code"],
      },
      op: "gte",
      right: { type: "literal", value: 400 },
    });
    expect(thrown?.location).toEqual({ start: 10, end: 10 });
    expect(units[0]?.branches).toHaveLength(2);
  });

  it("keeps every status two helpers handed the response test, one after the other", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def ensure_ok(resp):",
        "    if resp.status_code == 404:",
        "        return None",
        "    if resp.status_code == 409:",
        '        return "conflict"',
        "    if resp.status_code == 429:",
        '        return "retry"',
        "    if resp.status_code >= 500:",
        '        return "server"',
        '    return "ok"',
        "",
        "def read_body(resp):",
        "    if resp.status_code == 204:",
        "        return None",
        "    if resp.status_code == 202:",
        '        return "pending"',
        "    if resp.status_code == 206:",
        '        return "partial"',
        "    if resp.status_code == 200:",
        "        return resp.json()",
        "    return None",
        "",
        "def get_thing(thing_id):",
        '    resp = httpclient.get(f"/things/{thing_id}")',
        "    ensure_ok(resp)",
        "    return read_body(resp)",
      ].join("\n"),
    );

    expect(units[0]?.branches).toHaveLength(25);
  });

  it("reads the status test in a helper handed the request call itself, awaited or not", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def check_response(resp):",
        "    if resp.status_code >= 400:",
        '        raise RuntimeError("request failed")',
        "    return resp.json()",
        "",
        "def load():",
        '    return check_response(httpclient.get("/orders"))',
        "",
        "async def load_later():",
        '    return check_response(await httpclient.get("/orders"))',
      ].join("\n"),
    );

    for (const unit of units) {
      const thrown = unit.branches.find(
        (branch) => branch.terminal.kind === "throw",
      );
      expect(thrown?.conditions[0]?.structured).toEqual({
        type: "comparison",
        left: {
          type: "dependency",
          name: "httpclient.get",
          accessChain: ["status_code"],
        },
        op: "gte",
        right: { type: "literal", value: 400 },
      });
      expect(unit.branches).toHaveLength(2);
    }
    expect(units).toHaveLength(2);
  });

  it("follows a helper handed the response by keyword, or its parsed body", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "class Orders:",
        "    def unwrap(self, payload):",
        "        if payload.error:",
        "            raise RuntimeError(payload.error)",
        "        return payload.data",
        "",
        "    def ensure_ok(self, label, resp=None):",
        "        if resp.status_code >= 500:",
        '            raise RuntimeError("server error")',
        "",
        "    def load(self):",
        '        response = httpclient.get("/orders")',
        '        self.ensure_ok("orders", resp=response)',
        "        payload = response.json()",
        "        return self.unwrap(payload)",
      ].join("\n"),
      httpclient({ body: ["json"] }),
    );

    expect(outline(units[0])).toEqual([
      "throw positive resp.status_code >= 500",
      "throw negative resp.status_code >= 500 & positive payload.error",
      "return negative resp.status_code >= 500 & negative payload.error",
    ]);
    const tested = JSON.stringify(units[0]?.branches[1]?.conditions);
    expect(tested).toContain('"name":"response"');
    expect(tested).toContain('"name":"payload"');
  });

  const checkResponse = [
    "import httpclient",
    "",
    "def check_response(resp):",
    "    if resp.status_code >= 400:",
    '        raise RuntimeError("request failed")',
    "    return resp",
    "",
  ];

  it("keeps the guard around a hand-off, and the path where the guard was false", async () => {
    const units = await unitsIn(
      [
        ...checkResponse,
        "def load(strict):",
        '    response = httpclient.get("/orders")',
        "    if strict:",
        "        check_response(response)",
        "    return response",
      ].join("\n"),
    );

    expect(outline(units[0])).toEqual([
      "throw positive strict & positive resp.status_code >= 400",
      "return positive strict & negative resp.status_code >= 400",
      "return negative strict",
    ]);
  });

  it("returns once on each path past a hand-off under a guard at the end of the caller", async () => {
    const units = await unitsIn(
      [
        ...checkResponse,
        "def load(strict):",
        '    response = httpclient.get("/orders")',
        "    if strict:",
        "        check_response(response)",
      ].join("\n"),
    );

    expect(outline(units[0])).toEqual([
      "throw positive strict & positive resp.status_code >= 400",
      "return positive strict & negative resp.status_code >= 400",
      "return negative strict",
    ]);
    expect(units[0]?.branches.map(({ isDefault }) => isDefault)).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("ends a path at the hand-off with what the caller did before the call, and nothing after it", async () => {
    const units = await unitsIn(
      [
        ...checkResponse,
        "def load(verbose):",
        '    response = httpclient.get("/orders")',
        "    check_response(response)",
        "    record(response)",
        "    if verbose:",
        '        return response.json()["items"]',
        "    return response",
      ].join("\n"),
      httpclient({ body: ["json"] }),
    );

    expect(outline(units[0])).toEqual([
      "throw positive resp.status_code >= 400",
      "return positive verbose & negative resp.status_code >= 400",
      "return negative verbose & negative resp.status_code >= 400",
    ]);
    const [thrown, verbose] = units[0]?.branches ?? [];
    const callees = (branch: RawBranch | undefined) =>
      (branch?.effects ?? []).flatMap((effect) =>
        effect.type === "invocation" ? [effect.callee] : [],
      );
    expect(callees(thrown)).not.toContain("record");
    expect(callees(verbose)).toContain("record");
    expect(thrown?.expectedInput).toBeUndefined();
    expect(verbose?.expectedInput).toBeDefined();
  });

  it("leaves the caller alone when the helper never tests what it got", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "def record(resp, label):",
        "    if label:",
        '        raise RuntimeError("no label")',
        "",
        "def load():",
        '    response = httpclient.get("/orders")',
        '    record(response, "orders")',
        "    return response",
      ].join("\n"),
    );

    expect(outline(units[0])).toEqual(["return "]);
  });

  it("reads a call inside a method of a class", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "class Orders:",
        "    def load(self):",
        '        return httpclient.get("/orders")',
      ].join("\n"),
    );

    expect(units).toHaveLength(1);
    expect(units[0]?.identity.name).toBe("load");
  });

  it("reads a session call on a client the constructor stored on the instance", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "class Orders:",
        "    def __init__(self):",
        "        self.client = httpclient.Session()",
        "",
        "    def load(self):",
        '        return self.client.get("/orders")',
      ].join("\n"),
    );

    expect(units.map((unit) => unit.identity.name)).toEqual(["load"]);
    expect(boundary(units)).toEqual({ method: "GET", path: "/orders" });
  });

  it("reads a session call on a client the class holds as an attribute", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "class Orders:",
        "    client = httpclient.Session()",
        "",
        "    def load(self):",
        '        return self.client.get("/orders")',
      ].join("\n"),
    );

    expect(boundary(units)).toEqual({ method: "GET", path: "/orders" });
  });

  it("reads a session call on a client a property hands back", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "class Orders:",
        "    def __init__(self):",
        "        self._client = httpclient.Session()",
        "",
        "    @property",
        "    def client(self):",
        "        return self._client",
        "",
        "    def load(self):",
        '        return self.client.get("/orders")',
      ].join("\n"),
    );

    expect(boundary(units)).toEqual({ method: "GET", path: "/orders" });
  });

  it("says nothing about a client a dataclass declares as a field, which its constructor may replace", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "from dataclasses import dataclass",
        "",
        "@dataclass",
        "class Orders:",
        "    client: httpclient.Session = httpclient.Session()",
        "",
        "    def load(self):",
        '        return self.client.get("/orders")',
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("reads a session call on a client a plain class declares as an annotated attribute", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "class Orders:",
        "    client: httpclient.Session = httpclient.Session()",
        "",
        "    def load(self):",
        '        return self.client.get("/orders")',
      ].join("\n"),
    );

    expect(boundary(units)).toEqual({ method: "GET", path: "/orders" });
  });

  it("reads a session call on a client some other method stored", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "class Orders:",
        "    def connect(self):",
        "        self.client = httpclient.Session()",
        "",
        "    def load(self):",
        '        return self.client.get("/orders")',
      ].join("\n"),
    );

    expect(boundary(units)).toEqual({ method: "GET", path: "/orders" });
  });

  it("says nothing about an instance attribute the library did not build", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "class Orders:",
        "    def __init__(self):",
        "        self.client = object()",
        "",
        "    def load(self):",
        '        return self.client.get("/orders")',
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("takes no session calls when the pack declares no constructor", async () => {
    const units = await unitsIn(
      [
        "import httpclient",
        "",
        "session = httpclient.Session()",
        "",
        "def load():",
        '    return session.get("/orders")',
      ].join("\n"),
      httpclient({}, []),
    );

    expect(units).toEqual([]);
  });
});

const MEMBER_VALUES: Record<string, (status: number) => number | boolean> = {
  status_code: (status) => status,
  ok: (status) => status < 400,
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

describe("which paths a field of the response is read on", () => {
  const LIBRARY: PythonPack = {
    ...PACK,
    requestRecognizers: requestRecognizersOf([
      httpclient({
        statusCode: ["status_code"],
        success: ["ok"],
        body: ["json"],
        raisesOnFailure: {
          method: "raise_for_status",
          passes: [100, 399],
          raises: "httpclient.HTTPError",
        },
      }),
    ]),
    libraryExceptions: {
      "httpclient.HTTPError": { extends: "builtins.OSError" },
    },
  };
  const TITLE = 'r.json()["title"]';

  /** Each path of a function with these lines, with the fields of the body that are read on it. */
  async function readsIn(...body: string[]): Promise<string[]> {
    const source = [
      "import httpclient",
      "def fetch(wanted):",
      ...body.map((line) => `    ${line}`),
    ].join("\n");
    const [unit] = await unitsOf(source, [LIBRARY]);
    return outline(unit)
      .map((line, at) => {
        const reads = unit?.branches[at]?.expectedInput;
        const json = reads?.type === "record" ? reads.properties["json"] : null;
        const fields =
          json?.type === "record" ? Object.keys(json.properties) : [];
        return `${line} | ${fields.join(", ")}`;
      })
      .sort();
  }

  const GET = 'r = httpclient.get("/item")';

  it.each([
    ["a conditional expression", `x = ${TITLE} if r.ok else None`],
    ["one that is an argument", `print(${TITLE} if r.ok else None)`],
    ["an `and`", `x = r.ok and ${TITLE}`],
  ])("puts it where %s lets it run", async (_title, line) => {
    expect(await readsIn(GET, line, "return 1")).toEqual([
      "return negative r.ok | ",
      "return positive r.ok | title",
    ]);
  });

  it("puts one in an `and` in an `or` where both sides of the `and` ran", async () => {
    const and = `(r.ok and ${TITLE})`;
    expect(await readsIn(GET, `x = ${and} or None`, "return 1")).toEqual([
      `return negative ${and} | `,
      `return positive ${and} | title`,
    ]);
  });

  it("puts it where an `or` goes on to it", async () => {
    expect(await readsIn(GET, `x = not r.ok or ${TITLE}`, "return 1")).toEqual([
      "return negative not r.ok | title",
      "return positive not r.ok | ",
    ]);
  });

  it("puts one in an `if` on the arm that states the status test in front of it", async () => {
    expect(
      await readsIn(
        GET,
        `if r.ok and ${TITLE} == "a":`,
        "    return 1",
        "return 0",
      ),
    ).toEqual([
      `return negative r.ok and ${TITLE} == "a" | `,
      `return positive r.ok and ${TITLE} == "a" | title`,
    ]);
  });

  it("puts it on every path when the test isn't of the status", async () => {
    expect(await readsIn(GET, `return ${TITLE} if wanted else None`)).toEqual([
      "return  | title",
    ]);
  });

  it("splits a loop's test no further than the loop does", async () => {
    const paths = await readsIn(
      GET,
      "while not r.ok and wanted:",
      "    wanted = wanted - 1",
      `return ${TITLE}`,
    );
    expect(paths.every((line) => line.endsWith("| title"))).toBe(true);
  });

  it("leaves one in a `try` off the path an error in it took to the handler", async () => {
    const paths = await readsIn(
      "try:",
      `    ${GET}`,
      "    r.raise_for_status()",
      `    return ${TITLE}`,
      "except httpclient.HTTPError as e:",
      "    if e.response.status_code == 404:",
      "        return None",
      "    raise",
    );
    const [reading, ...others] = paths.filter((line) => line.endsWith("title"));
    expect(reading).toBe("return positive r.raise_for_status() | title");
    expect(others).toEqual([]);
    expect(
      paths.filter((line) => line.includes("e.response.status_code == 404")),
    ).not.toEqual([]);
  });

  it("keeps one written before the call that raises on the failing path", async () => {
    expect(
      await readsIn(GET, `x = ${TITLE}`, "r.raise_for_status()", "return x"),
    ).toEqual([
      "return positive r.raise_for_status() | title",
      "throw negative r.raise_for_status() | title",
    ]);
  });
});

describe("the ways a caller tests a status", () => {
  const LIBRARY: PythonPack = {
    ...PACK,
    requestRecognizers: requestRecognizersOf([
      httpclient({
        statusCode: ["status_code"],
        success: ["ok"],
        body: ["json"],
        statusRanges: { is_error: [400, 599] },
        raisesOnFailure: {
          method: "raise_for_status",
          passes: [100, 399],
          raises: "httpclient.HTTPError",
        },
      }),
    ]),
    statusCodeConstants: { "httpclient.codes.not_found": 404 },
    libraryExceptions: {
      "httpclient.RequestError": { extends: "builtins.OSError" },
      "httpclient.HTTPError": { extends: "httpclient.RequestError" },
    },
  };

  async function paths(...body: string[]): Promise<string[]> {
    const source = [
      "import httpclient",
      "from http import HTTPStatus",
      "from httpclient import codes",
      "MISSING = (404, HTTPStatus.GONE)",
      "def check(response):",
      "    response.raise_for_status()",
      "def fetch(other):",
      ...body.map((line) => `    ${line}`),
    ].join("\n");
    const units = await unitsOf(source, [LIBRARY]);
    return statusesByPath(units.find((unit) => unit.identity.name === "fetch"));
  }

  const GET = 'r = httpclient.get("https://x.test/item")';
  const guardedBy = (test: string) =>
    paths(GET, `if ${test}:`, "    return None", "return r.json()");
  const MISSING_ONLY = ["return 404", "return 200 302 500"];

  it.each([
    "r.status_code == HTTPStatus.NOT_FOUND",
    "r.status_code == HTTPStatus.NOT_FOUND.value",
    "r.status_code == httpclient.codes.not_found",
    "codes.not_found == r.status_code",
    "r.status_code in (404, 410)",
    "r.status_code in [HTTPStatus.NOT_FOUND]",
    "r.status_code in {404, 410}",
    "r.status_code in MISSING",
    "r.status_code in frozenset({404})",
    "r.status_code in range(404, 411)",
    "404 <= r.status_code <= 410",
    "(status := r.status_code) == 404",
  ])("reads `%s` as a test for 404", async (test) => {
    expect(await guardedBy(test)).toEqual(MISSING_ONLY);
  });

  it.each([
    "r.status_code not in (200, 302)",
    "not r.ok",
    "r.is_error",
    "r.status_code not in range(100, 400)",
  ])("reads `%s` as a test for a failure", async (test) => {
    expect(await guardedBy(test)).toEqual(["return 404 500", "return 200 302"]);
  });

  it.each(["r.status_code // 100 != 2", "not (200 <= r.status_code < 300)"])(
    "reads `%s` as a test for anything but a success",
    async (test) => {
      expect(await guardedBy(test)).toEqual([
        "return 302 404 500",
        "return 200",
      ]);
    },
  );

  it("reads a test of a local the status was copied into", async () => {
    expect(
      await paths(
        GET,
        "status = r.status_code",
        "if status == 404:",
        "    return None",
        "return r.json()",
      ),
    ).toEqual(MISSING_ONLY);
  });

  it("reads a copied status after the response's name is given something else", async () => {
    expect(
      await paths(
        GET,
        "status = r.status_code",
        "r = other.send()",
        "if status == 404:",
        "    return None",
        "return 1",
      ),
    ).toEqual(MISSING_ONLY);
  });

  it("leaves a local that two statements set unread", async () => {
    const all = "return 200 302 404 500";

    expect(
      await paths(
        GET,
        "status = r.status_code",
        "if other:",
        "    status = 1",
        "if status == 404:",
        "    return None",
        "return r.json()",
      ),
    ).toEqual(expect.arrayContaining([all]));
  });

  it("reads a local that one branch sets, since Python raises when nothing set it", async () => {
    const seen = await paths(
      GET,
      "if other:",
      "    status = r.status_code",
      "if status == 404:",
      "    return None",
      "return r.json()",
    );
    expect(new Set(seen)).toEqual(new Set(MISSING_ONLY));
  });

  it.each([
    [
      "a parameter",
      [
        "def fetch(other, status=200):",
        `    ${GET}`,
        "    if other:",
        "        status = r.status_code",
      ],
    ],
    [
      "a `global` name",
      [
        "def fetch(other):",
        "    global status",
        `    ${GET}`,
        "    status = r.status_code",
      ],
    ],
    [
      "a name an inner function sets",
      [
        "def fetch(other):",
        `    ${GET}`,
        "    status = r.status_code",
        "    def reset():",
        "        nonlocal status",
        "        status = 1",
        "    reset()",
      ],
    ],
  ])("leaves a test of %s unread", async (_, lines) => {
    const units = await unitsOf(
      [
        "import httpclient",
        ...lines,
        "    if status == 404:",
        "        return None",
        "    return r.json()",
      ].join("\n"),
      [LIBRARY],
    );
    const seen = statusesByPath(
      units.find((unit) => unit.identity.name === "fetch"),
    );
    expect(new Set(seen)).toEqual(new Set(["return 200 302 404 500"]));
  });

  it("leaves a collection with a value suss can't tell unread", async () => {
    expect(await guardedBy("r.status_code in (404, other)")).toEqual([
      "return 200 302 404 500",
      "return 200 302 404 500",
    ]);
  });

  it("reads a case written as a constant", async () => {
    expect(
      await paths(
        GET,
        "match r.status_code:",
        "    case HTTPStatus.NOT_FOUND | HTTPStatus.GONE:",
        "        return None",
        "return r.json()",
      ),
    ).toEqual(MISSING_ONLY);
  });

  it("lists both ways through a conditional on the status", async () => {
    expect(
      await paths(GET, "return r.json() if r.status_code == 404 else None"),
    ).toEqual(MISSING_ONLY);
  });

  it("lists both ways through a test the function returns", async () => {
    expect(await paths(GET, "return r.status_code == 404")).toEqual(
      MISSING_ONLY,
    );
  });

  it("makes one path of a function that returns the status", async () => {
    expect(await paths(GET, "return r.status_code")).toEqual([
      "return 200 302 404 500",
    ]);
  });

  it("reads a test on the call itself", async () => {
    expect(
      await paths('return httpclient.get("https://x.test/item").ok'),
    ).toEqual(["return 200 302", "return 404 500"]);
  });

  it("keeps the arguments of two calls whose statuses one function tests", async () => {
    const units = await unitsOf(
      [
        "import httpclient",
        "def fetch():",
        '    if httpclient.get("https://x.test/a").status_code == 404:',
        "        return 1",
        '    if httpclient.get("https://x.test/b").status_code == 404:',
        "        return 2",
        "    return 3",
      ].join("\n"),
      [LIBRARY],
    );

    expect(units).toHaveLength(2);
    for (const { branches } of units) {
      const [first, second] = (branches[1]?.conditions ?? []).map((one) =>
        JSON.stringify(one.structured),
      );
      expect(first).toContain("https://x.test/a");
      expect(second).toContain("https://x.test/b");
    }
  });

  it.each([
    [
      "something other than the response",
      [GET, "status = other.status_code", "other.reload()"],
    ],
    [
      "a status the function sets",
      [GET, "status = r.status_code", "r.status_code = 200"],
    ],
  ])("leaves a copy of %s under the local's name", async (_, lines) => {
    const units = await unitsOf(
      [
        "import httpclient",
        "def fetch(req):",
        "    other = make()",
        ...[...lines, "if status == 404:", "    return None", "return 1"].map(
          (line) => `    ${line}`,
        ),
      ].join("\n"),
      [LIBRARY],
    );

    expect(units[0]?.branches[0]?.conditions[0]?.structured).toMatchObject({
      left: { type: "unresolved", sourceText: "status" },
    });
  });

  it("raises for a failure at `raise_for_status()`", async () => {
    expect(await paths(GET, "r.raise_for_status()", "return r.json()")).toEqual(
      expect.arrayContaining(["throw 404 500", "return 200 302"]),
    );
  });

  it("raises where the call is chained onto the request", async () => {
    expect(
      await paths(
        'return httpclient.get("https://x.test/item").raise_for_status()',
      ),
    ).toEqual(expect.arrayContaining(["throw 404 500", "return 200 302"]));
  });

  it("raises where a helper the response is handed to calls it", async () => {
    expect(await paths(GET, "check(r)", "return r.json()")).toEqual(
      expect.arrayContaining(["throw 404 500", "return 200 302"]),
    );
  });

  it("raises on a response opened with `with`", async () => {
    expect(
      await paths(
        'with httpclient.get("https://x.test/item") as r:',
        "    r.raise_for_status()",
        "    return r.json()",
      ),
    ).toEqual(expect.arrayContaining(["throw 404 500", "return 200 302"]));
  });

  it("sends the failures to an except that catches a class above the error", async () => {
    expect(
      await paths(
        GET,
        "try:",
        "    r.raise_for_status()",
        "except httpclient.RequestError:",
        "    return None",
        "return r.json()",
      ),
    ).toEqual(expect.arrayContaining(["return 404 500", "return 200 302"]));
  });

  it("does not read the method on something other than the response", async () => {
    expect(
      await paths(GET, "other.raise_for_status()", "return r.json()"),
    ).toEqual(["return 200 302 404 500"]);
  });
});

describe("a URL the constructor was given", () => {
  const RESOURCE = [
    "import httpclient",
    "",
    "class Resource:",
    "    def __init__(self, base):",
    "        self.base = base",
    "",
    "    def list(self):",
    "        return httpclient.get(self.base)",
    "",
  ];

  function paths(units: RawCodeStructure[]): string[] {
    return units
      .map((unit) => {
        const semantics = unit.boundaryBinding?.semantics;
        return semantics?.name === "rest" ? (semantics.path ?? "") : "";
      })
      .sort();
  }

  it("gives one client per construction of the class", async () => {
    const units = await unitsIn(
      [
        ...RESOURCE,
        'users = Resource("/users")',
        'orders = Resource("/orders")',
      ].join("\n"),
    );

    expect(paths(units)).toEqual(["/orders", "/users"]);
  });

  it("gives one client when the class is constructed once", async () => {
    const units = await unitsIn(
      [...RESOURCE, 'users = Resource("/users")'].join("\n"),
    );

    expect(paths(units)).toEqual(["/users"]);
  });

  it("gives one client when two constructions state the same URL", async () => {
    const units = await unitsIn(
      [
        ...RESOURCE,
        'users = Resource("/users")',
        'same = Resource("/users")',
      ].join("\n"),
    );

    expect(paths(units)).toEqual(["/users"]);
  });

  it("gives one client with no path when nothing constructs the class", async () => {
    const units = await unitsIn(RESOURCE.join("\n"));

    expect(units).toHaveLength(1);
    expect(boundary(units)).toEqual({ method: "GET", path: null });
  });

  it("leaves out a construction whose URL says nothing, when another one does", async () => {
    const units = await unitsIn(
      [
        ...RESOURCE,
        'users = Resource("/users")',
        "def build(base):",
        "    return Resource(base)",
      ].join("\n"),
    );

    expect(paths(units)).toEqual(["/users"]);
  });
});

describe("a pack that declares its requests with @suss/recognize", () => {
  const DECLARED = httpRequests({
    client: anyOf(
      imported({ from: ["httpclient"], named: ["*", "get", "fetch"] }),
      constructedFrom({ from: ["httpclient"], named: ["Session"] }),
    ),
  })
    .methods({
      ...verbs({ get: "GET" }, { at: 0, keyword: "url" }),
      fetch: {
        sends: { from: { at: 0 }, default: "GET" },
        url: { at: 1 },
      },
    })
    .response({ statusCode: ["status_code"], redirectDelivery: "followed" });

  function declaredPack(name: string): PythonPack {
    return {
      name,
      protocol: "http",
      discovery: [],
      requestRecognizers: requestRecognizersOf([DECLARED]),
    };
  }

  function requestsOf(units: RawCodeStructure[]): string[] {
    return units.map((unit) => {
      const binding = unit.boundaryBinding;
      const semantics = binding?.semantics;
      return semantics?.name === "rest"
        ? `${binding?.recognition} ${unit.identity.name} ${semantics.method} ${semantics.path ?? "(no path)"}`
        : "";
    });
  }

  it("makes a client of each request, with the response members it declared", async () => {
    const units = await unitsOf(
      [
        "from httpclient import get",
        "",
        "def load():",
        '    return get("/orders")',
      ].join("\n"),
      [declaredPack("httpclient")],
    );

    expect(requestsOf(units)).toEqual(["httpclient load GET /orders"]);
    expect(units[0]?.statusAccessors).toEqual(["status_code"]);
    expect(units[0]?.redirectDelivery).toBe("followed");
  });

  it("reads a URL kept in a name at the assignment that reaches each call", async () => {
    const units = await unitsOf(
      [
        "import httpclient",
        "",
        "def sync():",
        '    url = "/users"',
        "    httpclient.get(url)",
        '    url = "/teams"',
        "    httpclient.get(url)",
      ].join("\n"),
      [declaredPack("httpclient")],
    );

    expect(requestsOf(units)).toEqual([
      "httpclient sync GET /users",
      "httpclient sync GET /teams",
    ]);
  });

  it("gives each pack's units together, in the order the packs run", async () => {
    const units = await unitsOf(
      [
        "import httpclient",
        "",
        "def first():",
        '    return httpclient.get("/a")',
        "",
        "def second():",
        '    return httpclient.get("/b")',
      ].join("\n"),
      [declaredPack("one"), declaredPack("two")],
    );

    expect(requestsOf(units)).toEqual([
      "one first GET /a",
      "one second GET /b",
      "two first GET /a",
      "two second GET /b",
    ]);
  });

  it("makes no unit without the facts a run states", async () => {
    const tree = await parsePython(
      ["import httpclient", "", "def load():", '    httpclient.get("/x")'].join(
        "\n",
      ),
    );
    expect(
      clientCallUnits(tree.rootNode, [declaredPack("httpclient")], {
        filePath: FILE,
      }),
    ).toEqual([]);
  });
});

describe("a URL that says nothing about where the request goes", () => {
  /** The method, host and path of each unit in a file that imports the library. */
  async function requestsIn(lines: string[]): Promise<string[]> {
    const units = await unitsIn(["import httpclient", "", ...lines].join("\n"));
    return units.map((unit) => {
      const semantics = unit.boundaryBinding?.semantics;
      return semantics?.name === "rest"
        ? `${semantics.method} ${semantics.host ?? ""}${semantics.path ?? "(no path)"}`
        : "";
    });
  }

  it("makes a client with no path for a URL the function was handed", async () => {
    expect(
      await requestsIn([
        "def fetch(api_url):",
        "    return httpclient.get(api_url)",
      ]),
    ).toEqual(["GET (no path)"]);
  });

  it("makes a client with no path for a URL made only of holes", async () => {
    expect(
      await requestsIn([
        "def fetch(base_url, path):",
        '    return httpclient.get(f"{base_url}{path}")',
        "",
        "def fetch_under(base_url, path):",
        '    return httpclient.get(f"{base_url}/{path}")',
      ]),
    ).toEqual(["GET (no path)", "GET (no path)"]);
  });

  it("makes a client with no path for a URL a *args fills", async () => {
    expect(
      await requestsIn([
        "def fetch(*args):",
        "    return httpclient.get(*args)",
        "",
        "def remove(*rest):",
        '    return httpclient.send("DELETE", *rest)',
      ]),
    ).toEqual(["GET (no path)", "DELETE (no path)"]);
  });

  it("makes a client with no path for a URL a **kwargs could pass", async () => {
    expect(
      await requestsIn([
        "def fetch(**options):",
        "    return httpclient.get(**options)",
        "",
        "def create(**options):",
        '    return httpclient.send("POST", **options)',
      ]),
    ).toEqual(["GET (no path)", "POST (no path)"]);
  });

  it("counts neither a comment nor a **kwargs as a positional argument", async () => {
    expect(
      await requestsIn([
        "def create(options):",
        "    return httpclient.send(  # the method comes first",
        '        "POST",',
        '        "/orders",',
        "        **options,",
        "    )",
      ]),
    ).toEqual(["POST /orders"]);
  });

  it("keeps a path made only of holes at a host suss read", async () => {
    expect(
      await requestsIn([
        "def public_key(region, kid):",
        '    return httpclient.get(f"https://keys.{region}.example.com/{kid}")',
      ]),
    ).toEqual(["GET keys.{region}.example.com/{kid}"]);
  });
});

describe("a URL an annotated class attribute states", () => {
  const FETCH = [
    "    def fetch(self):",
    '        return httpclient.get(self.base_path + "/orders")',
    "",
  ];
  /** The path when `self.base_path` settles on nothing and stays a parameter. */
  const UNREAD = "{base_path}/orders";

  async function pathIn(lines: string[]): Promise<string | null> {
    const units = await unitsIn(["import httpclient", "", ...lines].join("\n"));
    return boundary(units).path;
  }

  it("is read off the receiver of a plain class, which every instance shares", async () => {
    expect(
      await pathIn([
        "class Client:",
        '    base_path: str = "/api"',
        "",
        ...FETCH,
      ]),
    ).toBe("/api/orders");
  });

  it("is read off the receiver of a subclass of a plain class, its own and its base's", async () => {
    expect(
      await pathIn([
        "class Base:",
        '    base_path: str = "/api"',
        "",
        "class Client(Base):",
        '    resource: str = "/orders"',
        "",
        "    def fetch(self):",
        "        return httpclient.get(self.base_path + self.resource)",
        "",
      ]),
    ).toBe("/api/orders");
  });

  it("is read off a plain class the project constructs with arguments", async () => {
    expect(
      await pathIn([
        "class Client:",
        '    base_path: str = "/api"',
        "",
        "    def __init__(self, token):",
        "        self.token = token",
        "",
        ...FETCH,
        'client = Client("secret")',
      ]),
    ).toBe("/api/orders");
  });

  it("is not read off the receiver of a dataclass, whose constructor may replace it", async () => {
    expect(
      await pathIn([
        "from dataclasses import dataclass",
        "",
        "@dataclass",
        "class Client:",
        '    base_path: str = "/api"',
        "",
        ...FETCH,
      ]),
    ).toBe(UNREAD);
  });

  it("is not read off a dataclass constructed with an argument", async () => {
    expect(
      await pathIn([
        "from dataclasses import dataclass",
        "",
        "@dataclass(frozen=True)",
        "class Client:",
        '    base_path: str = "/api"',
        "",
        ...FETCH,
        'client = Client(base_path="/v2")',
      ]),
    ).toBe(UNREAD);
  });

  it("is not read off the receiver of a pydantic model, whose constructor may replace it", async () => {
    expect(
      await pathIn([
        "from pydantic import BaseModel",
        "",
        "class Client(BaseModel):",
        '    base_path: str = "/api"',
        "",
        ...FETCH,
      ]),
    ).toBe(UNREAD);
  });

  it("is not read off a plain subclass of a pydantic model", async () => {
    expect(
      await pathIn([
        "from pydantic import BaseModel",
        "",
        "class Base(BaseModel):",
        "    pass",
        "",
        "class Client(Base):",
        '    base_path: str = "/api"',
        "",
        ...FETCH,
      ]),
    ).toBe(UNREAD);
  });
});

describe("a request a branch before the call picks", () => {
  /** Each unit's request and the condition texts it is sent under. */
  async function requestsIn(lines: string[]): Promise<string[]> {
    const units = await unitsIn(["import httpclient", "", ...lines].join("\n"));
    return units.map((unit) => {
      const semantics = unit.boundaryBinding?.semantics;
      const request =
        semantics?.name === "rest"
          ? `${semantics.method} ${semantics.path}`
          : "";
      const when = (unit.bindingFrom?.when ?? []).map(
        (one) =>
          `${one.polarity === "negative" ? "not " : ""}${one.sourceText}`,
      );
      return when.length === 0 ? request : `${request} when ${when.join(", ")}`;
    });
  }

  it("makes one client per arm of a record a branch picks", async () => {
    expect(
      await requestsIn([
        "def save(item):",
        "    target = (",
        '        {"method": "PATCH", "url": f"/items/{item}"}',
        "        if item",
        '        else {"method": "POST", "url": "/items"}',
        "    )",
        '    return httpclient.send(target["method"], target["url"])',
      ]),
    ).toEqual(["PATCH /items/{item} when item", "POST /items when not item"]);
  });

  it("makes one client per branch of an elif chain, each under the arms that lead to it", async () => {
    expect(
      await requestsIn([
        "def report(period):",
        '    if period == "day":',
        '        path = "/daily"',
        '    elif period == "week":',
        '        path = "/weekly"',
        "    else:",
        '        path = "/all"',
        "    return httpclient.get(path)",
      ]),
    ).toEqual([
      'GET /daily when period == "day"',
      'GET /weekly when not period == "day", period == "week"',
      'GET /all when not period == "day", not period == "week"',
    ]);
  });

  it("pairs no arms of two forks that call something, as their arms may not match, and keeps the call with its method unread", async () => {
    expect(
      await requestsIn([
        "def load(item, flags):",
        '    method = "PUT" if flags.get("x") else "POST"',
        '    path = "/a" if flags.get("x") else "/b"',
        "    return httpclient.send(method, path)",
      ]),
    ).toEqual(["null (/a|/b)"]);
  });

  it("keeps one client when the branch changes neither the method nor the URL", async () => {
    expect(
      await requestsIn([
        "def ping(loud):",
        '    url = "/ping" if loud else "/ping"',
        "    return httpclient.post(url)",
      ]),
    ).toEqual(["POST /ping"]);
  });
});

describe("a method suss can't read", () => {
  /** Each unit's method and path, with `?` for a method suss couldn't read and `(low)` after a unit at low confidence. */
  async function sentIn(lines: string[]): Promise<string[]> {
    const units = await unitsIn(
      ["import httpclient", "from app.config import load", "", ...lines].join(
        "\n",
      ),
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
        'def defaulted(method="PUT"):',
        '    return httpclient.send(method, "/orders/defaulted")',
      ]),
    ).toEqual(["? /orders/defaulted"]);
  });

  it("is unread, and the call kept, when the method is one of several and no branch in the function picks it", async () => {
    expect(
      await sentIn([
        'PICKED = "PUT" if load() else "POST"',
        "def picked():",
        '    return httpclient.send(PICKED, "/orders/picked")',
      ]),
    ).toEqual(["? /orders/picked"]);
  });

  /** What `send` reads for the method after `call` changes the dict it was written in. */
  async function afterChange(call: string): Promise<string[]> {
    return sentIn([
      "def changed():",
      '    options = {"method": "POST"}',
      `    ${call}`,
      '    return httpclient.send(options["method"], "/orders/changed")',
    ]);
  }

  it.each(["options.update(load())", "options.update(**load())"])(
    "keeps it at low confidence after %s, which may replace any key",
    async (call) => {
      expect(await afterChange(call)).toEqual(["POST /orders/changed (low)"]);
    },
  );

  it.each(["options.popitem()", "options.clear()"])(
    "is unread after %s, which may take any key away",
    async (call) => {
      expect(await afterChange(call)).toEqual(["? /orders/changed"]);
    },
  );

  it.each([
    'options.update({"timeout": 3})',
    "options.update(timeout=3)",
    'options.setdefault("timeout", 3)',
    'options.setdefault("method", "GET")',
    'options.pop("timeout", None)',
  ])("keeps it after %s, which changes only other keys", async (call) => {
    expect(await afterChange(call)).toEqual(["POST /orders/changed"]);
  });

  it.each([
    'options.update({"method": "GET"})',
    'options.update(method="GET")',
    'options.update({"timeout": 3}, method="GET")',
  ])("reads the method %s writes", async (call) => {
    expect(await afterChange(call)).toEqual(["GET /orders/changed"]);
  });

  it("keeps a key written before a ** suss can't read at low confidence, and one after it outright", async () => {
    expect(
      await sentIn([
        "def spread_after():",
        '    options = {"method": "POST", **load()}',
        '    return httpclient.send(options["method"], "/orders/after")',
        "",
        "def spread_before():",
        '    options = {**load(), "method": "POST"}',
        '    return httpclient.send(options["method"], "/orders/before")',
      ]),
    ).toEqual(["POST /orders/after (low)", "POST /orders/before"]);
  });

  it("is unread for a method a ** may pass", async () => {
    expect(
      await sentIn([
        "def splat():",
        '    return httpclient.send(url="/orders/splat", **load())',
      ]),
    ).toEqual(["? /orders/splat"]);
  });

  it("keeps a dict after a method that only reads it", async () => {
    expect(
      await sentIn([
        "def asked():",
        '    options = {"method": "POST"}',
        '    options.get("timeout")',
        '    return httpclient.send(options["method"], "/orders/asked")',
      ]),
    ).toEqual(["POST /orders/asked"]);
  });

  it.each(["len(options)", "bool(options)"])(
    "keeps a dict that %s only looks at",
    async (call) => {
      expect(
        await sentIn([
          "def measured():",
          '    options = {"method": "POST"}',
          `    ${call}`,
          '    return httpclient.send(options["method"], "/orders/measured")',
        ]),
      ).toEqual(["POST /orders/measured"]);
    },
  );

  it("loses it after isinstance, which hands the dict to the class's __instancecheck__", async () => {
    expect(
      await sentIn([
        "def checked():",
        '    options = {"method": "POST"}',
        "    isinstance(options, dict)",
        '    return httpclient.send(options["method"], "/orders/checked")',
      ]),
    ).toEqual(["? /orders/checked"]);
  });

  it("keeps a dict an earlier request was given only when the pack says that request leaves its arguments alone", async () => {
    const source = [
      "import httpclient",
      "",
      "def twice():",
      '    options = {"method": "POST"}',
      '    httpclient.send("GET", "/orders/first", options)',
      '    httpclient.send(options["method"], "/orders/second")',
      '    return httpclient.send(options["method"], "/orders/third")',
      "",
      "def forked(flag):",
      '    options = {"method": "POST"}',
      '    httpclient.send("GET", "/orders/first", options)',
      '    path = "/orders/a" if flag else "/orders/b"',
      '    return httpclient.send(options["method"], path)',
    ].join("\n");
    const chain = (marked: boolean) =>
      httpRequests({
        client: imported({ from: ["httpclient"], named: ["*"] }),
      }).methods({
        send: {
          sends: { from: { at: 0 } },
          url: { at: 1 },
          ...(marked ? { leavesArgumentsAlone: true } : {}),
        },
      });
    const sent = (units: RawCodeStructure[]) =>
      units.map((unit) => {
        const semantics = unit.boundaryBinding?.semantics;
        return semantics?.name === "rest"
          ? `${semantics.method ?? "?"} ${semantics.path}`
          : "";
      });
    expect(sent(await unitsIn(source, chain(true)))).toEqual([
      "GET /orders/first",
      "POST /orders/second",
      "POST /orders/third",
      "GET /orders/first",
      "POST /orders/a",
      "POST /orders/b",
    ]);
    expect(sent(await unitsIn(source, chain(false)))).toEqual([
      "GET /orders/first",
      "? /orders/second",
      "? /orders/third",
      "GET /orders/first",
      "? (/orders/a|/orders/b)",
    ]);
  });

  it("drops reads of response keys the client sets first while keeping earlier reads and augmented writes", async () => {
    const source = [
      "import httpclient",
      "",
      "def writes_then_reads(flag, dyn):",
      '    resp = httpclient.get("/item")',
      "    data = resp.json()",
      "    other = {}",
      '    other["ignored"] = 1',
      '    data["tag"] = 1',
      '    data.setdefault("defaulted", 0)',
      "    data.setdefault(dyn, 0)",
      '    data.update({"updated": 1, dyn: 2}, kw_key=3)',
      "    data.update()",
      '    data["meta"] = {"inner": 1}',
      '    data.setdefault("nested", {})',
      "    if flag:",
      '        data["branch_tag"] = 1',
      "    for i in range(2):",
      "        if i > 0:",
      '            _ = data["loop_tag"]',
      '        data["loop_tag"] = 1',
      '    return (data["title"], data["tag"], data["defaulted"], data["updated"], data["kw_key"], data["meta"]["inner"], data["nested"]["missing_inner"], data["branch_tag"])',
      "",
      "def reads_before_write():",
      '    resp = httpclient.get("/item")',
      "    data = resp.json()",
      '    before = data["read_first"]',
      '    data["read_first"] = 1',
      '    before_loop = data["read_before_loop"]',
      "    for _ in range(2):",
      '        data["read_before_loop"] = 1',
      '    data["self_read"] = data["self_read"] + 1',
      '    data["total"] += 1',
      '    return (before, before_loop, data["title"])',
    ].join("\n");
    const units = await unitsIn(
      source,
      httpclient({ statusCode: ["status_code"], body: ["json"] }),
    );
    expect(units[0]?.branches[0]?.expectedInput).toEqual({
      type: "record",
      properties: {
        json: {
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
    expect(keysNeededIn(units[1], "json").sort()).toEqual([
      ["read_before_loop"],
      ["read_first"],
      ["self_read"],
      ["title"],
      ["total"],
    ]);
  });
});
