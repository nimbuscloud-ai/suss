import { afterEach, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { goResponseBranches } from "./responses.js";

import type { RawBranch, RawParameter, TerminalPattern } from "@suss/extractor";
import type { PackProject } from "./__fixtures__/packProject.js";
import type { GoResponsePatterns } from "./terminals.js";

afterEach(removePackProjects);

const WRITER: RawParameter[] = [
  { name: "w", position: 0, role: "response", typeText: null },
  { name: "r", position: 1, role: "request", typeText: null },
];

const CONTEXT: RawParameter[] = [
  { name: "c", position: 0, role: "context", typeText: null },
];

function netHttpCall(
  functionName: string,
  extraction: TerminalPattern["extraction"],
): TerminalPattern {
  return {
    kind: "response",
    match: { type: "functionCall", functionName, requiresImport: ["net/http"] },
    extraction,
  };
}

/** How net/http sends, as a pack would declare it. */
const NET_HTTP: GoResponsePatterns = {
  terminals: [
    netHttpCall("Error", {
      statusCode: { from: "argument", position: 2 },
      body: { from: "argument", position: 1 },
    }),
    netHttpCall("NotFound", { defaultStatusCode: 404 }),
    netHttpCall("Redirect", { statusCode: { from: "argument", position: 3 } }),
    {
      kind: "response",
      match: {
        type: "parameterArgumentCall",
        parameterRole: "response",
        callee: {
          functionName: "NewEncoder",
          requiresImport: ["encoding/json"],
        },
      },
      extraction: { defaultStatusCode: 200, sendsWrittenStatus: true },
    },
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterRole: "response",
        methodChain: ["Write"],
      },
      extraction: { defaultStatusCode: 200, sendsWrittenStatus: true },
    },
  ],
  statusWrites: [
    {
      type: "parameterMethodCall",
      parameterRole: "response",
      method: "WriteHeader",
      statusArgument: 0,
    },
  ],
};

/** A made-up router whose handler takes a context it responds through. */
const ROUTER: GoResponsePatterns = {
  terminals: [
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterRole: "context",
        methodChain: ["JSON"],
      },
      extraction: {
        statusCode: { from: "argument", position: 0 },
        body: { from: "argument", position: 1 },
      },
    },
  ],
};

const ROUTER_LIBRARY = `package router

type Context struct{}

func (c *Context) JSON(code int, body any) error { return nil }
`;

async function branchesOf(
  project: PackProject,
  file: string,
  declaration: string,
  patterns: GoResponsePatterns,
  parameters: readonly RawParameter[],
): Promise<RawBranch[]> {
  const fn = project.node(file, declaration, "function_declaration");
  const read = goResponseBranches(fn, {
    run: project,
    file: project.path(file),
    patterns,
    parameters,
  });
  if (read === null) {
    throw new Error(`${file} was not read`);
  }
  return read.branches;
}

/** Each branch as its status, its conditions, and whether suss read what sent it. */
function sent(branches: readonly RawBranch[]): string[] {
  return branches.map((branch) => {
    const { statusCode, unreadSend } = branch.terminal;
    const status =
      statusCode === null
        ? "none"
        : statusCode.type === "literal"
          ? String(statusCode.value)
          : `unread ${statusCode.sourceText}`;
    const when = branch.conditions
      .map((one) =>
        one.polarity === "positive" ? one.sourceText : `not ${one.sourceText}`,
      )
      .join(", ");
    const kind =
      branch.terminal.kind === "response" ? "" : `${branch.terminal.kind} `;
    return `${kind}${status}${unreadSend === true ? " (unread)" : ""} when ${when || "always"}`;
  });
}

