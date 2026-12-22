import { afterEach, describe, expect, it } from "vitest";

import { DependencyLedger, observeDemand } from "@suss/resolution";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import {
  branchesOf,
  NET_HTTP,
  sent,
  sentByHandlers,
  WRITER,
} from "./__fixtures__/responseUnits.js";

afterEach(removePackProjects);

const MERGED =
  "unmodeled control flow (several paths of a function were made into one)";

const HEADER = `package app

import (
	"encoding/json"
	"net/http"

	"example.com/audit"
)

type reply struct {
	w      http.ResponseWriter
	status int
}

func to(w http.ResponseWriter) *reply { return &reply{w: w, status: 200} }

func (p *reply) with(code int) *reply {
	p.status = code
	return p
}

func (p *reply) send() { p.w.WriteHeader(p.status) }

type quiet struct {
	http.ResponseWriter
	code int
}

func (q *quiet) WriteHeader(code int) { q.code = code }

func fail(w http.ResponseWriter, code int) { http.Error(w, "no", code) }
`;

const sentBy = (source: string) =>
  sentByHandlers({ "app/app.go": `${HEADER}${source}` }, "app/app.go");

describe("a step that may not have run", () => {
  it("leaves the status in doubt past a loop, and unread where the loop writes the status", async () => {
    const found = await sentBy(`
type option func(*reply)

func withCode(code int) option { return func(p *reply) { p.status = code } }

func build(w http.ResponseWriter, options ...option) *reply {
	p := to(w)
	for _, apply := range options {
		apply(p)
	}
	return p
}

func optioned(w http.ResponseWriter, r *http.Request) {
	build(w, withCode(404)).send()
}

func sentInLoop(w http.ResponseWriter, r *http.Request) {
	for {
		w.WriteHeader(500)
		break
	}
	w.WriteHeader(201)
}

func onlyInLoop(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	for _, name := range r.Header {
		if len(name) > 3 {
			p.send()
			break
		}
	}
}

func bodyAfter(w http.ResponseWriter, r *http.Request) {
	for range r.Header {
		w.WriteHeader(400)
		break
	}
	json.NewEncoder(w).Encode("ok")
}

func leaves(w http.ResponseWriter, r *http.Request) {
	for _, name := range r.Header {
		if len(name) > 3 {
			http.Error(w, "no", 400)
			return
		}
	}
	w.WriteHeader(201)
}
`);

    expect(found).toEqual({
      optioned: ["unread p.status when always"],
      sentInLoop: ["201 (in doubt) when always"],
      onlyInLoop: ["unread p.send() (unread) when always"],
      bodyAfter: ["200 (in doubt) when always"],
      leaves: [
        "400 when some iteration of: _, name := range r.Header, len(name) > 3",
        "201 when not loop exited via throw: _, name := range r.Header",
      ],
    });
  });

  it("leaves it in doubt past a call on the right of && or ||", async () => {
    const found = await sentBy(`
func refused(w http.ResponseWriter) bool {
	http.Error(w, "no", 401)
	return true
}

func both(w http.ResponseWriter, r *http.Request) {
	if r.Method == "PUT" && refused(w) {
		return
	}
	w.WriteHeader(200)
}

func either(w http.ResponseWriter, r *http.Request) {
	if r.Method == "PUT" || refused(w) {
		w.WriteHeader(200)
	}
}

func onTheLeft(w http.ResponseWriter, r *http.Request) {
	if refused(w) && r.Method == "PUT" {
		return
	}
	w.WriteHeader(200)
}
`);

    expect(found).toEqual({
      both: [
        'unread refused(w) (unread) when r.Method == "PUT" && refused(w)',
        '200 (in doubt) when not r.Method == "PUT" && refused(w)',
      ],
      either: [
        '200 (in doubt) when r.Method == "PUT" || refused(w)',
        'unread refused(w) (unread) when not r.Method == "PUT" || refused(w)',
      ],
      onTheLeft: ["401 when always"],
    });
  });

  it("leaves it in doubt beside a goroutine, and where a library may call a function literal", async () => {
    const found = await sentBy(`
func beside(w http.ResponseWriter, r *http.Request) {
	go w.WriteHeader(500)
	w.WriteHeader(201)
}

func changedBeside(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	go p.with(500)
	p.status = 201
	p.send()
}

func byLibrary(w http.ResponseWriter, r *http.Request) {
	audit.Each(func() { w.WriteHeader(500) })
	w.WriteHeader(201)
}

func byName(w http.ResponseWriter, r *http.Request) {
	refuse := func() { w.WriteHeader(500) }
	refuse()
	w.WriteHeader(201)
}

func byMethod(w http.ResponseWriter, r *http.Request) {
	audit.Each(w.WriteHeader)
	w.WriteHeader(201)
}

func byHeader(w http.ResponseWriter, r *http.Request) {
	audit.Each(w.Header)
	w.WriteHeader(201)
}
`);

    expect(found).toEqual({
      beside: ["201 (in doubt) when always"],
      changedBeside: ["unread status when always"],
      byLibrary: ["201 (in doubt) when always"],
      byName: ["500 when always"],
      byMethod: ["201 (in doubt) when always"],
      byHeader: ["201 when always"],
    });
  });

  it("counts for nothing, and hides nothing, in code after a break", async () => {
    const found = await sentBy(`
func dead(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case "PUT":
		http.Error(w, "no", 400)
		return
	default:
		break
		fail(w, 500)
	}
	w.WriteHeader(201)
}
`);

    expect(found).toEqual({
      dead: [
        '400 (in doubt) when r.Method == "PUT"',
        '201 (in doubt) when not r.Method == "PUT"',
      ],
    });
  });
});

