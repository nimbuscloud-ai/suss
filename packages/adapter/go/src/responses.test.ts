import { afterEach, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { goResponseBranches } from "./responses.js";

import type {
  RawBranch,
  RawParameter,
  StatusFrom,
  TerminalPattern,
} from "@suss/extractor";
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

/** net/http sends the status of the first `WriteHeader` on the path, and 200 where there was none. */
const FIRST_WRITE_HEADER: StatusFrom = {
  earlier: { method: "WriteHeader", at: 0, on: "response", keeps: "first" },
  otherwise: 200,
};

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
      extraction: {},
      statusFrom: FIRST_WRITE_HEADER,
    },
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterRole: "response",
        methodChain: ["Write"],
      },
      extraction: {},
      statusFrom: FIRST_WRITE_HEADER,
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
    const { statusCode, unreadSend, statusDoubt } = branch.terminal;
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
    const doubt = statusDoubt === undefined ? "" : " (in doubt)";
    return `${kind}${status}${unreadSend === true ? " (unread)" : ""}${doubt} when ${when || "always"}`;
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

describe("how a pattern matches a call", () => {
  it("matches a function by name alone when the pattern lists no import", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"net/http"

	"example.com/render"
)

func admin(w http.ResponseWriter, r *http.Request) {
	render.Forbidden(w)
}
`,
    });
    const anyForbidden: GoResponsePatterns = {
      terminals: [
        {
          kind: "response",
          match: { type: "functionCall", functionName: "Forbidden" },
          extraction: { defaultStatusCode: 403 },
        },
      ],
    };
    const branches = await branchesOf(
      project,
      "app/app.go",
      "func admin",
      anyForbidden,
      WRITER,
    );

    expect(sent(branches)).toEqual(["403 when always"]);
  });

  it("reads the status argument only when the call passes as many arguments as the pattern asks", async () => {
    const project = await packProject({
      "router/router.go": `package router

type Context struct{}

func (c *Context) Send(args ...any) error { return nil }
`,
      "app/app.go": `package app

import "example.com/app/router"

func show(c *router.Context) error {
	if c == nil {
		return c.Send(201, "made")
	}
	return c.Send("ok")
}
`,
    });
    const sends: GoResponsePatterns = {
      terminals: [
        {
          kind: "response",
          match: {
            type: "parameterMethodCall",
            parameterRole: "context",
            methodChain: ["Send"],
          },
          extraction: {
            statusCode: { from: "argument", position: 0, minArgs: 2 },
            defaultStatusCode: 200,
          },
        },
      ],
    };
    const branches = await branchesOf(
      project,
      "app/app.go",
      "func show",
      sends,
      CONTEXT,
    );

    expect(sent(branches)).toEqual([
      "201 when c == nil",
      "200 when not c == nil",
    ]);
  });

  it("sends at an encoder the handler builds and never encodes with, with a body suss didn't read", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"encoding/json"
	"net/http"
)

func writeAll(enc *json.Encoder) {
	enc.Encode(1)
}

func list(w http.ResponseWriter, r *http.Request) {
	enc := json.NewEncoder(w)
	writeAll(enc)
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
    expect(branch?.terminal.statusCode).toEqual({
      type: "literal",
      value: 200,
    });
    expect(branch?.terminal.body?.shape).toEqual({ type: "unknown" });
  });

  it("finds no response object at a parameter written without a name, or at a property of the parameter", async () => {
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

func ping(http.ResponseWriter, *http.Request) {}

func pong(w http.ResponseWriter, r *http.Request) {
	w.Write([]byte("pong"))
}
`,
    });
    const onRaw: GoResponsePatterns = {
      terminals: NET_HTTP.terminals.map((pattern) =>
        pattern.match.type === "parameterMethodCall"
          ? {
              ...pattern,
              match: { ...pattern.match, parameterProperty: "raw" },
            }
          : pattern,
      ),
    };

    expect(
      await branchesOf(project, "app/app.go", "func ping", NET_HTTP, WRITER),
    ).toEqual([]);
    expect(
      await branchesOf(project, "app/app.go", "func pong", onRaw, WRITER),
    ).toEqual([]);
  });

  it("is unread where the handler stores the writer in a field for a method to send through", async () => {
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

type Sender struct {
	w http.ResponseWriter
}

func (s *Sender) Done() {
	s.w.WriteHeader(http.StatusNoContent)
}

func remove(w http.ResponseWriter, r *http.Request) {
	s := &Sender{}
	s.w = w
	s.Done()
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

    expect(sent(branches)).toEqual(["unread s.w = w (unread) when always"]);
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
  it("sends the first status the path wrote, as net/http does, and 200 on a path that wrote none", async () => {
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

func save(w http.ResponseWriter, r *http.Request) {
	if r.Method == "PUT" {
		w.WriteHeader(http.StatusAccepted)
	}
	w.WriteHeader(http.StatusInternalServerError)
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
      '500 when not r.Method == "PUT"',
    ]);
  });

  it("keeps the last write for a pattern that sends the written status, and its default where the path wrote none", async () => {
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

func save(w http.ResponseWriter, r *http.Request) {
	if r.Method == "PUT" {
		w.WriteHeader(http.StatusAccepted)
		w.WriteHeader(http.StatusCreated)
	}
	w.Write([]byte("ok"))
}
`,
    });
    const lastWrite: GoResponsePatterns = {
      terminals: [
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
    const branches = await branchesOf(
      project,
      "app/app.go",
      "func save",
      lastWrite,
      WRITER,
    );

    expect(sent(branches)).toEqual([
      '201 when r.Method == "PUT"',
      '200 when not r.Method == "PUT"',
    ]);
  });

  it("doubts the status where a library was handed the writer before the write that would be sent, and not after it", async () => {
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

func store(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusCreated)
	audit.Record(w, r)
	w.Write([]byte("ok"))
}
`,
    });
    const at = (declaration: string) =>
      branchesOf(project, "app/app.go", declaration, NET_HTTP, WRITER);
    const saved = await at("func save");

    expect(sent(saved)).toEqual([
      '200 (in doubt) when r.Method == "PUT"',
      '200 when not r.Method == "PUT"',
    ]);
    expect(saved[0]?.terminal.statusDoubt).toBe(
      "audit.Record(w, r) is handed the response before it is sent, and suss didn't read whether it sets the status",
    );
    expect(sent(await at("func store"))).toEqual(["201 when always"]);
  });
});

