import { describe, expect, it } from "vitest";

import {
  bindModule,
  discoverUnits,
  factsForFile,
  parsePython,
} from "@suss/adapter-python";

import { HTTPX, httpxClient } from "./index.js";

import type { Predicate } from "@suss/behavioral-ir";
import type { RawCodeStructure } from "@suss/extractor";

const FILE = "app/orders.py";

async function unitsIn(source: string): Promise<RawCodeStructure[]> {
  const tree = await parsePython(source);
  const root = tree.rootNode;
  const module = bindModule(root);
  const packs = [httpxClient()];
  return discoverUnits(root, module, {
    packs,
    filePath: FILE,
    facts: factsForFile({ file: FILE, root, module, packs }),
  });
}

/** The method and path of the first unit discovered. */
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

describe("what a caller does with the response", () => {
  /** Each path's ending and the tests on it, the ones it failed with a `not`. */
  async function paths(...body: string[]): Promise<unknown[]> {
    const [unit] = await unitsIn(
      [
        "import httpx",
        "",
        "def fetch():",
        '    r = httpx.get("/orders")',
        ...body.map((line) => `    ${line}`),
        "    return r.json()",
      ].join("\n"),
    );
    return (unit?.branches ?? []).map(({ terminal, conditions }) => [
      terminal.exceptionType ?? terminal.kind,
      ...conditions.map(
        ({ structured, polarity }) =>
          `${polarity === "negative" ? "not " : ""}${boundsOf(structured)}`,
      ),
    ]);
  }

  function boundsOf(test: Predicate | null): string {
    if (test?.type === "compound") {
      return test.operands.map(boundsOf).join(" & ");
    }
    return test?.type === "comparison" && test.right.type === "literal"
      ? `${test.op} ${test.right.value}`
      : "unread";
  }

  it.each([
    ["is_error", "gte 400"],
    ["is_client_error", "gte 400 & lte 499"],
    ["is_server_error", "gte 500"],
    ["is_redirect", "gte 300 & lte 399"],
    ["is_informational", "lte 199"],
  ])("reads r.%s as a test of the status", async (member, bounds) => {
    expect(await paths(`if r.${member}:`, "    return None")).toEqual([
      ["return", bounds],
      ["return", `not ${bounds}`],
    ]);
  });

  it.each(["httpx.codes.NOT_FOUND", "httpx.codes.not_found"])(
    "reads %s as 404",
    async (written) => {
      expect(
        await paths(`if r.status_code == ${written}:`, "    return None"),
      ).toEqual([
        ["return", "eq 404"],
        ["return", "not eq 404"],
      ]);
    },
  );

  it("raises at raise_for_status() for anything but a 2xx", async () => {
    expect(await paths("r.raise_for_status()")).toEqual([
      ["HTTPStatusError", "not gte 200 & lte 299"],
      ["return", "gte 200 & lte 299"],
    ]);
  });
});

describe("a function that calls httpx", () => {
  it("is a client of the route the call names", async () => {
    const units = await unitsIn(
      [
        "import httpx",
        "",
        "def fetch_orders():",
        '    return httpx.get("https://api.example.com/orders")',
      ].join("\n"),
    );

    expect(units).toHaveLength(1);
    expect(boundary(units)).toEqual({ method: "GET", path: "/orders" });
  });

  it("reads a call on a client opened as a context manager", async () => {
    const units = await unitsIn(
      [
        "import httpx",
        "",
        "def fetch_order(order_id):",
        "    with httpx.Client() as client:",
        '        return client.get(f"/orders/{order_id}")',
      ].join("\n"),
    );

    expect(boundary(units)).toEqual({
      method: "GET",
      path: "/orders/{order_id}",
    });
  });

  it("reads a call on an async client the same way", async () => {
    const units = await unitsIn(
      [
        "import httpx",
        "",
        "async def create_order(body):",
        "    async with httpx.AsyncClient() as client:",
        '        return await client.post("/orders", json=body)',
      ].join("\n"),
    );

    expect(boundary(units)).toEqual({ method: "POST", path: "/orders" });
    expect(units[0]?.handsResponseToCaller).toBe(true);
  });

  it("says a coroutine that awaits the response into a local and returns it hands it to its caller", async () => {
    const units = await unitsIn(
      [
        "import httpx",
        "",
        "async def fetch_lanterns():",
        '    response = await httpx.AsyncClient().get("https://api.example.com/lanterns")',
        "    return response",
      ].join("\n"),
    );

    expect(units[0]?.handsResponseToCaller).toBe(true);
  });

  it("takes the method a request call states as an argument", async () => {
    const units = await unitsIn(
      [
        "import httpx",
        "",
        "def send(order_id):",
        '    return httpx.request("PATCH", f"/orders/{order_id}")',
      ].join("\n"),
    );

    expect(boundary(units).method).toBe("PATCH");
  });

  it("says the method comes from a keyword-only parameter, with its default", async () => {
    const units = await unitsIn(
      [
        "import httpx",
        "",
        'def send(url, *, method="GET"):',
        "    return httpx.request(method, url)",
      ].join("\n"),
    );

    expect(boundary(units).method).toBeNull();
    expect(units[0]?.bindingFrom?.method).toEqual([
      { type: "input", inputRef: "method", path: [] },
    ]);
    expect(units[0]?.parameters.map((one) => [one.name, one.default])).toEqual([
      ["url", undefined],
      ["method", { type: "literal", value: "GET" }],
    ]);
  });

  it("says nothing about a call on another library", async () => {
    const units = await unitsIn(
      [
        "import requests",
        "",
        "def fetch_orders():",
        '    return requests.get("/orders")',
      ].join("\n"),
    );

    expect(units).toEqual([]);
  });
});