describe("the first status sent", () => {
  it("is the one the response has, whatever the field or a helper says later", async () => {
    const found = await sentBy(`
func fieldAfter(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	p.w.WriteHeader(p.status)
	p.status = 500
	json.NewEncoder(p.w).Encode("ok")
}

func parameterAfter(w http.ResponseWriter, code int) {
	w.WriteHeader(code)
	code = 500
	json.NewEncoder(w).Encode("ok")
}

func passed(w http.ResponseWriter, r *http.Request) { parameterAfter(w, 202) }

func inner(w http.ResponseWriter, r *http.Request, bad bool) {
	if bad {
		fail(w, 500)
	}
}

func twoDown(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(201)
	inner(w, r, r.Method == "PUT")
}

func inCallback(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(201)
	run(func() { fail(w, 500) })
}

func run(do func()) { do() }

func threeTimes(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(202)
	w.WriteHeader(201)
	fail(w, 500)
}

func continued(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(103)
	w.WriteHeader(201)
}
`);

    expect(found).toEqual({
      fieldAfter: ["200 when always"],
      passed: ["202 when always"],
      inner: ["500 when bad"],
      twoDown: ["201 when bad", "201 when not bad"],
      inCallback: ["201 when always"],
      threeTimes: ["202 when always"],
      continued: ["201 when always"],
    });
  });

  it("is the one a deferred call was passed at the defer, unless the function sent one before it left", async () => {
    const found = await sentBy(`
func finish(w http.ResponseWriter, code int) {
	defer w.WriteHeader(code)
	code = 500
}

func deferred(w http.ResponseWriter, r *http.Request) { finish(w, 202) }

func flush(w http.ResponseWriter) {
	defer w.(http.Flusher).Flush()
	audit.Log("flushing")
}

func deferredFlush(w http.ResponseWriter, r *http.Request) {
	flush(w)
	w.WriteHeader(500)
}

func deferredBody(w http.ResponseWriter, r *http.Request) {
	defer json.NewEncoder(w).Encode("ok")
	w.WriteHeader(201)
}

func twoDeferred(w http.ResponseWriter, r *http.Request) {
	defer w.WriteHeader(500)
	defer w.WriteHeader(202)
}
`);

    expect(found).toEqual({
      deferred: ["202 when always"],
      deferredFlush: ["200 when always"],
      deferredBody: ["201 when always"],
      twoDeferred: ["202 when always"],
    });
  });

  it("is in doubt where a recovering defer may respond after another one was sent", async () => {
    const found = await sentBy(`
func rescue(w http.ResponseWriter) {
	if err := recover(); err != nil {
		http.Error(w, "failed", 500)
	}
}

func beforeAny(w http.ResponseWriter, r *http.Request) {
	defer rescue(w)
	http.Error(w, "no", 409)
}

func afterOne(w http.ResponseWriter, r *http.Request) {
	defer rescue(w)
	w.WriteHeader(201)
	audit.Log("created")
}
`);

    expect(found).toEqual({
      beforeAny: ["500 when err != nil", "409 when not err != nil"],
      afterOne: ["500 (in doubt) when err != nil", "201 when not err != nil"],
    });
  });
});