describe("a helper that sets the status and returns", () => {
  it("passes on the first status it set on every path, and an unread status where its paths set different ones", async () => {
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

func created(w http.ResponseWriter) {
	w.WriteHeader(http.StatusCreated)
	w.WriteHeader(http.StatusInternalServerError)
}

func byMethod(w http.ResponseWriter, r *http.Request) {
	if r.Method == "POST" {
		w.WriteHeader(http.StatusCreated)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

func save(w http.ResponseWriter, r *http.Request) {
	created(w)
	w.Write([]byte("ok"))
}

func store(w http.ResponseWriter, r *http.Request) {
	byMethod(w, r)
	w.Write([]byte("ok"))
}
`,
    });
    const at = (declaration: string) =>
      branchesOf(project, "app/app.go", declaration, NET_HTTP, WRITER);

    expect(sent(await at("func save"))).toEqual(["201 when always"]);
    expect(sent(await at("func store"))).toEqual([
      "unread byMethod(w, r) when always",
    ]);
  });

  it("is unread where the helper has more paths than suss follows", async () => {
    const checks = Array.from(
      { length: 17 },
      (_, at) => `	if r.ContentLength == ${at} {
		http.Error(w, "no", ${400 + at})
		return
	}`,
    ).join("\n");
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

func validate(w http.ResponseWriter, r *http.Request) {
${checks}
}

func save(w http.ResponseWriter, r *http.Request) {
	validate(w, r)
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
      "unread validate(w, r) (unread) when always",
    ]);
  });
});

describe("control flow the paths don't follow", () => {
  it("puts every response under one unfollowed condition, for a goto or a break out of a switch from a loop in its case", async () => {
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

func retry(w http.ResponseWriter, r *http.Request) {
	tries := 0
again:
	if tries < 3 && r.Method == "" {
		tries++
		goto again
	}
	http.Error(w, "nope", 400)
}

func pick(w http.ResponseWriter, r *http.Request) {
sw:
	switch r.Method {
	case "GET":
		for _, one := range r.URL.Query()["id"] {
			if one == "" {
				break sw
			}
		}
		http.Error(w, "found", 302)
		return
	}
	http.Error(w, "nope", 405)
}
`,
    });
    const at = (declaration: string) =>
      branchesOf(project, "app/app.go", declaration, NET_HTTP, WRITER);

    expect(sent(await at("func retry"))).toEqual([
      "400 when unmodeled control flow (a goto, whose paths past its label are not followed here)",
    ]);
    expect(sent(await at("func pick"))).toEqual([
      "302 when unmodeled control flow (a break that ends a switch from where its case cannot be followed)",
      "405 when unmodeled control flow (a break that ends a switch from where its case cannot be followed)",
    ]);
  });

  it("reads nothing from a file the run didn't read", async () => {
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

func ok(w http.ResponseWriter, r *http.Request) {
	http.Error(w, "fine", 200)
}
`,
    });
    const fn = project.node("app/app.go", "func ok", "function_declaration");

    expect(
      goResponseBranches(fn, {
        run: project,
        file: project.path("app/other.go"),
        patterns: NET_HTTP,
        parameters: WRITER,
      }),
    ).toBeNull();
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
