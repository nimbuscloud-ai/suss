import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  bindModule,
  discoverUnits,
  extractPythonProject,
  factsForFile,
  parsePython,
} from "@suss/adapter-python";
import { evalPredicate } from "@suss/behavioral-ir";

import { REQUESTS, requestsClient } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { RawCodeStructure } from "@suss/extractor";

const FILE = "app/orders.py";

async function unitsIn(source: string): Promise<RawCodeStructure[]> {
  const tree = await parsePython(source);
  const root = tree.rootNode;
  const module = bindModule(root);
  const packs = [requestsClient()];
  return discoverUnits(root, module, {
    packs,
    filePath: FILE,
    facts: factsForFile({ file: FILE, root, module, packs }),
  });
}

/** The REST boundary of the one unit discovered, for the common case. */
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

describe("a function that calls requests", () => {
  it("is a client of the route the call names", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "def fetch_orders():",
        '    return requests.get("https://api.example.com/orders").json()',
      ].join("\n"),
    );

    expect(units).toHaveLength(1);
    expect(units[0]?.identity.kind).toBe("client");
    expect(units[0]?.identity.name).toBe("fetch_orders");
    // The host is not part of what a route declares, so the shared
    // reader keeps the path alone.
    expect(boundary(units)).toEqual({ method: "GET", path: "/orders" });
  });

  it("says a function that returns the response hands it to its caller, and one that reads it does not", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "def ledger_request():",
        '    return requests.get("https://api.example.com/ledger")',
        "",
        "def ledger_kept():",
        '    response = requests.get("https://api.example.com/ledger")',
        "    return response",
        "",
        "def ledger_total():",
        '    return requests.get("https://api.example.com/ledger").json()["total"]',
      ].join("\n"),
    );
    const handsBack = (name: string) =>
      units.find((unit) => unit.identity.name === name)?.handsResponseToCaller;

    expect(handsBack("ledger_request")).toBe(true);
    expect(handsBack("ledger_kept")).toBe(true);
    expect(handsBack("ledger_total")).toBeUndefined();
  });

  it("says a function that returns one request or another by a test hands back each of them", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "def settle_ledger(entry_id, void):",
        '    return requests.delete(f"https://api.example.com/ledger/{entry_id}") if void else requests.post(f"https://api.example.com/ledger/{entry_id}")',
      ].join("\n"),
    );

    expect(units.map((unit) => unit.handsResponseToCaller)).toEqual([
      true,
      true,
    ]);
  });

  it("reads the method off whichever function the call names", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "def create_order(body):",
        '    return requests.post("/orders", json=body)',
      ].join("\n"),
    );

    expect(boundary(units)).toEqual({ method: "POST", path: "/orders" });
  });

  it("reads a function imported from the package by its own name", async () => {
    const units = await unitsIn(
      [
        "from requests import delete",
        "",
        "def drop_order(order_id):",
        '    return delete("/orders/" + order_id)',
      ].join("\n"),
    );

    expect(boundary(units).method).toBe("DELETE");
  });

  it("takes the method a request call states as an argument", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "def send(order_id):",
        '    return requests.request("PATCH", f"/orders/{order_id}")',
      ].join("\n"),
    );

    expect(boundary(units).method).toBe("PATCH");
  });

  it("says the method and the host come from the helper's parameters, and lists them with their defaults", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        'def send(url, method="GET"):',
        "    return requests.request(method, url)",
      ].join("\n"),
    );

    expect(boundary(units)).toEqual({ method: null, path: null });
    expect(units[0]?.bindingFrom).toEqual({
      method: [{ type: "input", inputRef: "method", path: [] }],
      host: [
        {
          type: "derived",
          from: { type: "input", inputRef: "url", path: [] },
          derivation: { type: "propertyAccess", property: "host" },
        },
      ],
    });
    expect(units[0]?.parameters).toEqual([
      { name: "url", position: 0, role: "url", typeText: null },
      {
        name: "method",
        position: 1,
        role: "method",
        typeText: null,
        default: { type: "literal", value: "GET" },
      },
    ]);
  });

  it("says which value of the parameter picks each request a helper sends", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        'def fetch(url, method="get"):',
        '    if method == "delete":',
        "        return requests.delete(url)",
        "    return requests.get(url)",
      ].join("\n"),
    );
    const methodIs = {
      type: "comparison",
      left: { type: "input", inputRef: "method", path: [] },
      op: "eq",
      right: { type: "literal", value: "delete" },
    };

    expect(units.map((unit) => unit.bindingFrom?.when)).toEqual([
      [expect.objectContaining({ structured: methodIs, polarity: "positive" })],
      [expect.objectContaining({ structured: methodIs, polarity: "negative" })],
    ]);
  });

  it("records nothing about where a request came from when the call writes it out", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "def fetch_orders():",
        '    return requests.get("https://api.example.com/orders")',
      ].join("\n"),
    );

    expect(units[0]?.bindingFrom).toBeUndefined();
    expect(units[0]?.parameters).toEqual([]);
  });

  it("reads a call on a session the package built", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "session = requests.Session()",
        "",
        "def fetch_order(order_id):",
        '    return session.get(f"/orders/{order_id}")',
      ].join("\n"),
    );

    expect(boundary(units).method).toBe("GET");
  });

  it("reads a request built first where a session's send sends it", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "session = requests.Session()",
        "",
        "def cancel_order(order_id):",
        '    req = requests.Request("POST", f"/orders/{order_id}/cancel")',
        "    response = session.send(req.prepare())",
        "    if response.status_code == 409:",
        "        return None",
        "    return response.json()",
      ].join("\n"),
    );

    expect(units).toHaveLength(1);
    expect(boundary(units)).toEqual({
      method: "POST",
      path: "/orders/{order_id}/cancel",
    });
    expect(units[0]?.branches[0]?.conditions[0]?.structured).toMatchObject({
      type: "comparison",
      left: { accessChain: ["status_code"] },
      right: { value: 409 },
    });
  });

  it("reads a request built and sent in one expression, imported by its own name", async () => {
    const units = await unitsIn(
      [
        "from requests import Request, Session",
        "",
        "def remove_order(order_id):",
        "    with Session() as session:",
        '        return session.send(Request("DELETE", url=f"/orders/{order_id}").prepare())',
      ].join("\n"),
    );

    expect(boundary(units)).toEqual({
      method: "DELETE",
      path: "/orders/{order_id}",
    });
  });

  it("is a client with no method or path for a request a session sends that was built elsewhere", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "session = requests.Session()",
        "",
        "def resend(prepared):",
        "    return session.send(prepared)",
      ].join("\n"),
    );

    expect(units).toHaveLength(1);
    expect(boundary(units)).toEqual({ method: null, path: null });
  });

  it("is no client for a request it builds and never sends", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "def draft_order():",
        '    return requests.Request("POST", "/orders").prepare()',
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("says nothing about a call on something else entirely", async () => {
    const units = await unitsIn(
      [
        "import httpx",
        "",
        "def fetch_orders():",
        '    return httpx.get("/orders")',
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("leaves a call written at module level alone", async () => {
    const units = await unitsIn(
      ["import requests", "", 'health = requests.get("/health")'].join("\n"),
    );

    expect(units).toEqual([]);
  });

  it("is a client with no path for a URL that does not settle on a string", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "def fetch(target):",
        "    return requests.get(target)",
      ].join("\n"),
    );

    expect(units).toHaveLength(1);
    expect(boundary(units)).toEqual({ method: "GET", path: null });
  });
});

