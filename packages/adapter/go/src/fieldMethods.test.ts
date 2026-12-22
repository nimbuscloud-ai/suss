/**
 * What a status is worth after a method was called on a field of the
 * builder that has it. Such a method can change that field, and it gets
 * to the others only when it has the builder, or a pointer to it.
 */

import { afterEach, describe, expect, it } from "vitest";

import { removePackProjects } from "./__fixtures__/packProject.js";
import { sentByHandlers } from "./__fixtures__/responseUnits.js";

afterEach(removePackProjects);

const HEADER = `package app

import (
	"net/http"

	"example.com/audit"
)

type hooks struct{ of *reply }

func (h *hooks) fail() { h.of.status = 500 }

type reply struct {
	w       http.ResponseWriter
	status  int
	failure *audit.Failure
	headers http.Header
	clock   audit.Clock
	hooks   *hooks
}

func to(w http.ResponseWriter) *reply { return &reply{w: w, status: 200} }

func (p *reply) with(code int) *reply {
	p.status = code
	return p
}

func (p *reply) header(name, value string) *reply {
	p.headers.Set(name, value)
	return p
}

func (p *reply) firstHeader(name, value string) *reply {
	if p.headers == nil {
		p.headers = http.Header{}
	}
	p.headers.Set(name, value)
	return p
}

func (p *reply) allHeaders(headers http.Header) *reply {
	p.headers = headers
	return p
}

func (p *reply) send() { p.w.WriteHeader(p.status) }

type counted struct{ code int }

func (c *counted) count(code int) { c.code = code }

type counting struct {
	counted
	w      http.ResponseWriter
	status int
}

func (c *counting) send() { c.w.WriteHeader(c.status) }

type tagged struct {
	http.Header
	w      http.ResponseWriter
	status int
}

func (t *tagged) send() { t.w.WriteHeader(t.status) }
`;

const sentBy = (source: string) =>
  sentByHandlers({ "app/app.go": `${HEADER}${source}` }, "app/app.go");

describe("a method called on a builder's field", () => {
  it("leaves the other fields as they are, in the handler and in the builder's methods", async () => {
    const found = await sentBy(`
func inHandler(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	p.headers.Set("a", "b")
	p.clock.Tick()
	p.with(400).send()
}

func chained(w http.ResponseWriter, r *http.Request) {
	to(w).header("a", "b").with(400).header("c", "d").send()
}

func madeWhenFirstUsed(w http.ResponseWriter, r *http.Request) {
	to(w).firstHeader("a", "b").with(400).firstHeader("c", "d").send()
}

func writtenAfter(w http.ResponseWriter, r *http.Request) {
	to(w).header("a", "b").allHeaders(http.Header{}).with(400).send()
}

func onEmbedded(w http.ResponseWriter, r *http.Request) {
	t := &tagged{w: w, status: 400}
	t.Header.Set("a", "b")
	t.send()
}

func onEmbeddedOfTheRun(w http.ResponseWriter, r *http.Request) {
	c := &counting{w: w, status: 400}
	c.count(500)
	c.counted.count(500)
	c.send()
}
`);

    expect(found).toEqual({
      inHandler: ["400 when always"],
      chained: ["400 when always"],
      madeWhenFirstUsed: ["400 when always"],
      writtenAfter: ["400 when always"],
      onEmbedded: ["400 when always"],
      onEmbeddedOfTheRun: ["400 when always"],
    });
  });

  it("may change any of them once the field has a pointer to the builder", async () => {
    const found = await sentBy(`
func pointedBack(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	p.hooks = &hooks{of: p}
	p.with(400)
	p.hooks.fail()
	p.send()
}

func pointedBackByLibrary(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	p.clock = audit.NewClock(p)
	p.with(400)
	p.clock.Tick()
	p.send()
}

func followed(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	h := &hooks{of: p}
	h.fail()
	p.send()
}
`);

    expect(found).toEqual({
      pointedBack: ["400 (in doubt) when always"],
      pointedBackByLibrary: ["400 (in doubt) when always"],
      followed: ["500 when always"],
    });
  });
});

describe("a pointer to a builder's field", () => {
  it("puts in doubt what a function reads back after it wrote that field", async () => {
    const found = await sentBy(`
func (p *reply) sendWith(code int) {
	p.status = code
	p.w.WriteHeader(p.status)
}

func (p *reply) sendWithBelow(code int) {
	p.with(code)
	p.send()
}

func (p *reply) sendFailed() {
	if p.failure != nil {
		p.w.WriteHeader(500)
		return
	}
	p.w.WriteHeader(201)
}

func (p *reply) sendUnlessFailed() {
	p.failure = nil
	p.sendFailed()
}

func direct(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	go audit.Watch(&p.status)
	p.sendWith(400)
}

func below(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	go audit.Watch(&p.status)
	p.sendWithBelow(400)
}

func (p *reply) copied(code int) *reply {
	p.status = code
	c := *p
	return &c
}

func copy(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	go audit.Watch(&p.status)
	p.copied(400).send()
}

func inLiteral(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	go audit.Watch(&p.status)
	func() {
		p.status = 400
		p.send()
	}()
}

func tested(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	go audit.Watch(&p.failure)
	p.sendUnlessFailed()
}

func another(w http.ResponseWriter, r *http.Request) {
	p := to(w)
	go audit.Watch(&p.failure)
	p.sendWithBelow(400)
}
`);

    expect(found).toEqual({
      direct: ["400 (in doubt) when always"],
      below: ["400 (in doubt) when always"],
      copy: ["400 (in doubt) when always"],
      inLiteral: ["400 (in doubt) when always"],
      tested: ["201 (in doubt) when always"],
      another: ["400 when always"],
    });
  });
});
