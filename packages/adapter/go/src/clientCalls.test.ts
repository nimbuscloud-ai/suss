import { afterAll, describe, expect, it } from "vitest";

import { optionalShape } from "@suss/behavioral-ir";
import {
  anyOf,
  httpRequests,
  imported,
  requestRecognizersOf,
  typed,
} from "@suss/recognize";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { goClientUnits } from "./clientCalls.js";

import type { RawBranch, RawCodeStructure } from "@suss/extractor";
import type { GoPack } from "./pack.js";

afterAll(removePackProjects);

const RELAY = ["example.com/relayhttp"];

const REQUESTS = httpRequests({
  client: imported({ from: RELAY, named: ["*"] }),
})
  .methods({
    Get: { sends: "GET", url: { at: 0 } },
    Post: { sends: "POST", url: { at: 0 } },
    Request: { sends: { from: { at: 0 } }, url: { at: 1 } },
  })
  .response({ statusCode: ["StatusCode"], body: ["Body"] })
  .example('relayhttp.Get("/orders")');

const PACK: GoPack = {
  name: "relay",
  protocol: "http",
  requestRecognizers: requestRecognizersOf([REQUESTS]),
};

const IMPORTS = `import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"

	"example.com/relayhttp"
)

var errMissing = errors.New("missing")

var _, _, _, _, _ = json.Marshal, io.ReadAll, log.Fatal, os.Exit, http.StatusOK
`;

async function unitsOf(
  body: string,
  packs: readonly GoPack[] = [PACK],
): Promise<RawCodeStructure[]> {
  const at = await packProject({
    "store/store.go": `package store\n\n${IMPORTS}\n${body}`,
  });
  const [file] = at
    .files()
    .filter((one) => one.parsed.path === at.path("store/store.go"));
  if (file === undefined) {
    throw new Error("store.go was not read");
  }
  return goClientUnits(file, packs, at);
}

function request(unit: RawCodeStructure): string {
  const semantics = unit.boundaryBinding?.semantics;
  return semantics?.name === "rest"
    ? `${unit.identity.name} ${semantics.method ?? "?"} ${semantics.path ?? "?"}`
    : unit.identity.name;
}

/** Each branch as its terminal and the source of each condition, negated ones marked with `!`. */
function branchesOf(unit: RawCodeStructure | undefined): string[] {
  return (unit?.branches ?? []).map((branch: RawBranch) => {
    const conditions = branch.conditions.map(
      (condition) =>
        `${condition.polarity === "negative" ? "!" : ""}${condition.sourceText}`,
    );
    const code =
      branch.terminal.statusCode?.type === "literal"
        ? ` ${branch.terminal.statusCode.value}`
        : "";
    return `${branch.terminal.kind}${code} [${conditions.join(", ")}]`;
  });
}

