import { afterAll, describe, expect, it } from "vitest";

import { optionalShape, statusMembersOf } from "@suss/behavioral-ir";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { bodyReadingIn, goBodyPaths } from "./paths/bodyPaths.js";
import { functionBranches } from "./paths/unitBranches.js";
import { readAt, responsePlaces, withResponseReads } from "./responseReads.js";

import type { TypeShape } from "@suss/behavioral-ir";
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
	"cmp"
	"encoding/json"
	"errors"
	"io"

	"example.com/relayhttp"
)

var _, _, _, _ = json.Marshal, io.ReadAll, errors.New, cmp.Or[string]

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

const NEEDED: TypeShape = { type: "unknown" };

/** A field the code can do without, or may never read. */
const MAY_NEED = optionalShape(NEEDED);

type ReadRecord = Extract<TypeShape, { type: "record" }>;

/** An object whose fields the code only hands on. */
const handedOn = (properties: Record<string, TypeShape>): ReadRecord => ({
  type: "record",
  properties,
  handedOn: Object.keys(properties),
});

const CUSTOMER_HANDED_ON = handedOn({ name: MAY_NEED });

const ORDER_HANDED_ON = handedOn({
  id: MAY_NEED,
  customer: optionalShape(CUSTOMER_HANDED_ON),
  shipping: optionalShape(CUSTOMER_HANDED_ON),
});

function bodyShapeOn(branch: RawBranch | undefined): ReadRecord | null {
  const read = branch?.expectedInput;
  const body = read?.type === "record" ? read.properties.Body : undefined;
  return body?.type === "record" ? body : null;
}

function bodyOn(
  branch: RawBranch | undefined,
): Record<string, TypeShape> | null {
  return bodyShapeOn(branch)?.properties ?? null;
}

/** What is read of the body on a branch that runs the whole function, or null when that's nothing. */
function bodyShape(caller: Caller | undefined): ReadRecord | null {
  if (caller === undefined) {
    throw new Error("the function was not read");
  }
  return bodyShapeOn(withResponseReads([WHOLE], caller.fn, caller.reads)[0]);
}

function bodyRead(
  caller: Caller | undefined,
): Record<string, TypeShape> | null {
  return bodyShape(caller)?.properties ?? null;
}

/** The body fields read on a branch that runs the whole function, or null when it reads none. */
function bodyFields(caller: Caller | undefined): string[] | null {
  const body = bodyRead(caller);
  return body === null ? null : Object.keys(body);
}

/** Each of the function's own branches, with the body fields read on it. */
function ownBranches(caller: Caller | undefined): RawBranch[] {
  const reading =
    caller === undefined
      ? null
      : bodyReadingIn(caller.reads.run, caller.reads.file);
  if (caller === undefined || reading === null) {
    throw new Error("the function was not read");
  }
  const branches = functionBranches(
    caller.fn,
    goBodyPaths(caller.fn, reading),
    caller.reads.run.db,
  );
  return withResponseReads(branches, caller.fn, caller.reads);
}

/** The body fields that some branch of the function can't do without. */
function neededFields(caller: Caller | undefined): string[] {
  const needed = ownBranches(caller).flatMap((branch) =>
    Object.entries(bodyOn(branch) ?? {})
      .filter(([, shape]) => shape.type !== "union")
      .map(([field]) => field),
  );
  return [...new Set(needed)].sort();
}

