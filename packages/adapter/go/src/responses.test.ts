import { afterEach, describe, expect, it } from "vitest";

import {
  DependencyLedger,
  noDependencies,
  observeDemand,
} from "@suss/resolution";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import {
  branchesOf,
  CONTEXT,
  NET_HTTP,
  ROUTER,
  sent,
  sentByHandlers,
  WRITER,
} from "./__fixtures__/responseUnits.js";
import { goResponseBranches } from "./responses.js";
import { forgetEvaluations } from "./values/evaluator.js";

import type { GoResponsePatterns } from "./terminals.js";

afterEach(removePackProjects);

const ROUTER_LIBRARY = `package router

type Context struct{}

func (c *Context) JSON(code int, body any) error { return nil }
`;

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

  it("reads an error the framework sends where the handler or its helper returns it, and nowhere else", async () => {
    const returnsErrors: GoResponsePatterns = {
      terminals: [
        ...ROUTER.terminals,
        {
          kind: "response",
          match: {
            type: "functionCall",
            functionName: "NewHTTPError",
            requiresImport: ["example.com/web"],
          },
          extraction: { statusCode: { from: "argument", position: 0 } },
        },
      ],
    };
    const source = `package app

import "example.com/web"

func bind(c *web.Context) (string, error) {
	if c.Param("name") == "" {
		return "", web.NewHTTPError(422, "no name").SetInternal(nil)
	}
	return c.Param("name"), nil
}

func create(c *web.Context) error {
	if c.Param("id") == "" {
		return web.NewHTTPError(400, "no id")
	}
	name, err := bind(c)
	if err != nil {
		return err
	}
	return c.JSON(201, name)
}

func allow(c *web.Context) error { return web.NewHTTPError(403, "no") }

func direct(c *web.Context) error { return allow(c) }

func inHeader(c *web.Context) error {
	if err := allow(c); err != nil {
		return err
	}
	return c.JSON(200, nil)
}

func afterLogging(c *web.Context) error {
	err := direct(c)
	if err != nil {
		web.Log(err)
		return err
	}
	return c.JSON(200, nil)
}

func respondedFirst(c *web.Context) error {
	if err := allow(c); err != nil {
		c.JSON(500, nil)
		return err
	}
	return c.JSON(200, nil)
}

func replaced(c *web.Context) error {
	if err := allow(c); err != nil {
		return c.JSON(500, nil)
	}
	return c.JSON(200, nil)
}

func wrapped(c *web.Context) error {
	err := allow(c)
	if err != nil {
		return web.Wrap(err)
	}
	return c.JSON(200, nil)
}

func ignored(c *web.Context) error {
	allow(c)
	return c.JSON(200, nil)
}

func either(c *web.Context) error {
	err := allow(c)
	if err == nil {
		return c.JSON(200, nil)
	}
	return err
}

func whenLeaving(c *web.Context) (err error) {
	defer func() { err = web.Wrap(err) }()
	return web.NewHTTPError(400, "no")
}

func unsent(c *web.Context) error {
	web.NewHTTPError(500, "dropped")
	missing := web.NewHTTPError(404, "logged")
	web.Log(missing)
	return c.JSON(200, nil)
}
`;
    const found = await sentByHandlers(
      { "app/app.go": source },
      "app/app.go",
      returnsErrors,
      CONTEXT,
    );

    expect(found).toMatchObject({
      create: [
        '422 when not c.Param("id") == "", c.Param("name") == ""',
        '400 when c.Param("id") == ""',
        '201 when not c.Param("id") == "", not err != nil, not c.Param("name") == ""',
      ],
      direct: ["403 when always"],
      inHeader: ["403 when always"],
      afterLogging: ["403 when always"],
      replaced: ["500 when err != nil", "200 when not err != nil"],
      respondedFirst: [
        "403 (in doubt) when always",
        "500 when err != nil",
        "200 when not err != nil",
      ],
      wrapped: ["403 (in doubt) when always", "200 when not err != nil"],
      ignored: ["200 when always"],
      either: ["403 (in doubt) when always", "200 when err == nil"],
      whenLeaving: ["400 (in doubt) when always"],
      unsent: ["200 when always"],
    });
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

  it("sends what a helper encodes with an encoder the handler built", async () => {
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
    expect(branch?.terminal.body?.shape).toEqual({ type: "literal", value: 1 });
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

  it("sends through a method on a struct the handler stores the writer in", async () => {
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

    expect(sent(branches)).toEqual(["204 when always"]);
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

  it("sends the status the helper's parameter has where it sends, once the helper writes the parameter again", async () => {
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

func fail(w http.ResponseWriter, code int) {
	if code == 0 {
		code = http.StatusInternalServerError
	}
	http.Error(w, "no", code)
}

func byDefault(w http.ResponseWriter, r *http.Request) { fail(w, 0) }

func given(w http.ResponseWriter, r *http.Request) { fail(w, 404) }

func through(w http.ResponseWriter, code int) { fail(w, code) }

func passedOn(w http.ResponseWriter, r *http.Request) { through(w, 0) }

func always(w http.ResponseWriter, code int) {
	code = 503
	http.Error(w, "no", code)
}

func replaced(w http.ResponseWriter, r *http.Request) { always(w, 404) }

func shifted(w http.ResponseWriter, code int) {
	code += 100
	http.Error(w, "no", code)
}

func added(w http.ResponseWriter, r *http.Request) { shifted(w, 404) }

func retried(w http.ResponseWriter, code int) {
	for code < 500 {
		code = 500
	}
	http.Error(w, "no", code)
}

func looped(w http.ResponseWriter, r *http.Request) { retried(w, 404) }

func atLeast(w http.ResponseWriter, code int) {
	if code < 400 {
		code = 400
	}
	http.Error(w, "no", code)
}

func low(w http.ResponseWriter, r *http.Request) { atLeast(w, 200) }

func high(w http.ResponseWriter, r *http.Request) { atLeast(w, 404) }

func caught(w http.ResponseWriter, code int, run func(func())) {
	run(func() { code = 502 })
	http.Error(w, "no", code)
}

func called(w http.ResponseWriter, r *http.Request) {
	caught(w, 404, func(next func()) { next() })
}

func inside(w http.ResponseWriter, code int, run func(func())) {
	if code == 0 {
		code = 500
	}
	run(func() { http.Error(w, "no", code) })
}

func sentInside(w http.ResponseWriter, r *http.Request) {
	inside(w, 0, func(next func()) { next() })
}

func shadowed(w http.ResponseWriter, code int) {
	if code := 503; code > 0 {
		http.Error(w, "no", code)
		return
	}
	http.Error(w, "no", code)
}

func shadowing(w http.ResponseWriter, r *http.Request) { shadowed(w, 404) }
`,
    });
    const at = async (declaration: string) =>
      sent(
        await branchesOf(project, "app/app.go", declaration, NET_HTTP, WRITER),
      );

    expect(await at("func byDefault")).toEqual(["500 when always"]);
    expect(await at("func given")).toEqual(["404 when always"]);
    expect(await at("func passedOn")).toEqual(["500 when always"]);
    expect(await at("func replaced")).toEqual(["503 when always"]);
    expect(await at("func added")).toEqual(["unread code when always"]);
    expect(await at("func looped")).toEqual(["unread code = 500 when always"]);
    expect(await at("func low")).toEqual(["400 when always"]);
    expect(await at("func high")).toEqual(["404 when always"]);
    expect(await at("func called")).toEqual(["unread code when always"]);
    expect(await at("func sentInside")).toEqual(["500 when always"]);
    expect(await at("func shadowing")).toEqual([
      "503 when code > 0",
      "404 when not code > 0",
    ]);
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

  it("isn't doubted for a library call the pack lists as one that never sends, and is for the project's own function of that name", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"encoding/json"
	"net/http"

	"example.com/app/limits"
	"example.com/audit"
)

func limited(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	json.NewEncoder(w).Encode(map[string]string{})
}

func quiet(w http.ResponseWriter, r *http.Request) {
	http.MaxBytesReader(w, r.Body, 1024)
}

func tagged(w http.ResponseWriter, r *http.Request) {
	audit.Current().Tag(w)
	json.NewEncoder(w).Encode(map[string]string{})
}

func own(w http.ResponseWriter, r *http.Request) {
	limits.MaxBytesReader(w, r)
	json.NewEncoder(w).Encode(map[string]string{})
}

type trail struct{}

func (t trail) Tag(w http.ResponseWriter) { w.WriteHeader(202) }

func ownMethod(w http.ResponseWriter, r *http.Request) {
	trail{}.Tag(w)
	json.NewEncoder(w).Encode(map[string]string{})
}
`,
      "limits/limits.go": `package limits

import "net/http"

func MaxBytesReader(w http.ResponseWriter, r *http.Request) { w.WriteHeader(413) }
`,
    });
    const at = async (declaration: string, patterns: GoResponsePatterns) =>
      sent(
        await branchesOf(project, "app/app.go", declaration, patterns, WRITER),
      );
    const listed: GoResponsePatterns = {
      ...NET_HTTP,
      neverSends: [
        { functionName: "MaxBytesReader", requiresImport: ["net/http"] },
        { methodName: "Tag" },
      ],
    };

    expect(await at("func limited", NET_HTTP)).toEqual([
      "200 (in doubt) when always",
    ]);
    expect(await at("func limited", listed)).toEqual(["200 when always"]);
    expect(await at("func quiet", NET_HTTP)).toEqual([
      "unread http.MaxBytesReader(w, r.Body, 1024) (unread) when always",
    ]);
    expect(await at("func quiet", listed)).toEqual([]);
    expect(await at("func tagged", NET_HTTP)).toEqual([
      "200 (in doubt) when always",
    ]);
    expect(await at("func tagged", listed)).toEqual(["200 when always"]);
    expect(await at("func ownMethod", listed)).toEqual(["202 when always"]);
    expect(await at("func own(", listed)).toEqual(["413 when always"]);
  });
});

describe("net/http's calls that take the writer and never send", () => {
  const LISTED: GoResponsePatterns = {
    ...NET_HTTP,
    neverSends: [
      { functionName: "SetCookie", requiresImport: ["net/http"] },
      { functionName: "MaxBytesReader", requiresImport: ["net/http"] },
      {
        functionName: "NewResponseController",
        requiresImport: ["net/http"],
        returnsResponse: true,
      },
      { methodName: "SetWriteDeadline" },
    ],
  };

  it("leave the response read, and a flush through the controller, which can fail, leaves the status in doubt", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"net/http"
	"time"

	"example.com/audit"
)

func signIn(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: "session"})
	w.WriteHeader(http.StatusNoContent)
}

func upload(w http.ResponseWriter, r *http.Request) {
	body := http.MaxBytesReader(w, r.Body, 1024)
	audit.Copy(body)
	w.Write([]byte("ok"))
}

func slow(w http.ResponseWriter, r *http.Request) {
	control := http.NewResponseController(w)
	control.SetWriteDeadline(time.Time{})
	w.WriteHeader(http.StatusCreated)
}

func events(w http.ResponseWriter, r *http.Request) {
	control := http.NewResponseController(w)
	if err := control.Flush(); err != nil {
		http.Error(w, "too late", 500)
		return
	}
	w.WriteHeader(http.StatusCreated)
}

func inline(w http.ResponseWriter, r *http.Request) {
	http.NewResponseController(w).Flush()
	w.WriteHeader(http.StatusCreated)
}

func controlled(w http.ResponseWriter) *http.ResponseController {
	return http.NewResponseController(w)
}

func helped(w http.ResponseWriter, r *http.Request) {
	controlled(w).Flush()
	w.WriteHeader(http.StatusCreated)
}

func handedOn(w http.ResponseWriter, r *http.Request) {
	audit.Watch(http.NewResponseController(w))
	w.WriteHeader(http.StatusCreated)
}
`,
    });
    const at = async (declaration: string) =>
      sent(
        await branchesOf(project, "app/app.go", declaration, LISTED, WRITER),
      );

    expect(await at("func signIn")).toEqual(["204 when always"]);
    expect(await at("func upload")).toEqual(["200 when always"]);
    expect(await at("func slow")).toEqual(["201 when always"]);
    expect(await at("func events")).toEqual([
      "500 (in doubt) when err != nil",
      "201 (in doubt) when not err != nil",
    ]);
    expect(await at("func inline")).toEqual(["201 (in doubt) when always"]);
    expect(await at("func helped")).toEqual(["201 (in doubt) when always"]);
    expect(await at("func handedOn")).toEqual(["201 (in doubt) when always"]);
  });
});

describe("a flush", () => {
  it("sends 200 where the path set no status, so one set after it is too late", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"bufio"
	"net/http"
)

func asserted(w http.ResponseWriter, r *http.Request) {
	w.(http.Flusher).Flush()
	w.WriteHeader(http.StatusCreated)
}

func named(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "no streaming", 501)
		return
	}
	flusher.Flush()
	http.Error(w, "too late", 500)
}

func guarded(w http.ResponseWriter, r *http.Request) {
	if flusher, ok := w.(http.Flusher); ok {
		flusher.Flush()
	}
	w.WriteHeader(http.StatusCreated)
}

func first(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusAccepted)
	w.(http.Flusher).Flush()
}

type stream struct {
	w       http.ResponseWriter
	flusher http.Flusher
}

func (s *stream) push() { s.flusher.Flush() }

func built(w http.ResponseWriter, r *http.Request) {
	s := &stream{w: w, flusher: w.(http.Flusher)}
	s.push()
	s.w.WriteHeader(http.StatusCreated)
}

func deferred(w http.ResponseWriter, r *http.Request) {
	flusher := w.(http.Flusher)
	defer flusher.Flush()
	w.WriteHeader(http.StatusCreated)
}

func other(w http.ResponseWriter, r *http.Request, out *bufio.Writer) {
	out.Flush()
	w.WriteHeader(http.StatusCreated)
}
`,
    });
    const at = async (declaration: string) =>
      sent(
        await branchesOf(project, "app/app.go", declaration, NET_HTTP, WRITER),
      );

    expect(await at("func asserted")).toEqual(["200 when always"]);
    expect(await at("func named")).toEqual([
      "501 when !ok",
      "200 when not !ok",
    ]);
    expect(await at("func guarded")).toEqual([
      "200 when ok",
      "201 when not ok",
    ]);
    expect(await at("func first")).toEqual(["202 when always"]);
    expect(await at("func built")).toEqual(["200 when always"]);
    expect(await at("func deferred")).toEqual(["201 when always"]);
    expect(await at("func other")).toEqual(["201 when always"]);
  });
});