describe("Go client units", () => {
  it("reads a path from a field whose type is built in one place, and one request per place when there are several", async () => {
    const units = await unitsOf(`type Users struct{ path string }

func NewUsers(path string) *Users {
	return &Users{path: path}
}

func (u *Users) List() {
	relayhttp.Get(u.path)
}

var users = NewUsers("/users")

type Orders struct{ path string }

func (o *Orders) List() {
	relayhttp.Get(o.path)
}

var orders = &Orders{path: "/orders"}

type Pages struct{ path string }

func (p *Pages) List() {
	relayhttp.Get(p.path)
}

var pages = []*Pages{{path: "/help"}, {path: "/terms"}}
`);

    expect(units.map(request)).toEqual([
      "List GET /users",
      "List GET /orders",
      "List GET /help",
      "List GET /terms",
    ]);
  });

  it("keeps the source's name for a value suss can't read, also when it comes out of a struct literal", async () => {
    const units = await unitsOf(`type Bot struct{ token string }

func NewBot(token string) *Bot {
	return &Bot{token: token}
}

func (b *Bot) Me() {
	relayhttp.Get("/bots/" + b.token + "/me")
}

func Push(token string) {
	NewBot(token).Me()
}
`);

    expect(units.map(request)).toEqual(["Me GET /bots/{token}/me"]);
  });

  it("makes a function a client of each request it sends, with the response members the pack declares", async () => {
    const units = await unitsOf(`func List() error {
	_, err := relayhttp.Get("/orders")
	return err
}

func Twice() {
	relayhttp.Get("/orders")
	relayhttp.Get("/orders")
	relayhttp.Post("/orders")
}

func Unread(method string) {
	relayhttp.Request(method, "/orders")
}
`);

    expect(units.map(request)).toEqual([
      "List GET /orders",
      "Twice GET /orders",
      "Twice POST /orders",
      "Unread ? /orders",
    ]);
    const [list] = units;
    expect(list?.identity).toMatchObject({
      name: "List",
      kind: "client",
      file: "store/store.go",
      range: { start: 18, end: 21 },
    });
    expect(list?.statusAccessors).toEqual(["StatusCode"]);
    expect(list?.bodyAccessors).toEqual(["Body"]);
    expect(list?.boundaryBinding?.recognition).toBe("relay");
  });

  it("makes no unit for a pack that declares no requests", async () => {
    const units = await unitsOf(
      `func List() {
	relayhttp.Get("/orders")
}
`,
      [{ name: "routes", protocol: "http" }],
    );

    expect(units).toEqual([]);
  });

  it("names a function literal the way Go does, after the function it is written in", async () => {
    const units = await unitsOf(`func Sync() {
	go func() {
		relayhttp.Get("/sync")
		defer func() {
			relayhttp.Get("/inner")
		}()
	}()
	func() {
		relayhttp.Get("/second")
	}()
}

var Warm = func() {
	relayhttp.Get("/warm")
}
`);

    expect(units.map(request)).toEqual([
      "Sync.func1 GET /sync",
      "Sync.func1.1 GET /inner",
      "Sync.func2 GET /second",
      "func1 GET /warm",
    ]);
  });

  it("lists a method under its type, and leaves the type out of the name", async () => {
    const units = await unitsOf(`type Cache struct{}

type Store struct{}

func (c *Cache) Load() {
	relayhttp.Get("/cache")
}

func (s Store) Load() {
	relayhttp.Get("/store")
	go func() {
		relayhttp.Get("/later")
	}()
}

func Load() {
	relayhttp.Get("/plain")
}
`);

    expect(units.map(request)).toEqual([
      "Load GET /cache",
      "Load GET /store",
      "Load.func1 GET /later",
      "Load GET /plain",
    ]);
    expect(units.map((unit) => unit.identity.exportPath)).toEqual([
      ["Cache", "Load"],
      ["Store", "Load"],
      ["Store", "Load.func1"],
      ["Load"],
    ]);
  });

  it("gives a branch per path to each place the function ends, with the conditions on the way", async () => {
    const units = await unitsOf(`func Fetch() (int, error) {
	resp, err := relayhttp.Get("/orders/1")
	if err != nil {
		return 0, err
	}
	if resp.StatusCode == http.StatusNotFound {
		return 0, errMissing
	}
	return resp.StatusCode, nil
}

func Exits() {
	resp, err := relayhttp.Get("/exits")
	if err != nil {
		log.Fatal(err)
	}
	if resp.StatusCode >= 500 {
		os.Exit(2)
	}
	if resp.StatusCode == 418 {
		panic("teapot")
	}
}

func Coded(code int) {
	relayhttp.Get("/coded")
	os.Exit(code)
}
`);
    const [fetch, exits, coded] = units;

    expect(branchesOf(fetch)).toEqual([
      "return [err != nil]",
      "return [!err != nil, resp.StatusCode == http.StatusNotFound]",
      "return [!err != nil, !resp.StatusCode == http.StatusNotFound]",
    ]);
    const notFound = fetch?.branches[1]?.conditions[1];
    expect(notFound?.structured).toEqual({
      type: "comparison",
      left: { type: "dependency", name: "resp", accessChain: ["StatusCode"] },
      op: "eq",
      right: { type: "literal", value: 404 },
    });
    expect(branchesOf(exits)).toEqual([
      "exit 1 [err != nil]",
      "exit 2 [!err != nil, resp.StatusCode >= 500]",
      "throw [!err != nil, !resp.StatusCode >= 500, resp.StatusCode == 418]",
      "return [!err != nil, !resp.StatusCode >= 500, !resp.StatusCode == 418]",
    ]);
    expect(coded?.branches.map((branch) => branch.terminal.statusCode)).toEqual(
      [{ type: "dynamic", sourceText: "code" }],
    );
  });

  it("says a function hands its response to its caller when it returns it first", async () => {
    const units = await unitsOf(`func Whole() (any, error) {
	return relayhttp.Get("/whole")
}

func Named() (any, error) {
	resp, err := relayhttp.Get("/named")
	if err != nil {
		return nil, err
	}
	return resp, nil
}

func Kept() (int, error) {
	resp, err := relayhttp.Get("/kept")
	if err != nil {
		return 0, err
	}
	return resp.StatusCode, nil
}

func Second() (error, any) {
	resp, err := relayhttp.Get("/second")
	return err, resp
}
`);

    expect(
      units.map((unit) => [
        unit.identity.name,
        unit.handsResponseToCaller === true,
      ]),
    ).toEqual([
      ["Whole", true],
      ["Named", true],
      ["Kept", false],
      ["Second", false],
    ]);
  });
});

