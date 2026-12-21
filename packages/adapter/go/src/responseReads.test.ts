import { afterAll, describe, expect, it } from "vitest";

import { statusMembersOf } from "@suss/behavioral-ir";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { readAt, responsePlaces, withResponseReads } from "./responseReads.js";

import type { RawBranch } from "@suss/extractor";
import type { PackProject } from "./__fixtures__/packProject.js";
import type { GoNode } from "./parser.js";
import type { ResponseReads } from "./responseReads.js";

afterAll(removePackProjects);

const SHAPES = `type Customer struct {
	Name string \`json:"name"\`
}

type Order struct {
	ID       int       \`json:"id"\`
	Customer Customer  \`json:"customer"\`
	Shipping *Customer \`json:"shipping,omitempty"\`
	Note     string
	Secret   string \`json:"-"\`
}
`;

/** A branch with no conditions that ends after every line of the file. */
const WHOLE: RawBranch = {
  conditions: [],
  terminal: {
    kind: "return",
    statusCode: null,
    body: null,
    exceptionType: null,
    message: null,
    component: null,
    renderTree: null,
    delegateTarget: null,
    emitEvent: null,
    location: { start: 1, end: 10_000 },
  },
  effects: [],
  location: { start: 1, end: 10_000 },
  isDefault: true,
};

interface Caller {
  readonly at: PackProject;
  readonly fn: GoNode;
  readonly reads: ResponseReads;
}

function callsIn(node: GoNode): GoNode[] {
  const own = node.type === "call_expression" ? [node] : [];
  return [...own, ...node.namedChildren.flatMap(callsIn)];
}

/** Each function of the file, with the first `relayhttp.Get` call in it as the request. */
async function callersOf(body: string): Promise<Map<string, Caller>> {
  const at = await packProject({
    "store/store.go": `package store

import (
	"encoding/json"
	"io"

	"example.com/relayhttp"
)

var _, _ = json.Marshal, io.ReadAll

${SHAPES}
${body}`,
  });
  const file = at.path("store/store.go");
  const root = at.read.files.find((one) => one.path === file)?.root;
  const callers = new Map<string, Caller>();
  for (const fn of root?.namedChildren ?? []) {
    const request = callsIn(fn).find((call) =>
      call.text.startsWith("relayhttp.Get("),
    );
    const name = fn.childForFieldName("name")?.text;
    if (fn.type !== "function_declaration" || !request || !name) {
      continue;
    }

    callers.set(name, {
      at,
      fn,
      reads: {
        request,
        file,
        bodyMembers: ["Body"],
        statusMembers: statusMembersOf({
          statusAccessors: ["StatusCode"],
          bodyAccessors: ["Body"],
        }),
        run: at,
      },
    });
  }
  return callers;
}

/** The body fields read on a branch that runs the whole function, or null when it reads none. */
function bodyFields(caller: Caller | undefined): string[] | null {
  if (caller === undefined) {
    return null;
  }
  const [branch] = withResponseReads([WHOLE], caller.fn, caller.reads);
  const read = branch?.expectedInput;
  const body = read?.type === "record" ? read.properties.Body : undefined;
  return body?.type === "record" ? Object.keys(body.properties) : null;
}