describe("one-call terminals", () => {
  it("reads net/http's Error, NotFound and Redirect, and a stream encoder on the writer", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"encoding/json"
	"net/http"
)

type Order struct {
	ID string \`json:"id"\`
}

func show(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	if id == "" {
		http.Error(w, "missing id", http.StatusBadRequest)
		return
	}
	if id == "old" {
		http.Redirect(w, r, "/new", http.StatusMovedPermanently)
		return
	}
	if id == "gone" {
		http.NotFound(w, r)
		return
	}
	json.NewEncoder(w).Encode(Order{ID: id})
}
`,
    });
    const branches = await branchesOf(
      project,
      "app/app.go",
      "func show",
      NET_HTTP,
      WRITER,
    );

    expect(sent(branches)).toEqual([
      '400 when id == ""',
      '301 when not id == "", id == "old"',
      '404 when not id == "", not id == "old", id == "gone"',
      '200 when not id == "", not id == "old", not id == "gone"',
    ]);
    const encoded = branches.at(-1)?.terminal.body;
    expect(encoded?.shape).toMatchObject({
      type: "record",
      properties: { id: { type: "text" } },
    });
  });

  it("reads a router's c.JSON with its status and body, written as a return or a statement", async () => {
    const project = await packProject({
      "router/router.go": ROUTER_LIBRARY,
      "app/app.go": `package app

import "example.com/app/router"

type Item struct {
	Name string \`json:"name"\`
}

func list(c *router.Context) error {
	if broken() {
		c.JSON(500, map[string]string{"error": "broken"})
		return nil
	}
	return c.JSON(200, []Item{})
}

func broken() bool { return false }
`,
    });
    const branches = await branchesOf(
      project,
      "app/app.go",
      "func list",
      ROUTER,
      CONTEXT,
    );

    expect(sent(branches)).toEqual([
      "500 when broken()",
      "200 when not broken()",
    ]);
  });

  it("reads the body an encoder kept in a name encodes, at the call that encodes", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"encoding/json"
	"net/http"
)

type Page struct {
	Total int \`json:"total"\`
}

func list(w http.ResponseWriter, r *http.Request) {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	enc.Encode(Page{})
}
`,
    });
    const [branch, ...more] = await branchesOf(
      project,
      "app/app.go",
      "func list",
      NET_HTTP,
      WRITER,
    );

    expect(more).toEqual([]);
    expect(branch?.location.start).toBe(15);
    expect(branch?.terminal.statusCode).toEqual({
      type: "literal",
      value: 200,
    });
    expect(branch?.terminal.body?.shape).toEqual({
      type: "record",
      properties: { total: { type: "integer" } },
    });
  });
});

describe("a response helper called as a statement", () => {
  it("keeps the status the handler passed it, and the handler's return after it adds nothing", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"encoding/json"
	"net/http"
)

func writeError(w http.ResponseWriter, code int, message string) {
	http.Error(w, message, code)
}

func writeJSON(w http.ResponseWriter, code int, body any) {
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(body)
}

func create(w http.ResponseWriter, r *http.Request) {
	if r.ContentLength == 0 {
		writeError(w, http.StatusBadRequest, "empty body")
		return
	}
	if r.Header.Get("X-Token") == "" {
		writeError(w, http.StatusUnauthorized, "no token")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"ok": "yes"})
}
`,
    });
    const branches = await branchesOf(
      project,
      "app/app.go",
      "func create",
      NET_HTTP,
      WRITER,
    );

    expect(sent(branches)).toEqual([
      "400 when r.ContentLength == 0",
      '401 when not r.ContentLength == 0, r.Header.Get("X-Token") == ""',
      '201 when not r.ContentLength == 0, not r.Header.Get("X-Token") == ""',
    ]);
  });

  it("follows a helper that responds on some paths and returns on others", async () => {
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

func requireID(w http.ResponseWriter, r *http.Request) bool {
	if r.URL.Query().Get("id") == "" {
		http.Error(w, "no id", http.StatusBadRequest)
		return false
	}
	return true
}

func show(w http.ResponseWriter, r *http.Request) {
	if !requireID(w, r) {
		return
	}
	http.Error(w, "teapot", http.StatusTeapot)
}
`,
    });
    const branches = await branchesOf(
      project,
      "app/app.go",
      "func show",
      NET_HTTP,
      WRITER,
    );
    const statuses = branches.map((branch) =>
      branch.terminal.statusCode?.type === "literal"
        ? branch.terminal.statusCode.value
        : null,
    );

    expect(statuses).toContain(400);
    expect(statuses).toContain(418);
    expect(
      branches.every((branch) => branch.terminal.kind === "response"),
    ).toBe(true);
  });

  it("reads a function literal the handler passes a helper, where it was written", async () => {
    const project = await packProject({
      "router/router.go": ROUTER_LIBRARY,
      "app/app.go": `package app

import "example.com/app/router"

func withID(c *router.Context, then func(id string) error) error {
	if lookup() == "" {
		return c.JSON(404, nil)
	}
	return then(lookup())
}

func lookup() string { return "" }

func show(c *router.Context) error {
	return withID(c, func(id string) error {
		return c.JSON(200, id)
	})
}
`,
    });
    const branches = await branchesOf(
      project,
      "app/app.go",
      "func show",
      ROUTER,
      CONTEXT,
    );
    const statuses = branches
      .map((branch) =>
        branch.terminal.statusCode?.type === "literal"
          ? branch.terminal.statusCode.value
          : null,
      )
      .sort();

    expect(statuses).toEqual([200, 404]);
  });
});