describe("a builder's status", () => {
  it("is the copy's own after a copy, and unread once something has a pointer to it", async () => {
    const found = await sentBy(`
func (p *reply) copied(code int) *reply {
	c := *p
	c.status = code
	return &c
}

func original(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	p.copied(500)
	p.send()
}

func theCopy(w http.ResponseWriter, r *http.Request) {
	to(w).copied(404).send()
}

func plain(w http.ResponseWriter, r *http.Request) {
	p := reply{w: w, status: 200}
	q := &p
	q.status = 500
	p.send()
}

func set(status *int) { *status = 500 }

func byAddress(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	set(&p.status)
	p.send()
}

func decoded(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	json.Unmarshal(audit.Load(), &p.status)
	p.send()
}

func writtenAgain(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	audit.Watch(&p.status)
	p.status = 201
	p.send()
}
`);

    expect(found).toEqual({
      original: ["200 when always"],
      theCopy: ["404 when always"],
      plain: ["500 when always"],
      byAddress: ["unread status when always"],
      decoded: ["unread status when always"],
      writtenAgain: ["unread status when always"],
    });
  });

  it("is unread where two fields swap, and through a method expression", async () => {
    const found = await sentBy(`
func swapped(w http.ResponseWriter, r *http.Request) {
	one, other := to(w), to(w)
	one.status, other.status = 201, 404
	one.status, other.status = other.status, one.status
	other.send()
}

func byExpression(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	(*reply).with(p, 500)
	p.send()
}
`);

    expect(found).toEqual({
      swapped: ["unread other.status when always"],
      byExpression: ["unread p.status when always"],
    });
  });

  it("is settled by a disjunction and by a switch once the helper has the parameter", async () => {
    const found = await sentBy(`
func clamp(w http.ResponseWriter, code int) {
	if code < 400 || code > 599 {
		code = 500
	}
	w.WriteHeader(code)
}

func low(w http.ResponseWriter, r *http.Request) { clamp(w, 200) }

func inRange(w http.ResponseWriter, r *http.Request) { clamp(w, 404) }

func mapped(w http.ResponseWriter, kind int) {
	switch kind {
	case 0:
		w.WriteHeader(500)
	case 1:
		w.WriteHeader(400)
	default:
		w.WriteHeader(404)
	}
}

func first(w http.ResponseWriter, r *http.Request) { mapped(w, 1) }

func other(w http.ResponseWriter, r *http.Request) { mapped(w, 7) }
`);

    expect(found).toEqual({
      low: ["500 when always"],
      inRange: ["404 when always"],
      first: ["400 when always"],
      other: ["404 when always"],
    });
  });

  it("is unread where a parameter is written through a pointer, by a literal, or from a list", async () => {
    const found = await sentBy(`
func fixed(w http.ResponseWriter, code int) {
	audit.Fix(&code)
	w.WriteHeader(code)
}

func byPointer(w http.ResponseWriter, r *http.Request) { fixed(w, 200) }

func inLiteral(w http.ResponseWriter, code int) {
	raise := func() { code = 500 }
	raise()
	w.WriteHeader(code)
}

func byLiteral(w http.ResponseWriter, r *http.Request) { inLiteral(w, 200) }

func lastOf(w http.ResponseWriter, code int) {
	for _, code = range []int{201, 500} {
	}
	w.WriteHeader(code)
}

func fromList(w http.ResponseWriter, r *http.Request) { lastOf(w, 200) }
`);

    expect(found).toEqual({
      byPointer: ["unread code when always"],
      byLiteral: ["unread code when always"],
      fromList: ["unread code when always"],
    });
  });
});