describe("Go response reads", () => {
  it("places a value in the response: the call's first result is the response, and its second is not", async () => {
    const callers = await callersOf(`func Places(other io.Reader) {
	resp, err := relayhttp.Get("/orders")
	body, _ := io.ReadAll(resp.Body)
	stream := resp.Body
	use(resp, err, body, stream, other, (resp.Body))
}

func use(values ...any) {}
`);
    const caller = callers.get("Places");
    if (caller === undefined) {
      throw new Error("Places was not read");
    }
    const use = callsIn(caller.fn).find((call) => call.text.startsWith("use("));
    const values = (use?.childForFieldName("arguments")?.namedChildren ?? [])
      .map((node) => readAt(caller.reads, node))
      .filter((read) => read !== null);
    const placeOf = responsePlaces(values, caller.reads);

    expect(values.map((value) => [value.at?.text, placeOf(value)])).toEqual([
      ["resp", []],
      ["err", ["1"]],
      ["body", ["Body"]],
      ["stream", ["Body"]],
      ["other", null],
      ["(resp.Body)", ["Body"]],
    ]);
  });

  it("reads the tagged fields of what the body is decoded into, through io.ReadAll and a decoder kept in a name", async () => {
    const callers = await callersOf(`func Streamed() Order {
	resp, _ := relayhttp.Get("/streamed")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	return order
}

func Raw() Order {
	resp, _ := relayhttp.Get("/raw")
	body, _ := io.ReadAll(resp.Body)
	var order Order
	json.Unmarshal(body, &order)
	return order
}

func Kept() *Order {
	resp, _ := relayhttp.Get("/kept")
	stream := resp.Body
	decoder := json.NewDecoder(stream)
	into := &Order{}
	decoder.Decode(into)
	return into
}
`);
    const streamed = callers.get("Streamed");
    const [branch] = streamed
      ? withResponseReads([WHOLE], streamed.fn, streamed.reads)
      : [];

    expect(branch?.expectedInput).toEqual({
      type: "record",
      properties: {
        Body: {
          type: "record",
          properties: {
            id: { type: "unknown" },
            customer: {
              type: "record",
              properties: { name: { type: "unknown" } },
            },
            shipping: {
              type: "record",
              properties: { name: { type: "unknown" } },
            },
          },
        },
      },
    });
    expect(bodyFields(callers.get("Raw"))).toEqual([
      "id",
      "customer",
      "shipping",
    ]);
    expect(bodyFields(callers.get("Kept"))).toEqual([
      "id",
      "customer",
      "shipping",
    ]);
  });

  it("reads nothing from a decode of another stream, a struct with no tags, or a body read after the decode", async () => {
    const callers = await callersOf(`func Elsewhere(other io.Reader) Order {
	relayhttp.Get("/elsewhere")
	var order Order
	json.NewDecoder(other).Decode(&order)
	return order
}

type Plain struct {
	Name string
}

func Untagged() any {
	resp, _ := relayhttp.Get("/untagged")
	var out Plain
	json.NewDecoder(resp.Body).Decode(&out)
	return out
}

func Later(other io.Reader) Order {
	resp, _ := relayhttp.Get("/later")
	stream := other
	var order Order
	json.NewDecoder(stream).Decode(&order)
	stream = resp.Body
	return order
}

func Unknown() any {
	resp, _ := relayhttp.Get("/unknown")
	var out relayhttp.Payload
	json.NewDecoder(resp.Body).Decode(&out)
	return out
}
`);

    expect(
      ["Elsewhere", "Untagged", "Later", "Unknown"].map((name) =>
        bodyFields(callers.get(name)),
      ),
    ).toEqual([null, null, null, null]);
  });

  it("reads the fields of a struct written out where the target is declared", async () => {
    const callers = await callersOf(`func Anonymous() int {
	resp, _ := relayhttp.Get("/count")
	var out struct {
		Total int \`json:"total"\`
		Note  string
	}
	json.NewDecoder(resp.Body).Decode(&out)
	return out.Total
}
`);

    expect(bodyFields(callers.get("Anonymous"))).toEqual(["total"]);
  });

  it("reads a list, a map, and a struct with no tags as one field each, and stops four fields deep", async () => {
    const callers = await callersOf(`type Plain struct {
	Name string
}

type Fourth struct {
	Fifth Customer \`json:"fifth"\`
}

type Third struct {
	Fourth Fourth \`json:"fourth"\`
}

type Second struct {
	Third Third \`json:"third"\`
}

type Page struct {
	Orders []Order          \`json:"orders"\`
	Counts map[string]Order \`json:"counts"\`
	Plain  Plain            \`json:"plain"\`
	Second Second           \`json:"second"\`
}

func Paged() Page {
	resp, _ := relayhttp.Get("/orders")
	var page Page
	json.NewDecoder(resp.Body).Decode(&page)
	return page
}

func Listed() []Order {
	resp, _ := relayhttp.Get("/orders")
	var orders []Order
	json.NewDecoder(resp.Body).Decode(&orders)
	return orders
}
`);
    const paged = callers.get("Paged");
    const [branch] = paged
      ? withResponseReads([WHOLE], paged.fn, paged.reads)
      : [];
    const unknown = { type: "unknown" };
    const nest = (key: string, inner: object) => ({
      type: "record",
      properties: { [key]: inner },
    });

    expect(branch?.expectedInput).toEqual(
      nest("Body", {
        type: "record",
        properties: {
          orders: unknown,
          counts: unknown,
          plain: unknown,
          second: nest("third", nest("fourth", nest("fifth", unknown))),
        },
      }),
    );
    expect(bodyFields(callers.get("Listed"))).toBeNull();
  });

  it("reads nothing when the pack declares no body member", async () => {
    const callers = await callersOf(`func Streamed() Order {
	resp, _ := relayhttp.Get("/streamed")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	return order
}
`);
    const caller = callers.get("Streamed");

    expect(
      caller === undefined
        ? null
        : withResponseReads([WHOLE], caller.fn, {
            ...caller.reads,
            bodyMembers: [],
          }),
    ).toEqual([WHOLE]);
  });
});