describe("a response suss can't read", () => {
  it("is unread, never 200, where the writer went to a library call and the path returns", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"net/http"

	"example.com/render"
)

func home(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		http.Error(w, "no", http.StatusMethodNotAllowed)
		return
	}
	render.Page(w, "home")
}
`,
    });
    const branches = await branchesOf(
      project,
      "app/app.go",
      "func home",
      NET_HTTP,
      WRITER,
    );
    const statuses = branches.map((branch) => ({
      status: branch.terminal.statusCode,
      unread: branch.terminal.unreadSend === true,
    }));

    expect(statuses).toContainEqual({
      status: { type: "literal", value: 405 },
      unread: false,
    });
    expect(
      statuses.some(
        (one) => one.status?.type === "literal" && one.status.value === 200,
      ),
    ).toBe(false);
  });

  it("stays unread when a builder keeps the writer in a struct and writes it later", async () => {
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

type Builder struct {
	w          http.ResponseWriter
	statusCode int
}

func NewBuilder(w http.ResponseWriter) *Builder {
	return &Builder{w: w, statusCode: http.StatusOK}
}

func (b *Builder) WithStatus(code int) *Builder {
	b.statusCode = code
	return b
}

func (b *Builder) Write() {
	b.w.WriteHeader(b.statusCode)
}

func remove(w http.ResponseWriter, r *http.Request) {
	if r.Method != "DELETE" {
		NewBuilder(w).WithStatus(http.StatusMethodNotAllowed).Write()
		return
	}
	NewBuilder(w).WithStatus(http.StatusNoContent).Write()
}
`,
    });
    const branches = await branchesOf(
      project,
      "app/app.go",
      "func remove",
      NET_HTTP,
      WRITER,
    );

    expect(sent(branches)).toEqual([
      'unread NewBuilder(w).WithStatus(http.StatusMethodNotAllowed).Write() (unread) when r.Method != "DELETE"',
      'unread NewBuilder(w).WithStatus(http.StatusNoContent).Write() (unread) when not r.Method != "DELETE"',
    ]);
  });
});

describe("statuses set before a terminal", () => {
  it("sends the last status the path wrote, and the default on a path that wrote none", async () => {
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

func save(w http.ResponseWriter, r *http.Request) {
	if r.Method == "PUT" {
		w.WriteHeader(http.StatusAccepted)
	}
	w.Write([]byte("ok"))
}
`,
    });
    const branches = await branchesOf(
      project,
      "app/app.go",
      "func save",
      NET_HTTP,
      WRITER,
    );

    expect(sent(branches)).toEqual([
      '202 when r.Method == "PUT"',
      '200 when not r.Method == "PUT"',
    ]);
  });

  it("claims no default where a library was handed the writer earlier on the path", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"encoding/json"
	"net/http"

	"example.com/audit"
)

func save(w http.ResponseWriter, r *http.Request) {
	if r.Method == "PUT" {
		audit.Record(w, r)
	}
	json.NewEncoder(w).Encode(map[string]string{})
}
`,
    });
    const branches = await branchesOf(
      project,
      "app/app.go",
      "func save",
      NET_HTTP,
      WRITER,
    );

    expect(sent(branches)).toEqual([
      'unread audit.Record(w, r) when r.Method == "PUT"',
      '200 when not r.Method == "PUT"',
    ]);
  });
});

describe("paths that end without a response", () => {
  it("are panics and exits where the handler panics, and are left out where the pack reads no return", async () => {
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

func risky(w http.ResponseWriter, r *http.Request) {
	if r.Method == "" {
		panic("no method")
	}
	if r.Method == "HEAD" {
		return
	}
	http.Error(w, "nope", 400)
}
`,
    });
    const fn = project.node("app/app.go", "func risky", "function_declaration");
    const read = goResponseBranches(fn, {
      run: project,
      file: project.path("app/app.go"),
      patterns: NET_HTTP,
      parameters: WRITER,
    });

    expect(sent(read?.branches ?? [])).toEqual([
      'throw none when r.Method == ""',
      '400 when not r.Method == "", not r.Method == "HEAD"',
    ]);
    expect(read?.unmatchedReturns).toBe(1);
  });
});