describe("a status in a variable", () => {
  it("is certain when it is a constant, or written once from one", async () => {
    const found = await sentBy(`
const refused = 403

func codeOf() int { return refused }

func constant(w http.ResponseWriter, r *http.Request) { w.WriteHeader(refused) }

func once(w http.ResponseWriter, r *http.Request) {
	code := refused + 6
	w.WriteHeader(code)
}

func local(w http.ResponseWriter, r *http.Request) {
	const code = refused
	w.WriteHeader(code)
}

func byHelper(w http.ResponseWriter, r *http.Request) {
	code := codeOf()
	w.WriteHeader(code)
}

func inOrder(w http.ResponseWriter, r *http.Request) {
	code := 200
	code = 404
	w.WriteHeader(code)
}
`);

    expect(found).toEqual({
      constant: ["403 when always"],
      once: ["409 when always"],
      local: ["403 when always"],
      byHelper: ["403 when always"],
      inOrder: ["404 when always"],
    });
  });

  it("is unread when a run can give it another value", async () => {
    const found = await sentBy(`
const refused = 403

var limit = 429

func init() { limit = 503 }

func codeOf(r *http.Request) int {
	if r.Method == "PUT" {
		return audit.Code()
	}
	return refused
}

func variable(w http.ResponseWriter, r *http.Request) { w.WriteHeader(limit) }

var chosen = refused

func setUp() { audit.Fill(&chosen) }

func fromConstant(w http.ResponseWriter, r *http.Request) { w.WriteHeader(chosen) }

func received(w http.ResponseWriter, r *http.Request) {
	code := 200
	select {
	case code = <-audit.Codes():
	default:
	}
	w.WriteHeader(code)
}

func inSelect(w http.ResponseWriter, r *http.Request) {
	code := 200
	select {
	case <-r.Context().Done():
		code = 503
	default:
	}
	w.WriteHeader(code)
}

func pointed(w http.ResponseWriter, r *http.Request) {
	code := refused
	set := struct{ code *int }{&code}
	*set.code = 500
	w.WriteHeader(code)
}

func byHelper(w http.ResponseWriter, r *http.Request) { w.WriteHeader(codeOf(r)) }

func fromChannel(w http.ResponseWriter, r *http.Request) { w.WriteHeader(<-audit.Codes()) }

func inList(w http.ResponseWriter, r *http.Request) { w.WriteHeader([]int{201, 500}[len(r.Method)]) }

func twoResults(w http.ResponseWriter, r *http.Request) {
	code, err := audit.Lookup()
	w.WriteHeader(code)
	audit.Log(err)
}
`);

    expect(found).toEqual({
      variable: ["unread limit when always"],
      fromConstant: ["unread chosen when always"],
      received: ["unread code when always"],
      inSelect: [
        "503 when <-r.Context().Done()",
        "200 when not <-r.Context().Done()",
      ],
      pointed: ["unread code when always"],
      byHelper: ["unread codeOf(r) when always"],
      fromChannel: ["unread <-audit.Codes() when always"],
      inList: ["unread []int{201, 500}[len(r.Method)] when always"],
      twoResults: ["unread code when always"],
    });
  });

  it("is read from another package's constant, and unread from its variable", async () => {
    const project = await packProject({
      "app/app.go": `package app

import (
	"net/http"

	"example.com/app/codes"
	. "example.com/app/shared"
)

func constant(w http.ResponseWriter, r *http.Request) { w.WriteHeader(codes.Refused) }

func variable(w http.ResponseWriter, r *http.Request) { w.WriteHeader(codes.Chosen) }

func dotted(w http.ResponseWriter, r *http.Request) { w.WriteHeader(Shared) }

func dottedVariable(w http.ResponseWriter, r *http.Request) { w.WriteHeader(Changed) }
`,
      "codes/codes.go": `package codes

const Refused = 403

var Chosen = Refused
`,
      "shared/shared.go": `package shared

const Shared = 409

var Changed = Shared
`,
    });
    const read = async (name: string) =>
      sent(
        await branchesOf(
          project,
          "app/app.go",
          `func ${name}(`,
          NET_HTTP,
          WRITER,
        ),
      );

    expect(await read("constant")).toEqual(["403 when always"]);
    expect(await read("variable")).toEqual(["unread codes.Chosen when always"]);
    expect(await read("dotted")).toEqual(["409 when always"]);
    expect(await read("dottedVariable")).toEqual([
      "unread Changed when always",
    ]);
  });

  it("is unread on a builder whose field steps down or comes from a type switch", async () => {
    const found = await sentBy(`
func steppedDown(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	p.status--
	p.send()
}

func byType(w http.ResponseWriter, r *http.Request) {
	var kept any = to(w)
	switch p := kept.(type) {
	case *reply:
		p.send()
	}
}
`);

    expect(found).toEqual({
      steppedDown: ["unread p.status when always"],
      byType: [
        "unread kept (unread) when kept is *reply",
        "unread kept (unread) when not kept is *reply",
      ],
    });
  });
});