describe("a terminal with a status of its own", () => {
  it("is too late once a WriteHeader sent one, in the handler or before the helper that sends it", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"net/http"

	"example.com/audit"
)

func create(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusCreated)
	if r.Method == "PUT" {
		http.Error(w, "too late", 500)
		return
	}
	http.NotFound(w, r)
}

func fail(w http.ResponseWriter, code int) {
	http.Error(w, "no", code)
}

func accept(w http.ResponseWriter, r *http.Request) {
	if r.Method == "PUT" {
		w.WriteHeader(202)
	}
	fail(w, 409)
}

type reply struct {
	w      http.ResponseWriter
	status int
}

func (p *reply) fail() { http.Error(p.w, "no", p.status) }

func built(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 422}
	if r.Method == "PUT" {
		p.w.WriteHeader(202)
	}
	p.fail()
}

func audited(w http.ResponseWriter, r *http.Request) {
	audit.Record(w, r)
	if r.Method == "PUT" {
		w.WriteHeader(202)
	}
	fail(w, 409)
}
`,
    });
    const at = async (declaration: string) =>
      sent(
        await branchesOf(project, "app/app.go", declaration, NET_HTTP, WRITER),
      );

    expect(await at("func create")).toEqual([
      '201 when r.Method == "PUT"',
      '201 when not r.Method == "PUT"',
    ]);
    expect(await at("func accept")).toEqual([
      '202 when r.Method == "PUT"',
      '409 when not r.Method == "PUT"',
    ]);
    expect(await at("func built")).toEqual([
      '202 when r.Method == "PUT"',
      '422 when not r.Method == "PUT"',
    ]);
    expect(await at("func audited")).toEqual([
      '202 (in doubt) when r.Method == "PUT"',
      '409 (in doubt) when not r.Method == "PUT"',
    ]);
  });

  it("keeps it below a deferred call that sets a status, which runs after it", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"encoding/json"
	"net/http"
)

func late(w http.ResponseWriter, r *http.Request) {
	defer w.WriteHeader(204)
	if r.Method == "PUT" {
		http.Error(w, "no", 409)
		return
	}
	json.NewEncoder(w).Encode("ok")
}

func finish(w http.ResponseWriter) { w.WriteHeader(204) }

func finished(w http.ResponseWriter, r *http.Request) {
	defer finish(w)
	http.Error(w, "no", 409)
}

func gone(w http.ResponseWriter) { http.Error(w, "gone", 410) }

func always(w http.ResponseWriter, r *http.Request) {
	defer gone(w)
	http.Error(w, "no", 409)
}

func rescue(w http.ResponseWriter) {
	if err := recover(); err != nil {
		http.Error(w, "failed", 500)
	}
}

func rescued(w http.ResponseWriter, r *http.Request) {
	defer rescue(w)
	http.Error(w, "no", 409)
}
`,
    });
    const at = async (declaration: string) =>
      sent(
        await branchesOf(project, "app/app.go", declaration, NET_HTTP, WRITER),
      );

    expect(await at("func late")).toEqual([
      '409 when r.Method == "PUT"',
      '200 when not r.Method == "PUT"',
    ]);
    expect(await at("func finished")).toEqual(["409 when always"]);
    expect(await at("func always")).toEqual(["409 when always"]);
    expect(await at("func rescued")).toEqual([
      "500 when err != nil",
      "409 when not err != nil",
    ]);
  });

  it("wins over a status write that waits for a terminal to send it, as a router's c.Status does", async () => {
    const project = await packProject({
      "router/router.go": ROUTER_LIBRARY,
      "app/app.go": `package app

import (
	"net/http"

	"example.com/app/router"
)

func update(c *router.Context) error {
	c.Status(http.StatusCreated)
	return c.JSON(http.StatusConflict, nil)
}
`,
    });
    const both: GoResponsePatterns = {
      terminals: [...NET_HTTP.terminals, ...ROUTER.terminals],
      statusWrites: [
        {
          type: "parameterMethodCall",
          parameterRole: "context",
          method: "Status",
          statusArgument: 0,
        },
      ],
    };

    expect(
      sent(
        await branchesOf(project, "app/app.go", "func update", both, CONTEXT),
      ),
    ).toEqual(["409 when always"]);
  });
});

