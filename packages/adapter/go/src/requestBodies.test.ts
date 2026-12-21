import { afterEach, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { goRequestBodies } from "./requestBodies.js";

import type { RawParameter } from "@suss/extractor";
import type { PackProject } from "./__fixtures__/packProject.js";
import type { FillingMethod } from "./factSource.js";
import type { GoRequestBody } from "./requestBodies.js";

afterEach(removePackProjects);

const NET_HTTP: RawParameter[] = [
  { name: "w", position: 0, role: "response", typeText: null },
  { name: "r", position: 1, role: "request", typeText: null },
];

const ORDER = `type Address struct {
	City string \`json:"city"\`
	Zip  string
}

type Order struct {
	ID      string    \`json:"id"\`
	Note    string
	Items   []Address \`json:"items"\`
	Ignored string    \`json:"-"\`
}
`;

function bodiesOf(
  project: PackProject,
  declaration: string,
  parameters: readonly RawParameter[] = NET_HTTP,
  from: readonly string[] = ["request"],
  binders: readonly FillingMethod[] = [],
): GoRequestBody[] {
  const fn = project.node("app/app.go", declaration, "function_declaration");
  return goRequestBodies(fn, {
    run: project,
    file: project.path("app/app.go"),
    parameters,
    from,
    binders,
  });
}

const TAGGED_ORDER = {
  type: "record",
  properties: {
    id: { type: "text" },
    items: {
      type: "array",
      items: { type: "record", properties: { city: { type: "text" } } },
    },
  },
};

describe("a request body decoded into a struct", () => {
  it("takes the struct's tagged fields, and lists the untagged ones apart", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"encoding/json"
	"net/http"
)

${ORDER}
func create(w http.ResponseWriter, r *http.Request) {
	var req Order
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		return
	}
}
`,
    });
    const [body, ...more] = bodiesOf(project, "func create");

    expect(more).toEqual([]);
    expect(body?.codec).toBe("json");
    expect(body?.typeText).toBe("Order");
    expect(body?.shape).toEqual(TAGGED_ORDER);
    expect(body?.untagged).toEqual(["Note", "Items.Zip"]);
  });

  it("follows the bytes io.ReadAll read from the request, and a literal the target is written as", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"encoding/json"
	"io"
	"net/http"
)

${ORDER}
func update(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	req := &Order{}
	json.Unmarshal(body, req)
}
`,
    });
    const [body] = bodiesOf(project, "func update");

    expect(body?.typeText).toBe("Order");
    expect(body?.shape).toMatchObject({
      type: "record",
      properties: { id: { type: "text" } },
    });
    expect(body?.untagged).toContain("Note");
  });

  it("leaves out a decode of something other than the request's body, even when it is looked up by the request's path", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"encoding/json"
	"net/http"
	"os"
)

${ORDER}
func load(w http.ResponseWriter, r *http.Request) {
	raw, _ := os.ReadFile("seed.json")
	var seed Order
	json.Unmarshal(raw, &seed)
	cached, _ := os.ReadFile(r.URL.Path)
	var hit Order
	json.Unmarshal(cached, &hit)
}
`,
    });

    expect(bodiesOf(project, "func load")).toEqual([]);
  });

  it("reads a helper the handler passes the request to, filling the argument the handler passed", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"encoding/json"
	"net/http"
)

${ORDER}
func decodeJSON(r *http.Request, into any) error {
	return json.NewDecoder(r.Body).Decode(into)
}

func create(w http.ResponseWriter, r *http.Request) {
	var req Order
	if err := decodeJSON(r, &req); err != nil {
		return
	}
}
`,
    });
    const [body, ...more] = bodiesOf(project, "func create");

    expect(more).toEqual([]);
    expect(body?.call.text).toBe("decodeJSON(r, &req)");
    expect(body?.typeText).toBe("Order");
    expect(body?.shape).toEqual(TAGGED_ORDER);
  });

  it("reads a binder method a pack lists, on the router's context", async () => {
    const project = await packProject({
      "router/router.go": `package router

type Context struct{}

func (c *Context) BindJSON(into any) error { return nil }
`,
      "app/app.go": `package app

import "example.com/app/router"

${ORDER}
func create(c *router.Context) {
	var req Order
	if err := c.BindJSON(&req); err != nil {
		return
	}
}
`,
    });
    const binders: FillingMethod[] = [
      {
        codec: "json",
        on: {
          origin: "typed",
          importedFrom: ["example.com/app/router"],
          named: ["Context"],
        },
        method: "BindJSON",
        into: 0,
      },
    ];
    const [body] = bodiesOf(
      project,
      "func create",
      [{ name: "c", position: 0, role: "context", typeText: null }],
      ["context"],
      binders,
    );

    expect(body?.typeText).toBe("Order");
    expect(body?.shape).toEqual(TAGGED_ORDER);
  });
});