describe("what a caller does with the response", () => {
  it("says which statuses it handles, so a check can compare them", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "def fetch_order(order_id):",
        '    response = requests.get(f"/orders/{order_id}")',
        "    if response.status_code == 404:",
        "        return None",
        "    return response.json()",
      ].join("\n"),
    );

    expect(units[0]?.statusAccessors).toEqual(["status_code"]);
    expect(units[0]?.branches[0]?.conditions[0]?.structured).toMatchObject({
      type: "comparison",
      left: { accessChain: ["status_code"] },
      right: { value: 404 },
    });
  });
});

describe("what requests says about a status", () => {
  /** The number `test` compares the status with. */
  async function comparedWith(test: string): Promise<unknown> {
    const [unit] = await unitsIn(
      [
        "import requests",
        "from requests import codes",
        "",
        "def fetch():",
        '    r = requests.get("/orders")',
        `    if r.status_code == ${test}:`,
        "        return None",
        "    return r.json()",
      ].join("\n"),
    );
    const condition = unit?.branches[0]?.conditions[0]?.structured;
    return condition?.type === "comparison" &&
      condition.right.type === "literal"
      ? condition.right.value
      : null;
  }

  it.each([
    ["requests.codes.not_found", 404],
    ["requests.codes.NOT_FOUND", 404],
    ["codes.teapot", 418],
    ["requests.status_codes.codes.ok", 200],
    // Listed for 122 as well, and requests sets the later one.
    ["codes.uri_too_long", 414],
    ["codes.no_such_name", null],
  ])("reads %s as %s", async (written, status) => {
    expect(await comparedWith(written)).toBe(status);
  });

  it("raises HTTPError from 400 up, which RequestException and OSError catch", async () => {
    const [unit] = await unitsIn(
      [
        "import requests",
        "",
        "def fetch():",
        '    r = requests.get("/orders")',
        "    r.raise_for_status()",
        "    return r.json()",
      ].join("\n"),
    );
    const thrown = unit?.branches.find(({ terminal }) => {
      return terminal.kind === "throw";
    });

    expect(thrown?.terminal.exceptionType).toBe("HTTPError");
    expect(thrown?.conditions).toMatchObject([
      {
        polarity: "negative",
        structured: { op: "lte", right: { value: 399 } },
      },
    ]);
    expect(JSON.stringify(thrown?.raised)).toMatch(/RequestException.*OSError/);
  });
});