describe("the body fields a Go client unit reads", () => {
  it("puts the fields of a returned value on the branch that returns it, and none on a branch a test turns away", async () => {
    const units = await unitsOf(`type Customer struct {
	Name string \`json:"name"\`
}

type Order struct {
	ID       int       \`json:"id"\`
	Customer Customer  \`json:"customer"\`
	Shipping *Customer \`json:"shipping,omitempty"\`
}

func Fetch() (*Order, error) {
	resp, err := relayhttp.Get("/orders/1")
	if err != nil {
		return nil, err
	}
	if resp.StatusCode == http.StatusNotFound {
		return nil, errMissing
	}
	var order Order
	if json.NewDecoder(resp.Body).Decode(&order) != nil {
		return nil, errMissing
	}
	return &order, nil
}
`);
    const [fetch] = units;
    const mayNeed = optionalShape({ type: "unknown" });
    const customer = optionalShape({
      type: "record",
      properties: { name: mayNeed },
      handedOn: ["name"],
    });
    const read = {
      type: "record",
      properties: {
        Body: {
          type: "record",
          properties: { id: mayNeed, customer, shipping: customer },
          handedOn: ["id", "customer", "shipping"],
        },
      },
    };

    expect(
      fetch?.branches.map((branch) => branch.expectedInput ?? null),
    ).toEqual([null, null, null, read]);
  });
});

const BUILT = httpRequests({
  client: anyOf(
    imported({ from: RELAY, named: ["*"] }),
    typed({ from: RELAY, named: ["Client"] }),
  ),
})
  .methods({
    NewRequest: {
      sends: { from: { at: 0 } },
      url: { at: 1 },
      body: { at: 2 },
      sentBy: { passedTo: "Do", at: 0 },
    },
  })
  .response({ statusCode: ["StatusCode"], body: ["Body"] })
  .example('relayhttp.NewRequest("GET", "/orders", nil)');

const BUILDS: GoPack = {
  name: "relay-built",
  protocol: "http",
  requestRecognizers: requestRecognizersOf([BUILT]),
};

describe("a Go request a later call sends", () => {
  it("makes the function a client where Do sends the request, and none where the request is only built", async () => {
    const units = await unitsOf(
      `type Order struct {
	ID int \`json:"id"\`
}

func Create(client *relayhttp.Client, body io.Reader) (*Order, error) {
	req, err := relayhttp.NewRequest("POST", "/orders", body)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusCreated {
		return nil, errMissing
	}
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	return &order, nil
}

func Forward(client *relayhttp.Client, req *relayhttp.Request) (*relayhttp.Response, error) {
	return client.Do(req)
}

func Build() {
	relayhttp.NewRequest("DELETE", "/orders/1", nil)
}
`,
      [BUILDS],
    );

    expect(units.map(request)).toEqual(["Create POST /orders", "Forward ? ?"]);
    const [create, forward] = units;
    expect(branchesOf(create)).toEqual([
      "return [err != nil]",
      "return [!err != nil, err != nil]",
      "return [!err != nil, !err != nil, resp.StatusCode != http.StatusCreated]",
      "return [!err != nil, !err != nil, !resp.StatusCode != http.StatusCreated]",
    ]);
    expect(create?.branches.at(-1)?.expectedInput).toEqual({
      type: "record",
      properties: {
        Body: {
          type: "record",
          properties: { id: optionalShape({ type: "unknown" }) },
          handedOn: ["id"],
        },
      },
    });
    expect(forward?.handsResponseToCaller).toBe(true);
  });
});