describe("another writer", () => {
  it("keeps what it is sent to itself, whether it wraps the handler's or takes its name", async () => {
    const found = await sentBy(`
func reassigned(w http.ResponseWriter, r *http.Request) {
	w = &quiet{ResponseWriter: w}
	w.WriteHeader(500)
	w.Write([]byte("ok"))
}

func recorded(w http.ResponseWriter, r *http.Request) {
	recorder := audit.NewRecorder()
	http.Error(recorder, "no", 500)
	w.WriteHeader(201)
}
`);

    expect(found).toEqual({
      reassigned: ["500 (in doubt) when always"],
      recorded: ["201 when always"],
    });
  });

  it("may send once a name that could be any of several writers is used, and not where the name is given one", async () => {
    const found = await sentBy(`
type buffered struct{ http.ResponseWriter }

func givenOne(w http.ResponseWriter, r *http.Request) {
	p := to(w).with(404)
	var out http.ResponseWriter = &quiet{ResponseWriter: w}
	if r.Method == "PUT" {
		out = &buffered{w}
	}
	p.send()
	audit.Copy(out, r.Body)
}

func usedFirst(w http.ResponseWriter, r *http.Request) {
	p := to(w).with(404)
	var out http.ResponseWriter = &quiet{ResponseWriter: w}
	if r.Method == "PUT" {
		out = &buffered{w}
	}
	audit.Copy(out, r.Body)
	p.send()
}
`);

    expect(found).toEqual({
      givenOne: [
        '404 when r.Method == "PUT"',
        '404 when not r.Method == "PUT"',
      ],
      usedFirst: [
        'unread p.status when r.Method == "PUT"',
        'unread p.status when not r.Method == "PUT"',
      ],
    });
  });

  it("is the handler's own through a function literal that has it", async () => {
    const found = await sentBy(`
func literal(w http.ResponseWriter, r *http.Request) {
	refuse := func(code int) { http.Error(w, "no", code) }
	if r.Method == "PUT" {
		refuse(400)
		return
	}
	w.WriteHeader(201)
}
`);

    expect(found).toEqual({
      literal: ['400 when r.Method == "PUT"', '201 when not r.Method == "PUT"'],
    });
  });
});

