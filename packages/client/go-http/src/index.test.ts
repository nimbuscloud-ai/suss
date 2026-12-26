import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  bindGoProject,
  discoverGoProject,
  emitGoFacts,
  goClientUnits,
  readGoFiles,
} from "@suss/adapter-go";
import { Database } from "@suss/datalog";

import { declares, GO_HTTP, goHttpClient } from "./index.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** Reads `source` as the one file of a Go project, and gives back its client units. */
async function unitsIn(source: string) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-go-http-")),
  );
  tempDirs.push(root);
  fs.writeFileSync(
    path.join(root, "go.mod"),
    "module example.com/app\n\ngo 1.22\n",
  );
  fs.writeFileSync(path.join(root, "orders.go"), source);

  const project = discoverGoProject(root);
  const read = await readGoFiles(project);
  const db = new Database();
  const facts = emitGoFacts(db, project, read);
  bindGoProject(db, { files: read.files, facts });
  return read.files.flatMap((parsed) =>
    goClientUnits(
      { parsed, displayPath: path.relative(root, parsed.path) },
      [goHttpClient()],
      { db, facts, read },
    ),
  );
}

/** Each request in `source` as `method host/path`, with a question mark for a part the pack left unread. */
async function requestsIn(source: string): Promise<string[]> {
  const units = await unitsIn(source);
  return units.map((unit) => {
    const semantics = unit.boundaryBinding?.semantics;
    if (semantics?.name !== "rest") {
      throw new Error(`expected a REST boundary on ${unit.identity.name}`);
    }
    return `${semantics.method ?? "?"} ${semantics.host ?? ""}${semantics.path ?? "?"}`;
  });
}

/** The same, for statements in the body of one function. */
function requestsOf(...body: string[]): Promise<string[]> {
  return requestsIn(
    [
      "package main",
      "",
      'import "net/http"',
      "",
      "func send(id string, client *http.Client, request *http.Request) {",
      ...body.map((line) => `\t${line}`),
      "}",
    ].join("\n"),
  );
}

describe("a call that sends at once", () => {
  it.each([
    ['http.Get("https://api.example.com/orders")', "GET"],
    ['http.Head("https://api.example.com/orders")', "HEAD"],
    [
      'http.Post("https://api.example.com/orders", "application/json", nil)',
      "POST",
    ],
    ['http.PostForm("https://api.example.com/orders", nil)', "POST"],
  ])("reads %s", async (call, method) => {
    expect(await requestsOf(call)).toEqual([
      `${method} api.example.com/orders`,
    ]);
  });

  it("reads a path with a value joined into it", async () => {
    expect(
      await requestsOf('http.Get("https://api.example.com/orders/" + id)'),
    ).toEqual(["GET api.example.com/orders/{id}"]);
  });
});

describe("a call on a client", () => {
  it.each([
    ["the default client", 'http.DefaultClient.Get("https://a.example/one")'],
    ["a parameter", 'client.Get("https://a.example/one")'],
    [
      "a client built in the function",
      'local := &http.Client{}; local.Get("https://a.example/one")',
    ],
    [
      "a client declared with var",
      'var local http.Client; local.Get("https://a.example/one")',
    ],
  ])("reads %s", async (_, statements) => {
    expect(await requestsOf(...statements.split("; "))).toEqual([
      "GET a.example/one",
    ]);
  });

  it("reads a client kept in a struct field", async () => {
    expect(
      await requestsIn(`package main

import "net/http"

type orders struct {
	client *http.Client
}

func (o *orders) list() {
	o.client.Get("https://a.example/orders")
}
`),
    ).toEqual(["GET a.example/orders"]);
  });

  it("leaves a Get on a header, a query or another type alone", async () => {
    expect(
      await requestsIn(`package main

import "net/http"

type cache struct{}

func (c *cache) Get(key string) string { return key }

func read(r *http.Request, c *cache) {
	r.Header.Get("https://a.example/one")
	r.URL.Query().Get("page")
	c.Get("https://a.example/two")
}
`),
    ).toEqual([]);
  });

  it("leaves the method a struct writes over an embedded client's alone", async () => {
    const requests = await requestsIn(`package main

import "net/http"

type api struct {
	*http.Client
	base string
}

func (a *api) Get(path string) (*http.Response, error) {
	return a.Client.Get(a.base + path)
}

func list(a *api) {
	a.Get("/orders")
}
`);

    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toContain("/orders");
  });
});