describe("a helper that sets the status and returns", () => {
  it("passes on the first status it set on every path, and gives a branch to each where its paths set different ones", async () => {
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

func again(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusConflict)
	byMethod(w, r)
	w.Write([]byte("ok"))
}
`,
    });
    const at = (declaration: string) =>
      branchesOf(project, "app/app.go", declaration, NET_HTTP, WRITER);

    expect(sent(await at("func save"))).toEqual(["201 when always"]);
    expect(sent(await at("func store"))).toEqual([
      '201 when r.Method == "POST"',
      '202 when not r.Method == "POST"',
    ]);
    expect(sent(await at("func again"))).toEqual(["409 when always"]);
  });

  it("goes on from the paths that set none, and stops where the rest set one", async () => {
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

func allowed(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != "GET" {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return false
	}
	return true
}

func show(w http.ResponseWriter, r *http.Request) {
	if !allowed(w, r) {
		return
	}
	w.Write([]byte("ok"))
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
      '405 when r.Method != "GET"',
      '200 when not !allowed(w, r), not r.Method != "GET"',
    ]);
  });

  it("lists each path that sent a status under its own tests, and nothing past a call that always sent one", async () => {
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

func check(w http.ResponseWriter, r *http.Request) {
	if r.Method == "" {
		w.WriteHeader(400)
		return
	}
	if r.Host == "" {
		w.WriteHeader(400)
		return
	}
}

func refuse(w http.ResponseWriter) { http.Error(w, "no", 403) }

func save(w http.ResponseWriter, r *http.Request) {
	check(w, r)
	refuse(w)
	refuse(w)
	check(w, r)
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
      '400 when r.Method == ""',
      '400 when not r.Method == "", r.Host == ""',
      '403 when not r.Method == "", not r.Host == ""',
    ]);
  });

  it("lists the error written where encoding the body failed, in doubt because the 200 may have been sent first", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"encoding/json"
	"log"
	"net/http"
)

func fail(w http.ResponseWriter) { http.Error(w, "no", 500) }

func show(w http.ResponseWriter, r *http.Request) {
	if err := json.NewEncoder(w).Encode("ok"); err != nil {
		fail(w)
	}
}

func written(w http.ResponseWriter, r *http.Request) {
	err := json.NewEncoder(w).Encode("ok")
	if err != nil && r.Method == "PUT" {
		http.Error(w, "no", 500)
		return
	}
	log.Println("sent")
}

func logged(w http.ResponseWriter, r *http.Request) {
	if err := json.NewEncoder(w).Encode("ok"); err != nil {
		log.Println(err)
	}
}

func ignored(w http.ResponseWriter, r *http.Request) {
	_, _ = w.Write([]byte("ok"))
	http.Error(w, "no", 500)
}

func succeeded(w http.ResponseWriter, r *http.Request) {
	if err := json.NewEncoder(w).Encode("ok"); err == nil {
		http.Error(w, "too late", 500)
	}
}
`,
    });
    const at = async (declaration: string) =>
      sent(
        await branchesOf(project, "app/app.go", declaration, NET_HTTP, WRITER),
      );

    expect(await at("func show")).toEqual([
      "500 (in doubt) when err != nil",
      "200 when always",
    ]);
    expect(await at("func written")).toEqual([
      "200 when always",
      '500 (in doubt) when err != nil && r.Method == "PUT"',
    ]);
    expect(await at("func logged")).toEqual(["200 when always"]);
    expect(await at("func ignored")).toEqual(["200 when always"]);
    expect(await at("func succeeded")).toEqual(["200 when always"]);
  });

  it("gives way to a status its caller wrote first, on the body a helper sends", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"encoding/json"
	"net/http"

	"example.com/audit"
)