/** Each of the function's own branches, as its tests and the body fields read on it. */
function readsPerBranch(
  caller: Caller | undefined,
): [string, string[] | null][] {
  return ownBranches(caller).map((branch) => {
    const body = bodyOn(branch);
    const tests = branch.conditions.map(
      ({ polarity, sourceText }) =>
        `${polarity === "negative" ? "!" : ""}${sourceText}`,
    );
    return [tests.join(", "), body === null ? null : Object.keys(body)];
  });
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

  it("hands on the tagged fields of a value it returns, through io.ReadAll and a decoder kept in a name", async () => {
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

    expect(bodyShape(callers.get("Streamed"))).toEqual(ORDER_HANDED_ON);
    expect(bodyShape(callers.get("Raw"))).toEqual(ORDER_HANDED_ON);
    expect(bodyShape(callers.get("Kept"))).toEqual(ORDER_HANDED_ON);
  });

  it("needs the fields it reads, through a pointer, another name, a nested struct, a list and an embedded struct", async () => {
    const callers = await callersOf(`type Base struct {
	Tag string \`json:"tag"\`
}

type Full struct {
	Base
	Order Order   \`json:"order"\`
	Lines []Order \`json:"lines"\`
	Total int     \`json:"total"\`
}

func Reads() {
	resp, _ := relayhttp.Get("/orders")
	var full Full
	json.NewDecoder(resp.Body).Decode(&full)
	again := &full
	order := (*again).Order
	use(full.Tag, order.Customer.Name, full.Lines[0].ID, full.Total.String())
}

func Untagged() {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	use(order.Note, order.Secret)
}

func Ignored() error {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	return json.NewDecoder(resp.Body).Decode(&order)
}

func Before() {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	use(order.ID)
	json.NewDecoder(resp.Body).Decode(&order)
}

func Either(other Order) {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	one := &other
	if order.ID == 1 {
		one = &order
	}
	use(one.Customer)
}

func use(values ...any) {}
`);

    expect(bodyRead(callers.get("Reads"))).toEqual({
      tag: NEEDED,
      order: {
        type: "record",
        properties: {
          customer: { type: "record", properties: { name: NEEDED } },
        },
      },
      lines: NEEDED,
      total: NEEDED,
    });
    expect(bodyRead(callers.get("Untagged"))).toBeNull();
    expect(bodyRead(callers.get("Ignored"))).toBeNull();
    expect(bodyRead(callers.get("Before"))).toBeNull();
    expect(bodyRead(callers.get("Either"))).toEqual({ id: NEEDED });
  });

  it("puts each read on the branch that makes it, wherever the decode is", async () => {
    const callers = await callersOf(`type Reply struct {
	Title string \`json:"title"\`
	Error string \`json:"error"\`
}

func DecodeThenTest() string {
	resp, _ := relayhttp.Get("/orders")
	var reply Reply
	json.NewDecoder(resp.Body).Decode(&reply)
	if resp.StatusCode != 200 {
		return reply.Error
	}
	return reply.Title
}

func TestThenDecode() string {
	resp, _ := relayhttp.Get("/orders")
	if resp.StatusCode != 200 {
		var reply Reply
		json.NewDecoder(resp.Body).Decode(&reply)
		return reply.Error
	}
	var reply Reply
	json.NewDecoder(resp.Body).Decode(&reply)
	return reply.Title
}

func TestInExpression() string {
	resp, _ := relayhttp.Get("/orders")
	var reply Reply
	json.NewDecoder(resp.Body).Decode(&reply)
	if resp.StatusCode != 200 {
		use(resp.StatusCode == 200 && reply.Title == "a")
		return reply.Error
	}
	return reply.Title
}

func DecodeInOneArm() string {
	resp, _ := relayhttp.Get("/orders")
	var reply Reply
	if resp.StatusCode != 200 {
		json.NewDecoder(resp.Body).Decode(&reply)
	}
	return reply.Error
}

func use(values ...any) {}
`);
    const perBranch = (name: string) => readsPerBranch(callers.get(name));
    const both = [
      ["resp.StatusCode != 200", ["error"]],
      ["!resp.StatusCode != 200", ["title"]],
    ];

    expect(perBranch("DecodeThenTest")).toEqual(both);
    expect(perBranch("TestThenDecode")).toEqual(both);
    expect(perBranch("TestInExpression")).toEqual(both);
    // Its one branch also covers the 200, which it never decodes.
    expect(perBranch("DecodeInOneArm")).toEqual([["", null]]);
  });

  it("hands on the fields of a value it stores, captures, prints, calls a method of or gives back from a bare return", async () => {
    const callers = await callersOf(`type Failure struct {
	Status int
	Body   Order
}

type Keeper struct {
	last *Order
}

func (o *Order) Valid() bool { return o.ID > 0 }

func Stored(keeper *Keeper) {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	keeper.last = &order
}

func Captured() {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	defer func() { use(order) }()
}

func CapturesField() {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	defer func() {
		again := order
		again.ID = 1
		use(again.Customer.Name)
	}()
}

func HandsOnPart() *Customer {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	if order.Shipping == nil {
		return nil
	}
	return &order.Customer
}

func Compared() bool {
	resp, _ := relayhttp.Get("/orders")
	order := &Order{}
	json.NewDecoder(resp.Body).Decode(order)
	return order == nil
}

func Printed() {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	use(order)
}

func Asked() bool {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	return order.Valid()
}

func Bare() (order Order, err error) {
	resp, _ := relayhttp.Get("/orders")
	err = json.NewDecoder(resp.Body).Decode(&order)
	return
}

func Around() *Failure {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	return &Failure{Status: 1, Body: order}
}

func AlsoRead() (*Order, int) {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	return &order, order.ID
}

func use(values ...any) {}
`);
    for (const name of [
      "Stored",
      "Captured",
      "Printed",
      "Asked",
      "Bare",
      "Around",
    ]) {
      expect([name, bodyShape(callers.get(name))]).toEqual([
        name,
        ORDER_HANDED_ON,
      ]);
    }
    expect(bodyShape(callers.get("AlsoRead"))).toEqual({
      ...ORDER_HANDED_ON,
      properties: { ...ORDER_HANDED_ON.properties, id: NEEDED },
      handedOn: ["customer", "shipping"],
    });
    expect(bodyShape(callers.get("CapturesField"))).toEqual(
      handedOn({ customer: optionalShape(CUSTOMER_HANDED_ON) }),
    );
    expect(bodyRead(callers.get("HandsOnPart"))).toEqual({
      shipping: MAY_NEED,
      customer: CUSTOMER_HANDED_ON,
    });
    expect(bodyShape(callers.get("Compared"))).toBeNull();
  });

  it("leaves out a field the function set itself and a value another decode filled since", async () => {
    const callers = await callersOf(`func SetsField() {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	order.ID = order.Customer.Size + 1
	order.Note = "none"
	use(order.ID, order.Shipping)
}

func SetsWhole(other Order) {
	resp, _ := relayhttp.Get("/orders")
	order := &Order{}
	json.NewDecoder(resp.Body).Decode(order)
	use(order.Customer)
	*order = other
	use(order.ID)
}

func AddsTo() {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	order.ID += 1
}

func FilledAgain(other io.Reader) {
	resp, _ := relayhttp.Get("/orders")
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	use(order.ID)
	json.NewDecoder(other).Decode(&order)
	use(order.Customer)
}

func TwoValues(other io.Reader) {
	resp, _ := relayhttp.Get("/orders")
	var order, draft Order
	json.NewDecoder(resp.Body).Decode(&order)
	json.NewDecoder(other).Decode(&draft)
	use(order.ID, draft.Customer, draft)
}

func TwoFields(other io.Reader) {
	resp, _ := relayhttp.Get("/orders")
	both := &struct{ Order, Draft Order }{}
	var order Order
	json.NewDecoder(resp.Body).Decode(&order)
	json.NewDecoder(other).Decode(&both.Draft)
	use(order.ID, both.Order.Customer, both.Draft.Shipping)
}

func EachPass() int {
	var order Order
	for page := 0; page < 3; page++ {
		resp, _ := relayhttp.Get("/orders")
		json.NewDecoder(resp.Body).Decode(&order)
		if order.ID > 0 {
			return order.ID
		}
		order = Order{}
	}
	return 0
}

func use(values ...any) {}
`);

    expect(bodyFields(callers.get("SetsField"))).toEqual([
      "customer",
      "shipping",
    ]);
    expect(bodyFields(callers.get("SetsWhole"))).toEqual(["customer"]);
    expect(bodyFields(callers.get("AddsTo"))).toEqual(["id"]);
    expect(bodyFields(callers.get("FilledAgain"))).toEqual(["id"]);
    expect(bodyRead(callers.get("TwoValues"))).toEqual({ id: NEEDED });
    expect(bodyRead(callers.get("TwoFields"))).toEqual({ id: NEEDED });
    expect(
      readsPerBranch(callers.get("EachPass")).map(([, fields]) => fields),
    ).toContainEqual(["id"]);
  });

  describe("a field the code compares with its zero value", () => {
    /** The fields each function needs, where `rest` is what it does after the decode. */
    async function neededAfter(
      rest: string,
      result = "string",
    ): Promise<string[]> {
      const callers = await callersOf(`type Reply struct {
	Error   string    \`json:"error"\`
	Message string    \`json:"message"\`
	Code    int       \`json:"code"\`
	Active  bool      \`json:"active"\`
	Items   []string  \`json:"items"\`
	Extra   *Customer \`json:"extra"\`
}

func Tested() ${result} {
	resp, _ := relayhttp.Get("/orders")
	var reply Reply
	json.NewDecoder(resp.Body).Decode(&reply)
	${rest}
}

func save(text string) (string, error) { return text, nil }

func use(values ...any) {}
`);
      return neededFields(callers.get("Tested"));
    }

    it("does without a field it reads only once a test has found it", async () => {
      const found = [
        `if reply.Message == "" { return "none" }; return reply.Message`,
        `if reply.Message != "" { return reply.Message }; return "none"`,
        `if "" != reply.Message { return reply.Message }; return "none"`,
        `if (reply.Message) != "" { return reply.Message }; return "none"`,
        `if len(reply.Message) > 0 { return reply.Message }; return "none"`,
        `if reply.Message != "" && len(reply.Message) < 80 { return reply.Message }; return "none"`,
        `if reply.Message == "" || reply.Message == "x" { return "none" }; return reply.Message`,
        `switch { case reply.Message != "": return reply.Message }; return "none"`,
        `if reply.Code != 0 { use(reply.Code) }; return "none"`,
        `if !reply.Active { return "none" }; return "active"`,
        `if reply.Active { return "active" }; return "none"`,
        `if len(reply.Items) == 0 { return "none" }; return reply.Items[0]`,
        `if reply.Extra == nil { return "none" }; return reply.Extra.Name`,
      ];
      for (const rest of found) {
        expect([rest, await neededAfter(rest)]).toEqual([rest, []]);
      }
    });

    it("finds the test through a name, and a default written over the name or the field", async () => {
      const found = [
        `text := reply.Message; if text != "" { return text }; return "none"`,
        `if text := reply.Message; text != "" { return text }; return "none"`,
        `if reply.Message == "" { reply.Message = "none" }; return reply.Message`,
      ];
      for (const rest of found) {
        expect([rest, await neededAfter(rest)]).toEqual([rest, []]);
      }
      expect(
        await neededAfter(
          `text := reply.Message; if text == "" { text = reply.Error }; return text`,
        ),
      ).toEqual(["error"]);
    });

    it("still needs a field that it reads without a test, or compares with another value", async () => {
      const needs: [string, string[]][] = [
        ["return reply.Message", ["message"]],
        ["text := reply.Message; return text", ["message"]],
        [
          `if reply.Message != "" { use(reply.Message) }; return reply.Message`,
          ["message"],
        ],
        [
          `if reply.Error == "" { return "none" }; return reply.Message`,
          ["message"],
        ],
        [
          `if reply.Message == "ok" { return "fine" }; return "none"`,
          ["message"],
        ],
        [`if reply.Code > 5 { return "many" }; return "few"`, ["code"]],
      ];
      for (const [rest, needed] of needs) {
        expect([rest, await neededAfter(rest)]).toEqual([rest, needed]);
      }
    });

    it("needs a field that it fails without, except on a branch that returns an error either way", async () => {
      const errorResult = "(string, error)";
      const needs: [string, string[]][] = [
        [
          `if reply.Message == "" { return "", io.EOF }; return reply.Message, nil`,
          ["message"],
        ],
        [
          `if reply.Message == "" { return "", io.EOF }; return "", errors.New(reply.Message)`,
          [],
        ],
        [
          `if reply.Message == "" { return "", nil }; return reply.Message, nil`,
          [],
        ],
        // The last call may return an error as well, so suss can't tell.
        [
          `if reply.Message == "" { return "", errors.New("none") }; return save(reply.Message)`,
          [],
        ],
        [
          `if reply.Message == "" { return "", errors.New("none") }; return reply.Message, nil`,
          ["message"],
        ],
        [
          `text := reply.Message; if text == "" { return "", errors.New("none") }; return text, nil`,
          ["message"],
        ],
        [
          `if reply.Message == "" { panic("none") }; return reply.Message, nil`,
          ["message"],
        ],
        [
          `if reply.Message == "" { return "", errors.New("none") }; return "", errors.New(reply.Message)`,
          [],
        ],
      ];
      for (const [rest, needed] of needs) {
        expect([rest, await neededAfter(rest, errorResult)]).toEqual([
          rest,
          needed,
        ]);
      }
    });

    it("takes the first value cmp.Or finds", async () => {
      expect(await neededAfter(`return cmp.Or(reply.Message, "none")`)).toEqual(
        [],
      );
    });
  });

  it("reads nothing off a map the body is decoded into", async () => {
    const callers = await callersOf(`func Mapped() any {
	resp, _ := relayhttp.Get("/orders")
	var order map[string]any
	json.NewDecoder(resp.Body).Decode(&order)
	return order["id"]
}
`);

    expect(bodyRead(callers.get("Mapped"))).toBeNull();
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

  it("reads a list, a map, and a struct with no tags as one field each, and follows nested structs all the way down", async () => {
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

func Paged() []any {
	resp, _ := relayhttp.Get("/orders")
	var page Page
	json.NewDecoder(resp.Body).Decode(&page)
	fifth := page.Second.Third.Fourth.Fifth
	return []any{page.Orders[0].ID, page.Counts["a"].ID, page.Plain.Name, fifth.Name}
}

func Listed() []Order {
	resp, _ := relayhttp.Get("/orders")
	var orders []Order
	json.NewDecoder(resp.Body).Decode(&orders)
	return orders
}
`);
    const nest = (key: string, inner: object) => ({
      type: "record",
      properties: { [key]: inner },
    });

    expect(bodyRead(callers.get("Paged"))).toEqual({
      orders: NEEDED,
      counts: NEEDED,
      plain: NEEDED,
      second: nest(
        "third",
        nest("fourth", nest("fifth", nest("name", NEEDED))),
      ),
    });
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