describe("a request a client sends with Do", () => {
  it("reads the method and URL the request was built with", async () => {
    expect(
      await requestsOf(
        'req, _ := http.NewRequest("DELETE", "https://a.example/orders/"+id, nil)',
        "client.Do(req)",
      ),
    ).toEqual(["DELETE a.example/orders/{id}"]);
  });

  it("reads one built with a context", async () => {
    expect(
      await requestsOf(
        'req, _ := http.NewRequestWithContext(ctx, "PUT", "https://a.example/orders", nil)',
        "http.DefaultClient.Do(req)",
      ),
    ).toEqual(["PUT a.example/orders"]);
  });

  it("does not report a request nothing sends", async () => {
    expect(
      await requestsOf(
        'req, _ := http.NewRequest("GET", "https://a.example/orders", nil)',
        "_ = req",
      ),
    ).toEqual([]);
  });

  it("leaves a method it cannot settle unread, and never calls it GET", async () => {
    expect(
      await requestsIn(`package main

import "net/http"

func send(method string) {
	req, _ := http.NewRequest(method, "https://a.example/orders", nil)
	http.DefaultClient.Do(req)
}
`),
    ).toEqual(["? a.example/orders"]);
  });

  it("leaves the method and URL of a request built elsewhere unread", async () => {
    expect(await requestsOf("client.Do(request)")).toEqual(["? ?"]);
  });
});

describe("what a caller does with the response", () => {
  it("reads the status it tests and the body fields it decodes", async () => {
    const units = await unitsIn(`package main

import (
	"encoding/json"
	"net/http"
)

type order struct {
	ID string \`json:"id"\`
}

func fetch() (string, bool) {
	resp, err := http.Get("https://a.example/orders/1")
	if err != nil {
		return "", false
	}
	if resp.StatusCode == http.StatusNotFound {
		return "", false
	}
	var found order
	if err := json.NewDecoder(resp.Body).Decode(&found); err != nil {
		return "", false
	}
	return found.ID, true
}
`);

    expect(units).toHaveLength(1);
    const branches = JSON.stringify(units[0]?.branches);
    expect(branches).toContain('"StatusCode"');
    expect(branches).toContain('"id"');
  });

  it("says a refused request comes back as a response", () => {
    const [recognize] = goHttpClient().requestRecognizers ?? [];
    expect(recognize?.response).toMatchObject({
      statusCode: ["StatusCode"],
      body: ["Body"],
      headers: ["Header"],
      failureDelivery: "response",
      redirectDelivery: "followed",
    });
  });
});

describe("the declaration", () => {
  it("runs its own example", async () => {
    expect(await requestsOf(String(GO_HTTP.declared.example))).toEqual([
      "GET api.example.com/orders",
    ]);
  });

  it.each([
    'http.Get("https://a.example")',
    'http.NewRequest("GET", url, nil)',
    "client := &http.Client{Timeout: timeout}",
    "http.DefaultClient.Do(req)",
  ])("looks for %s in a project's source", (line) => {
    expect(declares.sourcePattern?.test(line)).toBe(true);
  });

  it.each([
    'cache.Get("one")',
    'http.HandleFunc("/orders", list)',
    "http.ClientDisconnected",
  ])("does not take %s for a request", (line) => {
    expect(declares.sourcePattern?.test(line)).toBe(false);
  });
});