func body(w http.ResponseWriter, value any) {
	json.NewEncoder(w).Encode(value)
}

func through(w http.ResponseWriter, value any) {
	body(w, value)
}

func created(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusCreated)
	through(w, "ok")
}

func plain(w http.ResponseWriter, r *http.Request) {
	through(w, "ok")
}

func audited(w http.ResponseWriter, r *http.Request) {
	audit.Record(w, r)
	w.WriteHeader(http.StatusCreated)
	through(w, "ok")
}
`,
    });
    const at = (declaration: string) =>
      branchesOf(project, "app/app.go", declaration, NET_HTTP, WRITER);

    expect(sent(await at("func created"))).toEqual(["201 when always"]);
    expect(sent(await at("func plain"))).toEqual(["200 when always"]);
    expect(sent(await at("func audited"))).toEqual([
      "201 (in doubt) when always",
    ]);
  });

  it("is read eight calls deep, and unread past that", async () => {
    const chain = Array.from(
      { length: 8 },
      (_, at) => `func call${at}(w http.ResponseWriter) { call${at + 1}(w) }\n`,
    ).join("\n");
    const project = await packProject({
      "app/app.go": `package app

import "net/http"

${chain}
func call8(w http.ResponseWriter) { http.Error(w, "no", 400) }

func nine(w http.ResponseWriter, r *http.Request) { call0(w) }