describe("a class given its path prefix when it was made", () => {
  it("is a client of one route per construction", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "class Resource:",
        "    def __init__(self, base):",
        "        self.base = base",
        "",
        "    def list(self):",
        "        return requests.get(self.base)",
        "",
        'users = Resource("/users")',
        'orders = Resource("/orders")',
      ].join("\n"),
    );

    expect(units.map((unit) => unit.identity.name)).toEqual(["list", "list"]);
    expect(
      units
        .map((unit) => {
          const semantics = unit.boundaryBinding?.semantics;
          return semantics?.name === "rest" ? semantics.path : null;
        })
        .sort(),
    ).toEqual(["/orders", "/users"]);
  });
});

describe("what a call does with a redirect", () => {
  async function deliveryOf(call: string): Promise<unknown> {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "def probe():",
        "    session = requests.Session()",
        `    return ${call}`,
      ].join("\n"),
    );
    expect(units).toHaveLength(1);
    return units[0]?.redirectDelivery;
  }

  it("hands a redirect back from head, whose allow_redirects defaults to False", async () => {
    expect(await deliveryOf('requests.head("/orders")')).toBe("response");
    expect(await deliveryOf('session.head("/orders")')).toBe("response");
  });

  it("follows a redirect from head when the call allows it", async () => {
    expect(
      await deliveryOf('requests.head("/orders", allow_redirects=True)'),
    ).toBe("followed");
  });

  it("follows a redirect from every other call, request with HEAD included", async () => {
    expect(await deliveryOf('requests.get("/orders")')).toBe("followed");
    expect(await deliveryOf('requests.request("HEAD", "/orders")')).toBe(
      "followed",
    );
  });
});

describe("a URL a splat fills", () => {
  it("makes a client with no path, for *args and for **kwargs", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "def fetch(*args):",
        "    return requests.get(*args)",
        "",
        "def create(**kwargs):",
        "    return requests.post(**kwargs)",
      ].join("\n"),
    );

    expect(
      units.map((unit) => {
        const semantics = unit.boundaryBinding?.semantics;
        return semantics?.name === "rest"
          ? [semantics.method, semantics.path]
          : null;
      }),
    ).toEqual([
      ["GET", null],
      ["POST", null],
    ]);
  });
});