describe("a client built with a base URL", () => {
  async function pathUnder(base: string, path: string): Promise<unknown> {
    const units = await unitsIn(
      [
        "import httpx",
        "",
        "def fetch_orders():",
        `    with httpx.Client(base_url="${base}") as client:`,
        `        return client.get("${path}")`,
      ].join("\n"),
    );
    return boundary(units).path;
  }

  it("puts the call's path after the base's, with or without a leading slash", async () => {
    expect(await pathUnder("https://api.example.com/v1", "/orders")).toBe(
      "/v1/orders",
    );
    expect(await pathUnder("https://api.example.com/v1/", "orders")).toBe(
      "/v1/orders",
    );
  });

  it("puts a relative path under a base with no path after a slash", async () => {
    expect(await pathUnder("https://api.example.com", "orders")).toBe(
      "/orders",
    );
    expect(await pathUnder("https://api.example.com/", "orders")).toBe(
      "/orders",
    );
  });

  it("removes dot segments after joining, as httpx does", async () => {
    expect(await pathUnder("https://api.example.com/v1/", "../orders")).toBe(
      "/orders",
    );
    expect(await pathUnder("https://api.example.com/v1", "/v2/../orders")).toBe(
      "/v1/orders",
    );
  });

  it("sends an empty path to the base, ended with a slash", async () => {
    expect(await pathUnder("https://api.example.com/v1", "")).toBe("/v1/");
    expect(await pathUnder("https://api.example.com", "")).toBe("/");
  });

  it("goes to an absolute URL the call states, and not under the base", async () => {
    expect(
      await pathUnder(
        "https://api.example.com/v1",
        "https://other.example.com/orders",
      ),
    ).toBe("/orders");
  });
});

describe("a client built on a URL the deployment sets", () => {
  // A method called on a module constant counts as a call that may
  // change it, so suss reads the constant where it is used as unknown.
  const SOURCE = [
    "import os",
    "",
    "import httpx",
    "",
    'RELAY_URL = os.environ.get("RELAY_URL", "")',
    'MEMBERS_PATH = os.environ.get("MEMBERS_PATH", "")',
    "",
    "",
    "def enabled():",
    '    return RELAY_URL.startswith("http") and MEMBERS_PATH.startswith("/")',
    "",
    "",
    "class Relay:",
    "    @classmethod",
    "    def subscribe(cls, name):",
    '        return cls.client().post("/api/members")',
    "",
    "    @classmethod",
    "    def client(cls):",
    "        return httpx.Client(base_url=RELAY_URL)",
    "",
    "",
    "class Ledger:",
    "    @staticmethod",
    "    def entries():",
    '        return Ledger.client().get("/api/entries")',
    "",
    "    @staticmethod",
    "    def client():",
    "        return httpx.Client(base_url=RELAY_URL)",
    "",
    "",
    "def members():",
    '    return httpx.Client(base_url="https://relay.example.com/v1/").get(MEMBERS_PATH)',
  ].join("\n");

  it("says part of the base did not read, and reads no path for a path it could not read", async () => {
    const units = await unitsIn(SOURCE);

    expect(
      units.map((unit) => {
        const semantics = unit.boundaryBinding?.semantics;
        return {
          name: unit.identity.name,
          path: semantics?.name === "rest" ? semantics.path : null,
          urlPartUnread: unit.urlPartUnread === true,
        };
      }),
    ).toEqual([
      { name: "subscribe", path: "/api/members", urlPartUnread: true },
      { name: "entries", path: "/api/entries", urlPartUnread: true },
      { name: "members", path: null, urlPartUnread: false },
    ]);
  });
});

describe("a dict an earlier request was given", () => {
  it("loses what it contains, since httpx may write to what a call passes", async () => {
    // The module's own functions keep a cookie jar passed as `cookies=` and
    // add the response's cookies to it. A client's methods share the table
    // with them, so the pack marks no call as leaving its arguments alone.
    const units = await unitsIn(
      [
        "import httpx",
        "",
        "def twice():",
        "    options = {'method': 'POST'}",
        "    httpx.post('https://api.example.com/orders/first', json=options)",
        "    return httpx.request(options['method'], 'https://api.example.com/orders/second')",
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
        "import httpx",
        "",
        "def example():",
        `    return ${HTTPX.declared.example}`,
      ].join("\n"),
    );

    expect(boundary(units)).toEqual({ method: "GET", path: "/orders" });
  });
});