func eight(w http.ResponseWriter, r *http.Request) { call1(w) }
`,
    });
    const at = (declaration: string) =>
      branchesOf(project, "app/app.go", declaration, NET_HTTP, WRITER);

    expect(sent(await at("func eight"))).toEqual(["400 when always"]);
    expect(sent(await at("func nine"))).toEqual([
      "unread call0(w) (unread) when always",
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

/** The condition a branch gets where its other ones don't say all of when it is taken. */
const MERGED =
  "unmodeled control flow (several paths of a function were made into one)";

describe("a helper several handlers call", () => {
  /** What each handler sends, reading them in the order given over one project. */
  async function sentInOrder(
    files: Record<string, string>,
    handlers: readonly string[],
  ): Promise<Map<string, string[]>> {
    const project = await packProject(files);
    const read = new Map<string, string[]>();
    for (const handler of handlers) {
      const branches = await branchesOf(
        project,
        "app/app.go",
        `func ${handler}(`,
        NET_HTTP,
        WRITER,
      );
      read.set(handler, sent(branches));
    }
    return read;
  }

  it("sends each handler the same whichever is read first, where helpers call each other or go past the depth", async () => {
    const chain = Array.from(
      { length: 7 },
      (_, at) => `func call${at}(w http.ResponseWriter) { call${at + 1}(w) }\n`,
    ).join("\n");
    const files = {
      "app/app.go": `package app

import "net/http"

func attempt(w http.ResponseWriter, left int) {
	if left == 0 {
		http.Error(w, "no", 503)
		return
	}
	again(w, left)
}

func again(w http.ResponseWriter, left int) {
	if left > 5 {
		http.Error(w, "busy", 429)
		return
	}
	attempt(w, left-1)
}

func start(w http.ResponseWriter, r *http.Request) { attempt(w, 3) }

func resume(w http.ResponseWriter, r *http.Request) { again(w, 3) }

${chain}
func call7(w http.ResponseWriter) { http.Error(w, "no", 400) }

func deep(w http.ResponseWriter) { call0(w) }

func eight(w http.ResponseWriter, r *http.Request) { call0(w) }

func nine(w http.ResponseWriter, r *http.Request) { deep(w) }
`,
    };
    const handlers = ["start", "resume", "eight", "nine"];
    const forward = await sentInOrder(files, handlers);
    const backward = await sentInOrder(files, [...handlers].reverse());

    expect(Object.fromEntries(forward)).toEqual({
      start: [`429 when ${MERGED}`, `503 when ${MERGED}`],
      resume: [
        `503 when not left == 0, ${MERGED}`,
        `429 when not left == 0, ${MERGED}`,
        "503 when left == 0",
      ],
      eight: ["400 when always"],
      nine: ["unread deep(w) (unread) when always"],
    });
    expect(Object.fromEntries(backward)).toEqual(Object.fromEntries(forward));
  });

  it("charges each handler for what the helper read, while a ledger keeps track", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"net/http"

	"example.com/app/web"
)

func first(w http.ResponseWriter, r *http.Request) { web.Fail(w) }

func second(w http.ResponseWriter, r *http.Request) { web.Fail(w) }
`,
      "web/web.go": `package web

import (
	"net/http"

	"example.com/app/reply"
)

func Fail(w http.ResponseWriter) { reply.Refuse(w) }
`,
      "reply/reply.go": `package reply

import "net/http"

func Refuse(w http.ResponseWriter) { http.Error(w, "no", 403) }
`,
    });
    const files = ["app/app.go", "web/web.go", "reply/reply.go"];
    const ledger = new DependencyLedger(files.map((one) => project.path(one)));
    const stop = observeDemand(project.db, ledger);
    const chargedFor = async (handler: string): Promise<Set<string | null>> => {
      const charged = noDependencies();
      const branches = await ledger.chargingAsync(charged, () =>
        branchesOf(project, "app/app.go", `func ${handler}`, NET_HTTP, WRITER),
      );
      expect(sent(branches)).toEqual(["403 when always"]);
      return new Set([
        ...charged.files,
        ...[...charged.values].map((value) => ledger.fileOf(value)),
      ]);
    };
    const first = await chargedFor("first");
    forgetEvaluations(project.db);
    const second = await chargedFor("second");
    stop();

    expect(first).toContain(project.path("reply/reply.go"));
    expect(second).toEqual(first);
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

  it("still sends the status an earlier statement of a block around the response wrote", async () => {
    const checks = Array.from(
      { length: 9 },
      (_, at) => `	if r.ContentLength == ${at} {
		seen++
	}`,
    ).join("\n");
    const project = await packProject({
      "app/app.go": `package app

import (
	"encoding/json"
	"net/http"
)

var seen int

func add(w http.ResponseWriter, r *http.Request) {
${checks}
	if r.Method == "PUT" {
		w.WriteHeader(204)
		return
	}
	w.WriteHeader(201)
	if seen > 0 {
		json.NewEncoder(w).Encode(seen)
	} else {
		json.NewEncoder(w).Encode(0)
	}
}

func poll(w http.ResponseWriter, r *http.Request) {
	tries := 0
again:
	if tries < 3 {
		tries++
		goto again
	}
	w.WriteHeader(202)
	json.NewEncoder(w).Encode(tries)
}

func jump(w http.ResponseWriter, r *http.Request) {
	if r.Method == "" {
		goto failed
	}
	w.WriteHeader(201)
	json.NewEncoder(w).Encode(seen)
	return
failed:
	http.Error(w, "no", 500)
}

func later(w http.ResponseWriter, r *http.Request) {
${checks}
	json.NewEncoder(w).Encode(seen)
	w.WriteHeader(201)
}

func mark(w http.ResponseWriter, r *http.Request) {
${checks}
	w.WriteHeader(203)
}

func marked(w http.ResponseWriter, r *http.Request) {
	mark(w, r)
	json.NewEncoder(w).Encode(seen)
}
`,
    });
    const statuses = async (declaration: string) =>
      sent(
        await branchesOf(project, "app/app.go", declaration, NET_HTTP, WRITER),
      ).map((text) => text.split(" when ")[0]);

    expect(await statuses("func add")).toEqual(["201", "201", "204"]);
    expect(await statuses("func poll")).toEqual(["202"]);
    expect(await statuses("func jump")).toEqual(["201", "500"]);
    expect(await statuses("func later")).toEqual(["200"]);
    expect(await statuses("func marked")).toEqual(["203"]);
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
