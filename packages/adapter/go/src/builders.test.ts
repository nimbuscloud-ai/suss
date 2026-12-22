import { afterEach, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import {
  branchesOf,
  NET_HTTP,
  sent,
  WRITER,
} from "./__fixtures__/responseUnits.js";

import type { RawBranch } from "@suss/extractor";

afterEach(removePackProjects);

/** The condition a branch gets where its other ones don't say all of when it is taken. */
const MERGED =
  "unmodeled control flow (several paths of a function were made into one)";

/** A builder kept in a package of its own, as most are. */
const RESPONSE = `package response

import (
	"encoding/json"
	"net/http"
)

type Builder struct {
	w      http.ResponseWriter
	status int
	body   any
}

func New(w http.ResponseWriter) *Builder {
	return &Builder{w: w, status: http.StatusOK}
}

func (b *Builder) WithStatus(code int) *Builder {
	b.status = code
	return b
}

func (b *Builder) WithBody(body any) *Builder {
	b.body = body
	return b
}

func (b *Builder) Write() {
	b.w.WriteHeader(b.status)
	json.NewEncoder(b.w).Encode(b.body)
}

func (b *Builder) WithCaching(match bool, send func(*Builder)) {
	if match {
		b.status = http.StatusNotModified
		b.Write()
		return
	}
	send(b)
}
`;

const HEADER = `package app

import (
	"net/http"

	"example.com/app/response"
)

`;

type Handlers = (handler: string) => Promise<RawBranch[]>;

/** The handlers of one file, each read by name. */
async function handlersIn(
  source: string,
  header: string = HEADER,
): Promise<Handlers> {
  const project = await packProject({
    "response/response.go": RESPONSE,
    "app/app.go": `${header}${source}`,
  });
  return (handler) =>
    branchesOf(project, "app/app.go", `func ${handler}(`, NET_HTTP, WRITER);
}

describe("a builder that keeps the writer and sends later", () => {
  it("sends the status and body each path gave it, down a chain, in a variable, or written in a field", async () => {
    const handlers = await handlersIn(`
type Order struct {
	ID string \`json:"id"\`
}

func remove(w http.ResponseWriter, r *http.Request) {
	if r.Method != "DELETE" {
		response.New(w).WithStatus(http.StatusMethodNotAllowed).Write()
		return
	}
	response.New(w).WithStatus(http.StatusNoContent).Write()
}

func show(w http.ResponseWriter, r *http.Request) {
	b := response.New(w)
	if r.Method == "POST" {
		b.WithStatus(http.StatusCreated)
	}
	b.WithBody(Order{ID: "1"}).Write()
}

func reassigned(w http.ResponseWriter, r *http.Request) {
	b := response.New(w)
	b = b.WithBody("ok")
	if r.Method == "PUT" {
		b = b.WithStatus(http.StatusAccepted)
	}
	b.Write()
}

type direct struct {
	w    http.ResponseWriter
	code int
}

func (d *direct) send() { d.w.WriteHeader(d.code) }

func fields(w http.ResponseWriter, r *http.Request) {
	d := &direct{w: w}
	d.code = 200
	if r.Method == "PUT" {
		d.code = 202
	}
	d.send()
}
`);
    const shown = await handlers("show");

    expect(sent(await handlers("remove"))).toEqual([
      '405 when r.Method != "DELETE"',
      '204 when not r.Method != "DELETE"',
    ]);
    expect(sent(shown)).toEqual([
      '201 when r.Method == "POST"',
      '200 when not r.Method == "POST"',
    ]);
    expect(shown[0]?.terminal.body?.shape).toMatchObject({
      type: "record",
      properties: { id: { type: "literal", value: "1" } },
    });
    expect(sent(await handlers("reassigned"))).toEqual([
      '202 when r.Method == "PUT"',
      '200 when not r.Method == "PUT"',
    ]);
    expect(sent(await handlers("fields"))).toEqual([
      '202 when r.Method == "PUT"',
      '200 when not r.Method == "PUT"',
    ]);
  });

  it("settles a method's test of its own field from what the field had at the call", async () => {
    const handlers = await handlersIn(`
type reply struct {
	w      http.ResponseWriter
	status int
	quiet  bool
	err    *problem
}

type problem struct{}

func (p *reply) send() {
	if p.status == 0 {
		p.status = http.StatusOK
	}
	p.w.WriteHeader(p.status)
}

func (p *reply) sendUnless() {
	if (!p.quiet) {
		p.w.WriteHeader(202)
		return
	}
	p.w.WriteHeader(204)
}

func (p *reply) sendAbove() {
	if p.status > 399 {
		p.w.WriteHeader(p.status)
		return
	}
	p.w.WriteHeader(200)
}

func above(w http.ResponseWriter, r *http.Request) {
	(&reply{w: w, status: 404}).sendAbove()
}

func (p *reply) sendInRange() {
	if p.status == 0 || p.status > 599 {
		p.w.WriteHeader(500)
		return
	}
	p.w.WriteHeader(p.status)
}

func outside(w http.ResponseWriter, r *http.Request) {
	(&reply{w: w, status: 404}).sendInRange()
}

func (p *reply) finish() {
	if p.err != nil {
		p.w.WriteHeader(500)
		return
	}
	p.w.WriteHeader(200)
}

func defaulted(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w}
	p.send()
}

func chosen(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 418}
	p.send()
}

func loud(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w}
	p.sendUnless()
}

func quiet(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, quiet: true}
	p.sendUnless()
}

func fine(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, err: nil}
	p.finish()
}

func failed(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, err: &problem{}}
	p.finish()
}

func either(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, err: check(r)}
	p.finish()
}

func check(r *http.Request) *problem { return nil }

func passed(w http.ResponseWriter, r *http.Request) {
	finishNow(&reply{w: w, err: &problem{}})
}

func finishNow(p *reply) { p.finish() }
`);

    expect(sent(await handlers("defaulted"))).toEqual(["200 when always"]);
    expect(sent(await handlers("chosen"))).toEqual(["418 when always"]);
    expect(sent(await handlers("loud"))).toEqual(["202 when always"]);
    expect(sent(await handlers("quiet"))).toEqual(["204 when always"]);
    expect(sent(await handlers("above"))).toEqual(["404 when always"]);
    expect(sent(await handlers("outside"))).toEqual(["404 when always"]);
    expect(sent(await handlers("fine"))).toEqual(["200 when always"]);
    expect(sent(await handlers("failed"))).toEqual(["500 when always"]);
    expect(sent(await handlers("either"))).toEqual([
      "500 when p.err != nil",
      "200 when not p.err != nil",
    ]);
    expect(sent(await handlers("passed"))).toEqual(["500 when always"]);
  });

  it("keeps a test of a field the method may have written before it", async () => {
    const handlers = await handlersIn(`
type retrier struct {
	w     http.ResponseWriter
	tries int
}

func (t *retrier) bump() { t.tries = attempt() }

func attempt() int { return 1 }

func (t *retrier) afterWrite() {
	t.tries = attempt()
	if t.tries == 0 {
		t.w.WriteHeader(503)
		return
	}
	t.w.WriteHeader(200)
}

func (t *retrier) afterCall() {
	t.bump()
	if t.tries == 0 {
		t.w.WriteHeader(503)
		return
	}
	t.w.WriteHeader(200)
}

func (t *retrier) inLoop() {
	for i := 0; i < 3; i++ {
		if t.tries == 0 {
			t.w.WriteHeader(503)
			return
		}
	}
	t.w.WriteHeader(200)
}

func written(w http.ResponseWriter, r *http.Request) {
	t := &retrier{w: w}
	t.afterWrite()
}

func called(w http.ResponseWriter, r *http.Request) {
	t := &retrier{w: w}
	t.afterCall()
}

func looped(w http.ResponseWriter, r *http.Request) {
	t := &retrier{w: w}
	t.inLoop()
}
`);
    const both = (lines: string[]) => lines.map((line) => line.slice(0, 3));

    expect(both(sent(await handlers("written")))).toEqual(["503", "200"]);
    expect(both(sent(await handlers("called")))).toEqual(["503", "200"]);
    expect(both(sent(await handlers("looped")))).toEqual(["503", "200"]);
  });

  it("copies a builder a method takes by value, and shares one it takes a pointer to", async () => {
    const handlers = await handlersIn(`
type reply struct {
	w      http.ResponseWriter
	status int
}

func (p reply) with(code int) reply {
	p.status = code
	return p
}

func (p reply) send() { p.w.WriteHeader(p.status) }

func setByValue(p reply)    { p.status = 500 }
func setByPointer(p *reply) { p.status = 409 }

func chained(w http.ResponseWriter, r *http.Request) {
	reply{w: w, status: 200}.with(404).send()
}

func reassigned(w http.ResponseWriter, r *http.Request) {
	p := reply{w: w, status: 200}
	p = p.with(404)
	p = p.with(405)
	p.send()
}

func dropped(w http.ResponseWriter, r *http.Request) {
	p := reply{w: w, status: 200}
	p.with(404)
	setByValue(p)
	p.send()
}

func copied(w http.ResponseWriter, r *http.Request) {
	p := reply{w: w, status: 200}
	q := p
	q.status = 201
	p.send()
}

func shared(w http.ResponseWriter, r *http.Request) {
	p := reply{w: w, status: 200}
	setByPointer(&p)
	p.send()
}
`);

    expect(sent(await handlers("chained"))).toEqual(["404 when always"]);
    expect(sent(await handlers("reassigned"))).toEqual(["405 when always"]);
    expect(sent(await handlers("dropped"))).toEqual(["200 when always"]);
    expect(sent(await handlers("copied"))).toEqual(["200 when always"]);
    expect(sent(await handlers("shared"))).toEqual(["409 when always"]);
  });

  it("reads a callback the builder is passed to, a method on an embedded builder, and one builder kept in another", async () => {
    const handlers = await handlersIn(`
func cached(w http.ResponseWriter, r *http.Request) {
	response.New(w).WithCaching(r.Method == "HEAD", func(b *response.Builder) {
		b.WithStatus(http.StatusAccepted).Write()
	})
}

type page struct {
	*response.Builder
	title string
}

func titled(w http.ResponseWriter, r *http.Request) {
	p := page{Builder: response.New(w), title: "home"}
	p.WithStatus(http.StatusTeapot)
	p.Write()
}

type base struct {
	w      http.ResponseWriter
	status int
}

func (b *base) send() { b.w.WriteHeader(b.status) }

type logger struct{ prefix string }

func (l logger) log(line string) {}

type article struct {
	logger
	*base
}

func promoted(w http.ResponseWriter, r *http.Request) {
	a := &article{base: &base{w: w}}
	a.log("start")
	a.status = http.StatusGone
	a.send()
}

type outer struct {
	inner *response.Builder
}

func nested(w http.ResponseWriter, r *http.Request) {
	o := &outer{inner: response.New(w)}
	o.fail()
}

func (o *outer) fail() {
	o.inner.WithStatus(http.StatusBadGateway).Write()
}
`);

    expect(sent(await handlers("cached"))).toEqual([
      "304 when match",
      "202 when not match",
    ]);
    expect(sent(await handlers("titled"))).toEqual(["418 when always"]);
    expect(sent(await handlers("promoted"))).toEqual(["410 when always"]);
    expect(sent(await handlers("nested"))).toEqual(["502 when always"]);
  });

  it("reads a builder however it is declared", async () => {
    const handlers = await handlersIn(`
type reply struct {
	w      http.ResponseWriter
	status int
}

func (p *reply) send() { p.w.WriteHeader(p.status) }

func positional(w http.ResponseWriter, r *http.Request) {
	(&(reply{w, 201})).send()
}

func newed(w http.ResponseWriter, r *http.Request) {
	p := new(reply)
	p.w = w
	p.status = 202
	p.send()
}

func declared(w http.ResponseWriter, r *http.Request) {
	var p reply
	p.w = w
	p.send()
}

func literal(w http.ResponseWriter, r *http.Request) {
	p := reply{status: 203}
	p.w = w
	p.send()
}

func open(w http.ResponseWriter) (*reply, error) {
	return &reply{w: w, status: 206}, nil
}

func opened(w http.ResponseWriter, r *http.Request) {
	p, err := open(w)
	if err != nil {
		http.Error(w, "no", 500)
		return
	}
	p.send()
}

func find(w http.ResponseWriter, ok bool) *reply {
	if !ok {
		return nil
	}
	return wrapped(w)
}

func wrapped(w http.ResponseWriter) *reply { return &reply{w: w, status: 207} }

func found(w http.ResponseWriter, r *http.Request) {
	p := find(w, true)
	if p == nil {
		http.Error(w, "no", 404)
		return
	}
	p.send()
}
`);

    expect(sent(await handlers("positional"))).toEqual(["201 when always"]);
    expect(sent(await handlers("newed"))).toEqual(["202 when always"]);
    expect(sent(await handlers("literal"))).toEqual(["203 when always"]);
    expect(sent(await handlers("opened"))).toEqual([
      "500 when err != nil",
      "206 when not err != nil",
    ]);
    expect(sent(await handlers("declared"))).toEqual([
      "unread p.status when always",
    ]);
    expect(sent(await handlers("found"))).toEqual([
      "404 when p == nil",
      "207 when not p == nil",
    ]);
  });

  it("sends once for a header and a body written by two methods", async () => {
    const handlers = await handlersIn(
      `
type reply struct {
	w      http.ResponseWriter
	status int
	body   any
}

func (p *reply) send() {
	p.header()
	p.content()
}

func (p *reply) header() { p.w.WriteHeader(p.status) }

func (p *reply) content() {
	if p.body == nil {
		return
	}
	json.NewEncoder(p.w).Encode(p.body)
}

func empty(w http.ResponseWriter, r *http.Request) {
	(&reply{w: w, status: 204}).send()
}

func full(w http.ResponseWriter, r *http.Request) {
	(&reply{w: w, status: 201, body: struct{}{}}).send()
}
`,
      `package app

import (
	"encoding/json"
	"net/http"
)
`,
    );

    expect(sent(await handlers("empty"))).toEqual(["204 when always"]);
    expect(sent(await handlers("full"))).toEqual(["201 when always"]);
  });
});

describe("a builder whose function calls itself", () => {
  it("lists the inner call's response once, and never as the outer one's status", async () => {
    const handlers = await handlersIn(`
type reply struct {
	w      http.ResponseWriter
	r      *http.Request
	status int
}

func open(w http.ResponseWriter, r *http.Request) *reply {
	return &reply{w: w, r: r, status: 200}
}

func (p *reply) with(code int) *reply {
	p.status = code
	return p
}

func (p *reply) send() {
	if p.r.Header.Get("Accept") == "" {
		refuse(p.w, p.r)
		return
	}
	p.w.WriteHeader(p.status)
}

func refuse(w http.ResponseWriter, r *http.Request) {
	open(w, r).with(http.StatusNotAcceptable).send()
}

func missing(w http.ResponseWriter, r *http.Request) {
	open(w, r).with(http.StatusNotFound).send()
}

func (p *reply) forever() { p.forever() }

func endless(w http.ResponseWriter, r *http.Request) {
	open(w, r).forever()
}

func (p *reply) retry(left int) {
	if left == 0 {
		http.Error(p.w, "gave up", http.StatusServiceUnavailable)
		return
	}
	if left == 1 {
		render(p.w)
		return
	}
	p.status = left
	p.retry(left - 1)
}

func render(w http.ResponseWriter) { outside.Render(w) }

func retried(w http.ResponseWriter, r *http.Request) {
	open(w, r).retry(3)
}

func shift(w http.ResponseWriter, ok bool, a, b, c, d int) {
	if ok {
		http.Error(w, "no", a)
		return
	}
	shift(w, check(b), b, c, d, 500)
}

func check(code int) bool { return code > 0 }

func shifted(w http.ResponseWriter, r *http.Request) {
	shift(w, false, 400, 401, 402, 403)
}

func shiftFar(w http.ResponseWriter, ok bool, a, b, c, d, e, f, g, h, i int) {
	if ok {
		http.Error(w, "no", a)
		return
	}
	shiftFar(w, check(b), b, c, d, e, f, g, h, i, 500)
}

func shiftedFar(w http.ResponseWriter, r *http.Request) {
	shiftFar(w, false, 400, 401, 402, 403, 404, 405, 406, 407, 408)
}
`);

    expect(sent(await handlers("missing"))).toEqual([
      `406 when p.r.Header.Get("Accept") == "", ${MERGED}`,
      '404 when not p.r.Header.Get("Accept") == ""',
    ]);
    expect(sent(await handlers("endless"))).toEqual([
      "unread open(w, r).forever() (unread) when always",
    ]);
    expect(sent(await handlers("retried"))).toEqual([
      `503 when ${MERGED}`,
      `unread open(w, r).retry(3) (unread) when ${MERGED}`,
    ]);
    // Each round finds one status more, and suss stops before it has all of the longer list.
    expect(sent(await handlers("shifted"))).toEqual(
      [500, 403, 402, 401].map((status) => `${status} when ${MERGED}`),
    );
    expect(sent(await handlers("shiftedFar"))).toEqual([
      expect.stringMatching(/^unread shiftFar\(.*\(unread\) when always$/),
    ]);
  });
});

describe("a status suss can't settle on a builder", () => {
  it("is left as the expression, where the field got a value worked out at run time or two paths left different ones", async () => {
    const handlers = await handlersIn(`
type reply struct {
	w      http.ResponseWriter
	status int
}

func (p *reply) send() { p.w.WriteHeader(p.status) }

func (p *reply) pick(ok bool) {
	if ok {
		p.status = 201
	} else {
		p.status = 500
	}
}

func (p *reply) same(ok bool) {
	if ok {
		p.status = 409
	} else {
		p.status = 409
	}
}

func added(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 200}
	p.status += 4
	p.send()
}

func picked(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 200}
	p.pick(r.Method == "PUT")
	p.send()
}

func agreed(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 200}
	p.same(r.Method == "PUT")
	p.send()
}

func kept(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 200}
	before := p.status
	p.status = 500
	w.WriteHeader(before)
}

func asked(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: codeOf(r)}
	p.send()
}

func codeOf(r *http.Request) int { return len(r.Method) }

func maybe(w http.ResponseWriter, r *http.Request) {
	var p *reply = nil
	if r.Method == "PUT" {
		p = &reply{w: w, status: 201}
	}
	p.send()
}
`);
    const settled = async (handler: string) =>
      (await handlers(handler)).map(
        ({ terminal }) => terminal.statusCode?.type,
      );

    expect(await settled("added")).toEqual(["dynamic"]);
    expect(await settled("picked")).toEqual(["dynamic"]);
    expect(sent(await handlers("agreed"))).toEqual(["409 when always"]);
    expect(await settled("kept")).toEqual(["dynamic"]);
    expect(await settled("asked")).toEqual(["dynamic"]);
    expect(sent(await handlers("maybe"))).toEqual([
      '201 when r.Method == "PUT"',
      'unread p.status when not r.Method == "PUT"',
    ]);
  });

  it("is left as the expression from a loop that changes the field on, and settled again by a later write", async () => {
    const handlers = await handlersIn(`
type reply struct {
	w      http.ResponseWriter
	status int
}

func (p *reply) with(code int) *reply {
	p.status = code
	return p
}

func (p *reply) send() { p.w.WriteHeader(p.status) }

func through(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 200}
	for _, code := range codes() {
		p = p.with(code)
	}
	p.send()
}

func codes() []int { return nil }

func copying(w http.ResponseWriter, r *http.Request) {
	p := reply{w: w, status: 200}
	q := reply{w: w, status: 500}
	for range codes() {
		p = q
	}
	p.send()
}

func again(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 200}
	for _, code := range codes() {
		p.status = code
		if code == 409 {
			p.status = 409
			p.send()
			return
		}
	}
	p.status = 204
	p.send()
}

func untouched(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 200}
	for range codes() {
		w.Header().Add("X-Code", "one")
	}
	p.send()
}

func (p *reply) sendAgain() {
again:
	p.status++
	if p.status < 300 {
		goto again
	}
	p.w.WriteHeader(p.status)
	http.Error(p.w, "no", p.status)
}

func jumping(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 200}
	p.sendAgain()
}
`);
    const jumping = (await handlers("jumping")).map(
      ({ terminal }) => terminal.statusCode?.type,
    );

    expect(jumping).toEqual(["dynamic"]);
    expect(sent(await handlers("through"))).toEqual([
      "unread p.with(code) when always",
    ]);
    expect(sent(await handlers("copying"))).toEqual([
      "unread p.status when always",
    ]);
    expect(
      (await handlers("again")).map(({ terminal }) => terminal.statusCode),
    ).toEqual([
      { type: "literal", value: 409 },
      { type: "literal", value: 204 },
    ]);
    expect(sent(await handlers("untouched"))).toEqual(["200 when always"]);
  });

  it("is unread where the builder goes somewhere suss doesn't follow", async () => {
    const handlers = await handlersIn(`
type reply struct {
	w      http.ResponseWriter
	status int
	next   *reply
}

type embedding struct {
	reply
}

var current *reply

func (p *reply) send() { p.w.WriteHeader(p.status) }

func replies(all ...*reply) { all[0].send() }

func wrap(p *reply) *reply { return p }

func deferred(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 200}
	defer p.send()
	p.status = 500
}

func global(w http.ResponseWriter, r *http.Request) {
	current = &reply{w: w, status: 200}
	flush()
}

func flush() {}

func inMap(w http.ResponseWriter, r *http.Request) {
	byName := map[string]*reply{"a": {w: w}}
	byName["a"].send()
}

func inList(w http.ResponseWriter, r *http.Request) {
	list := []*reply{&reply{w: w, status: 200}}
	list[0].send()
}

func byValue(w http.ResponseWriter, r *http.Request) {
	e := embedding{reply: reply{w: w, status: 200}}
	e.send()
}

func variadic(w http.ResponseWriter, r *http.Request) {
	replies(&reply{w: w, status: 200})
}

func either(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 200}
	if r.Method == "PUT" {
		p = &reply{w: w, status: 201}
	}
	p.send()
}

func pointed(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 200}
	*p = reply{w: w, status: 500}
	p.send()
}

func asValue(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 200}
	f := p.send
	f()
}

func open(w http.ResponseWriter) (p *reply, err error) {
	p = &reply{w: w, status: 200}
	return
}

func bareReturn(w http.ResponseWriter, r *http.Request) {
	p, _ := open(w)
	p.send()
}

func untyped(w http.ResponseWriter, r *http.Request) {
	p := outside.Make()
	p.w = w
	p.send()
}

func openWith(w http.ResponseWriter, done func()) *reply {
	done()
	return &reply{w: w, status: 200}
}

func circular(w http.ResponseWriter, r *http.Request) {
	var p *reply
	p = openWith(w, func() { p.send() })
	p.send()
}

func swapped(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 200}
	p = p.other(w)
	p.send()
}

func (p *reply) other(w http.ResponseWriter) *reply {
	return &reply{w: w, status: 500, next: p}
}

func (p *reply) with(code int) *reply {
	p.status = code
	return p
}

func tangled(w http.ResponseWriter, r *http.Request) {
	p := &reply{w: w, status: 200}
	q := p
	for i := 0; i < 3; i++ {
		p = q.with(201)
		q = p.with(202)
	}
	q.send()
}

func sentAway(w http.ResponseWriter, r *http.Request) {
	queue := make(chan *reply, 1)
	queue <- &reply{w: w, status: 200}
}
`);
    const unsettled = async (handler: string) =>
      (await handlers(handler)).every(
        ({ terminal }) =>
          terminal.statusCode?.type !== "literal" ||
          terminal.statusDoubt !== undefined,
      );

    for (const handler of [
      "deferred",
      "global",
      "inMap",
      "inList",
      "byValue",
      "variadic",
      "either",
      "pointed",
      "asValue",
      "untyped",
      "circular",
      "swapped",
      "tangled",
      "sentAway",
    ]) {
      expect(`${handler} ${await unsettled(handler)}`).toBe(`${handler} true`);
      expect((await handlers(handler)).length).toBeGreaterThan(0);
    }

    // A named result is a variable of the helper, which suss follows to a bare return.
    expect(sent(await handlers("bareReturn"))).toEqual(["200 when always"]);
  });
});

describe("a builder method with more paths than suss follows", () => {
  it("is read with the paths that come out the same made into one", async () => {
    const checks = Array.from(
      { length: 17 },
      (_, at) => `	if r.ContentLength == ${at} {
		p.w.WriteHeader(p.status)
		return
	}`,
    ).join("\n");
    const handlers = await handlersIn(`
type reply struct {
	w      http.ResponseWriter
	status int
}

func (p *reply) send(r *http.Request) {
${checks}
	http.Error(p.w, "too long", http.StatusRequestEntityTooLarge)
}

func save(w http.ResponseWriter, r *http.Request) {
	(&reply{w: w, status: 201}).send(r)
}
`);
    const noMatch = Array.from(
      { length: 17 },
      (_, at) => `not r.ContentLength == ${at}`,
    );

    expect(sent(await handlers("save"))).toEqual([
      `413 when ${noMatch.join(", ")}`,
      `201 when ${MERGED}`,
    ]);
  });
});