describe("a call suss doesn't read", () => {
  it("leaves a later status in doubt, and the path unread where the connection was taken over", async () => {
    const found = await sentBy(`
func written(w http.ResponseWriter, r *http.Request) {
	audit.Copy(w, r.Body)
	http.Error(w, "no", 500)
}

func taken(w http.ResponseWriter, r *http.Request) {
	connection, _, err := w.(http.Hijacker).Hijack()
	if err != nil {
		http.Error(w, "no", 500)
		return
	}
	connection.Close()
}
`);

    expect(found).toEqual({
      written: ["500 (in doubt) when always"],
      taken: [
        "500 (in doubt) when err != nil",
        "unread w.(http.Hijacker).Hijack() (unread) when not err != nil",
      ],
    });
  });
});

describe("a helper's own tests", () => {
  it("are one condition for two paths that send the same status, or say they are left out", async () => {
    const found = await sentBy(`
func allowed(w http.ResponseWriter, r *http.Request, user string) bool {
	if r.Host == "" {
		w.WriteHeader(401)
		return false
	}
	if user == "" {
		w.WriteHeader(401)
		return false
	}
	return true
}

func show(w http.ResponseWriter, r *http.Request) {
	if !allowed(w, r, audit.User(r)) {
		return
	}
	w.WriteHeader(200)
}
`);

    expect(found).toMatchObject({
      show: [
        '401 when r.Host == "" || user == ""',
        '200 when not !allowed(w, r, audit.User(r)), not r.Host == "", not user == ""',
      ],
    });
  });

  it("are left out for a call back into a helper being read, which can send from any level", async () => {
    const found = await sentBy(`
func attempt(w http.ResponseWriter, left int, code int) {
	if left == 0 {
		http.Error(w, "no", code)
		return
	}
	if left == 1 {
		attempt(w, 0, 501)
		return
	}
	attempt(w, 1, 502)
}

func start(w http.ResponseWriter, r *http.Request) { attempt(w, 2, 500) }
`);

    expect(found).toEqual({
      start: [`501 when ${MERGED}`, `502 when ${MERGED}`],
    });
  });

  it("take a bounded time to read where every helper calls every other one", async () => {
    const all = Array.from({ length: 8 }, (_, at) => at);
    const helpers = all.map((at) => {
      const calls = all
        .filter((one) => one !== at)
        .map((one) => `	if n > ${one} { step${one}(w, n-1); return }`);
      return `func step${at}(w http.ResponseWriter, n int) {
	if n == ${at} {
		w.WriteHeader(${400 + at})
		return
	}
${calls.join("\n")}
}`;
    });
    const start = process.cpuUsage();
    const { circle = [] } = await sentBy(`
${helpers.join("\n\n")}

func circle(w http.ResponseWriter, r *http.Request) { step0(w, len(r.Method)) }
`);

    // Reading them without a limit takes minutes. CPU time doesn't grow with what else the machine is running.
    expect(process.cpuUsage(start).user).toBeLessThan(10_000_000);
    expect(circle.map((one) => one.slice(0, 3)).sort()).toEqual(
      all.map((at) => String(400 + at)),
    );
  });
});

describe("a helper called many times by one handler", () => {
  it("is read the same with and without a ledger keeping track", async () => {
    const calls = Array.from(
      { length: 20 },
      (_, at) => `	if r.ContentLength == ${at} {
		fail(w, ${400 + at})
		return
	}`,
    );
    const source = `${HEADER}
func many(w http.ResponseWriter, r *http.Request) {
${calls.join("\n")}
	w.WriteHeader(201)
}
`;
    const project = await packProject({ "app/app.go": source });
    const read = async () =>
      sent(
        await branchesOf(project, "app/app.go", "func many", NET_HTTP, WRITER),
      );
    const ledger = new DependencyLedger([project.path("app/app.go")]);
    const stop = observeDemand(project.db, ledger);
    const observed = await read();
    stop();

    expect(observed).toEqual(await read());
    expect(observed.join("\n")).not.toContain("unread");
  });
});