describe("a request a branch before the call picks", () => {
  const root = path.resolve(
    __dirname,
    "../../../../fixtures/branch-picked-request-python",
  );

  async function clientsOf(name: string): Promise<BehavioralSummary[]> {
    const { summaries } = await extractPythonProject({
      files: [path.join(root, "app/client.py")],
      packs: [requestsClient()],
      roots: [root],
      workspaceRoot: root,
      cacheDir: null,
    });
    return summaries.filter(
      (summary) => summary.kind === "client" && summary.identity.name === name,
    );
  }

  function requestOf(client: BehavioralSummary): string {
    const semantics = client.identity.boundaryBinding?.semantics;
    return semantics?.name === "rest"
      ? `${semantics.method} ${semantics.path}`
      : "";
  }

  /** The requests whose condition holds when the caller passes these arguments. */
  function sentWith(
    clients: readonly BehavioralSummary[],
    env: Record<string, unknown>,
  ): string[] {
    return clients
      .filter((client) =>
        (client.bindingFrom?.when ?? []).every(
          (one) => evalPredicate(one, env) === "true",
        ),
      )
      .map(requestOf);
  }

  it("makes one client per arm of a record a branch picks", async () => {
    const clients = await clientsOf("save_sprocket");
    expect(clients.map(requestOf).sort()).toEqual([
      "PATCH /sprockets/{param}",
      "POST /sprockets",
    ]);
  });

  it("makes one client per URL a branch picks, each under its arm's condition", async () => {
    const clients = await clientsOf("load_gizmo");
    expect(clients.map(requestOf).sort()).toEqual([
      "GET /gizmos",
      "GET /gizmos/{gizmo_id}",
    ]);
    expect(sentWith(clients, { gizmo_id: "g1" })).toEqual([
      "GET /gizmos/{gizmo_id}",
    ]);
    expect(sentWith(clients, { gizmo_id: "" })).toEqual(["GET /gizmos"]);
  });

  it("makes one client per method a branch picks for a fixed URL", async () => {
    const clients = await clientsOf("toggle_widget");
    expect(sentWith(clients, { on: true })).toEqual(["PUT /widgets/current"]);
    expect(sentWith(clients, { on: false })).toEqual([
      "DELETE /widgets/current",
    ]);
  });

  it("splits an elif chain one arm at a time", async () => {
    const clients = await clientsOf("fetch_report");
    expect(clients).toHaveLength(3);
    expect(sentWith(clients, { period: "day" })).toEqual([
      "GET /reports/daily",
    ]);
    expect(sentWith(clients, { period: "week" })).toEqual([
      "GET /reports/weekly",
    ]);
    expect(sentWith(clients, { period: "year" })).toEqual(["GET /reports/all"]);
  });

  it("keeps one client when the branch changes neither the method nor the URL", async () => {
    const clients = await clientsOf("ping_doohickey");
    expect(clients.map(requestOf)).toEqual(["POST /doohickeys/ping"]);
    expect(clients[0]?.bindingFrom).toBeUndefined();
  });
});

describe("a function that makes more than one request", () => {
  const root = path.resolve(
    __dirname,
    "../../../../fixtures/two-requests-python",
  );

  async function clientsOf(name: string): Promise<BehavioralSummary[]> {
    const { summaries } = await extractPythonProject({
      files: [path.join(root, "app/client.py")],
      packs: [requestsClient()],
      roots: [root],
      workspaceRoot: root,
      cacheDir: null,
    });
    return summaries.filter(
      (summary) => summary.kind === "client" && summary.identity.name === name,
    );
  }

  function requestOf(client: BehavioralSummary): string {
    const semantics = client.identity.boundaryBinding?.semantics;
    return semantics?.name === "rest"
      ? `${semantics.method} ${semantics.path}`
      : "";
  }

  it("is a client of each request, in the order the function makes them", async () => {
    const clients = await clientsOf("save_sprocket");
    expect(clients.map(requestOf)).toEqual([
      "POST /sprockets",
      "POST /sprockets/{param}/notify",
    ]);
  });

  it("is a client of two methods on one path", async () => {
    const clients = await clientsOf("swap_gizmo");
    expect(clients.map(requestOf)).toEqual([
      "GET /gizmos/{gizmo_id}",
      "PUT /gizmos/{gizmo_id}",
    ]);
  });

  it("is one client of a request it sends twice", async () => {
    const clients = await clientsOf("ping_doohickey");
    expect(clients.map(requestOf)).toEqual(["POST /doohickeys/ping"]);
    expect(clients[0]?.identity.id).toBe("app/client.py::ping_doohickey");
  });
});

describe("a dict an earlier request was given", () => {
  it("loses what it contains, since requests may write to what a call passes", async () => {
    // requests adds the environment's proxies to the `proxies` dict a call
    // passes, so the pack marks no call as leaving its arguments alone.
    const units = await unitsIn(
      [
        "import requests",
        "",
        "def twice():",
        "    options = {'method': 'POST'}",
        "    requests.post('https://api.example.com/orders/first', json=options)",
        "    return requests.request(options['method'], 'https://api.example.com/orders/second')",
      ].join("\n"),
    );

    expect(
      units.map((unit) => {
        const semantics = unit.boundaryBinding?.semantics;
        return semantics?.name === "rest"
          ? `${semantics.method ?? "?"} ${semantics.path}`
          : "";
      }),
    ).toEqual(["POST /orders/first", "? /orders/second"]);
  });
});

describe("the declaration's example", () => {
  it("makes the function it is written in a client", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "def example():",
        `    return ${REQUESTS.declared.example}`,
      ].join("\n"),
    );

    expect(boundary(units)).toEqual({ method: "GET", path: "/orders" });
  });
});
