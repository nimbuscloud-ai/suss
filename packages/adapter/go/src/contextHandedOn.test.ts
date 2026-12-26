/**
 * What a status is worth after the response was handed on as a
 * `context.Context`. A router's context is often both, and a handler
 * passes it to its services, which can't respond through that type.
 */

import { afterEach, describe, expect, it } from "vitest";

import { removePackProjects } from "./__fixtures__/packProject.js";
import {
  CONTEXT,
  NET_HTTP,
  ROUTER,
  sentByHandlers,
  WRITER,
} from "./__fixtures__/responseUnits.js";

import type { RawParameter } from "@suss/extractor";
import type { GoResponsePatterns } from "./terminals.js";

afterEach(removePackProjects);

const HEADER = `package app

import (
	"context"
	"net/http"
	std "context"

	"example.com/app/data"
	"example.com/driver"
	"example.com/web"
)

type request = context.Context
type wrapped context.Context

type sender interface {
	context.Context
	JSON(code int, body any)
}

type reader interface{ Read(ctx std.Context) string }

type store interface {
	reader
	Create(ctx context.Context, id string) string
	Unnamed(context.Context) string
	Aliased(ctx request) string
	AliasedElsewhere(ctx data.Ctx) string
	Renamed(ctx wrapped) string
	Nested() reader
	Pick(id string) (reader, error)
	Both() (client driver.Client, one reader)
	Trace(ctx context.Context, name string) (context.Context, func())
	Any(ctx any) string
	Each(ctx context.Context, run func()) error
	InTx(ctx context.Context, run func(ctx context.Context) error) error
	Sender(ctx sender) string
	Several(ids string, all ...any) string
}

type list[T any] interface{ All(ctx context.Context) []T }

type loader func(ctx context.Context) string

type server struct {
	store  store
	list   list[string]
	data   data.Store
	load   func(ctx context.Context) string
	named  loader
	client driver.Client
}

var s *server
`;

const DATA = `package data

import "context"

type base = context.Context
type Ctx = base

type Store interface{ Find(ctx context.Context) string }
`;

const sentBy = (
  source: string,
  patterns: GoResponsePatterns = ROUTER,
  parameters: readonly RawParameter[] = CONTEXT,
) =>
  sentByHandlers(
    { "app/app.go": `${HEADER}${source}`, "data/data.go": DATA },
    "app/app.go",
    patterns,
    parameters,
  );

/** A handler for each call, which responds with 201 after it. */
function handlersThat(calls: Readonly<Record<string, string>>): string {
  return Object.entries(calls)
    .map(
      ([name, call]) => `
func ${name}(c *web.Context) {
	${call}
	c.JSON(201, nil)
}
`,
    )
    .join("");
}

const CERTAIN = ["201 when always"];
const DOUBTFUL = ["201 (in doubt) when always"];

describe("a function suss can't read", () => {
  it("can't respond through a parameter declared as a context", async () => {
    const found = await sentBy(`
type promoted struct{ store }

func current() store { return s.store }
${handlersThat({
  method: 's.store.Create(c, "a")',
  embedded: "s.store.Read(c)",
  unnamed: "s.store.Unnamed(c)",
  aliased: "s.store.Aliased(c)",
  aliasedElsewhere: "s.store.AliasedElsewhere(c)",
  renamed: "s.store.Renamed(c)",
  generic: "s.list.All(c)",
  otherPackage: "s.data.Find(c)",
  field: "s.load(c)",
  namedField: "s.named(c)",
  local: 'one := s.store; one.Create(c, "a")',
  promotedMethod: 'var p promoted; p.Create(c, "a")',
  variable: "var run func(context.Context) string = s.load; run(c)",
  asserted: 's.client.(store).Create(c, "a")',
  ofResult: 'current().Create(c, "a")',
  ofMethodResult: "s.store.Nested().Read(c)",
  ofNamedResult: 'one, err := s.store.Pick("a"); web.Log(err); one.Read(c)',
  ofLaterResult: "_, one := s.store.Both(); one.Read(c)",
  ofDeclaredResult: 'var one, _ = s.store.Pick("a"); one.Read(c)',
  ofFunctionResult: "one := current(); one.Read(c)",
  inGoroutine: 'go s.store.Create(c, "a")',
})}`);

    expect(Object.keys(found)).toHaveLength(21);
    expect(found).toEqual(
      Object.fromEntries(Object.keys(found).map((name) => [name, CERTAIN])),
    );
  });

  it("may respond where its parameter is another type, or one suss doesn't know", async () => {
    const found = await sentBy(
      handlersThat({
        any: "s.store.Any(c)",
        sends: "s.store.Sender(c)",
        listed: 's.store.Several("a", c)',
        library: 'driver.Put(c, "a")',
        libraryMethod: 's.client.Put(c, "a")',
        ofLibraryResult: "one, _ := driver.Open(); one.Read(c)",
        ofOtherResult: "client, _ := s.store.Both(); client.Read(c)",
        methodExpression: 'store.Create(s.store, c, "a")',
        inGoroutine: "go s.store.Any(c)",
        withLiteral: "s.store.Each(c, func() { c.JSON(400, nil) })",
      }),
    );

    expect(Object.keys(found)).toHaveLength(10);
    expect(found).toEqual(
      Object.fromEntries(Object.keys(found).map((name) => [name, DOUBTFUL])),
    );
  });

  it("can only run a function literal it is handed", async () => {
    const quiet = handlersThat({
      library: 'driver.Run(func() { s.store.Create(c, "a") })',
      returnsError: 'driver.Do("a", func() error { return save(c) })',
      inVariable: 'work := func() { s.store.Create(c, "a") }; driver.Run(work)',
      converted: 'driver.Run(driver.Work(func() { s.store.Create(c, "a") }))',
      besideContext: 's.store.Each(c, func() { s.store.Create(c, "a") })',
      passedContext:
        's.store.InTx(c, func(ctx context.Context) error { s.store.Create(ctx, "a"); return save(c) })',
      inGoroutine: 'go driver.Run(func() { s.store.Create(c, "a") })',
    });
    const loud = handlersThat({
      sends: "driver.Run(func() { c.JSON(400, nil) })",
      givesBack: "driver.Run(func() any { return c })",
      stores: "driver.Run(func() { kept = c })",
      sendsOn: 'driver.Run(func() { driver.Put(c, "a") })',
      turnsBack:
        "s.store.InTx(c, func(ctx context.Context) error { ctx.(*web.Context).JSON(400, nil); return nil })",
      besideResponse: 'driver.Put(c, func() { s.store.Create(c, "a") })',
      inStruct: "driver.Run(driver.Options{Work: func() { c.JSON(400, nil) }})",
      inList: "driver.Run([]func(){func() { c.JSON(400, nil) }})",
      inOneOfTwo:
        "work := func() { c.Err() }; work = func() { c.JSON(400, nil) }; driver.Run(work)",
    });
    const found = await sentBy(`
var kept context.Context

func save(ctx context.Context) error { return ctx.Err() }
${quiet}${loud}`);

    expect(found).toEqual({
      library: CERTAIN,
      returnsError: CERTAIN,
      inVariable: CERTAIN,
      converted: CERTAIN,
      besideContext: CERTAIN,
      passedContext: CERTAIN,
      inGoroutine: CERTAIN,
      sends: DOUBTFUL,
      givesBack: DOUBTFUL,
      stores: DOUBTFUL,
      sendsOn: DOUBTFUL,
      turnsBack: DOUBTFUL,
      besideResponse: DOUBTFUL,
      inStruct: DOUBTFUL,
      inList: DOUBTFUL,
      inOneOfTwo: DOUBTFUL,
    });
  });

  it("may give the same context back", async () => {
    const found = await sentBy(`
func passedOn(c *web.Context) {
	ctx, end := s.store.Trace(c, "a")
	defer end()
	s.store.Create(ctx, "a")
	c.JSON(201, nil)
}

func responded(c *web.Context) {
	ctx, _ := s.store.Trace(c, "a")
	if back, ok := ctx.(*web.Context); ok {
		back.JSON(400, nil)
		return
	}
	c.JSON(201, nil)
}

func toLibrary(c *web.Context) {
	ctx, _ := s.store.Trace(c, "a")
	driver.Put(ctx, "a")
	c.JSON(201, nil)
}
`);

    expect(found).toEqual({
      passedOn: CERTAIN,
      responded: ["400 when ok", "201 when not ok"],
      toLibrary: DOUBTFUL,
    });
  });
});

describe("a library outside the router's own, when the pack says whose type the context is", () => {
  const OF_WEB: GoResponsePatterns = {
    ...ROUTER,
    contextRole: { role: "context", knownTo: ["web"] },
  };

  const LIBRARY = `
var shared = driver.New()

func open() driver.Client { return driver.New() }
`;

  it("can't respond through it", async () => {
    const found = await sentBy(
      `${LIBRARY}${handlersThat({
        library: 'driver.Put(c, "a")',
        inParens: '(driver.Put)(c, "a")',
        ofField: 's.client.Put(c, "a")',
        ofVariable: 'shared.Put(c, "a")',
        ofResult: 'open().Put(c, "a")',
        ofLibraryResult: "driver.New().Read(c)",
        ofLocal: 'one := driver.New(); one.Put(c, "a")',
        ofFirstResult: 'one, err := driver.Open(); _ = err; one.Put(c, "a")',
        ofLiteral: 'one := &driver.Pool{}; one.Put(c, "a")',
        ofNew: 'one := new(driver.Pool); one.Put(c, "a")',
        ofDeclared: 'var one *driver.Pool; one.Put(c, "a")',
        ofChain:
          'one := driver.New(); one = one.Named("b").Quiet(); one.Put(c, "a")',
        ofEither:
          'one := driver.New(); if s.client != nil { one = driver.Other() }; one.Put(c, "a")',
      })}`,
      OF_WEB,
    );

    expect(Object.keys(found)).toHaveLength(13);
    expect(found).toEqual(
      Object.fromEntries(Object.keys(found).map((name) => [name, CERTAIN])),
    );
  });

  it("may respond when it's an add-on of the library, or suss can't tell which package it's from", async () => {
    const found = await sentBy(
      `
func pick(id string) driver.Client { if id == "" { return nil }; return kept }

var kept = elsewhere
${handlersThat({
  itself: "web.Abort(c)",
  itsOwnType: "web.New().Abort(c)",
  itsContext: "c.Copy().Send(c)",
  undeclared: 'elsewhere.Put(c, "a")',
  ofUndeclared: 'kept.Put(c, "a")',
  ofIndex: 'clients["a"].Put(c, "a")',
  ofTwoPackages:
    'one := driver.New(); if s.client != nil { one = web.New() }; one.Put(c, "a")',
  setFromItself: 'one := driver.New(); one = wrap(one); one.Put(c, "a")',
  inList: 'driver.Put([]any{c}, "a")',
})}`,
      OF_WEB,
    );

    expect(Object.keys(found)).toHaveLength(9);
    expect(found).toEqual(
      Object.fromEntries(Object.keys(found).map((name) => [name, DOUBTFUL])),
    );
  });
});

describe("a function suss can read", () => {
  it("can't respond when it only passes the context on as one", async () => {
    const found = await sentBy(`
func save(ctx context.Context, id string) string {
	if ctx.Err() != nil {
		return ""
	}
	return s.store.Create(ctx, id)
}

func saveAll(ctx context.Context) { save(ctx, "a"); save(ctx, "b") }

func saveIn(one store, ctx context.Context) { one.Create(ctx, "a") }
${handlersThat({
  direct: 'save(c, "a")',
  nested: "saveAll(c)",
  toOneFromLibrary: "saveIn(driver.Open(), c)",
})}`);

    expect(found).toEqual({
      direct: CERTAIN,
      nested: CERTAIN,
      toOneFromLibrary: CERTAIN,
    });
  });

  it("may respond when it turns the context back into what it was", async () => {
    const found = await sentBy(`
func assert(ctx context.Context) {
	if c, ok := ctx.(*web.Context); ok {
		c.JSON(400, nil)
	}
}

func switchOn(ctx context.Context) {
	switch one := ctx.(type) {
	case *web.Context:
		one.JSON(400, nil)
	}
}

func note(one any) { one.(*web.Context).JSON(400, nil) }

func asAny(ctx context.Context) { note(ctx) }

func toLibrary(ctx context.Context) { driver.Put(ctx, "a") }

func toAny(ctx context.Context) { s.store.Any(ctx) }

func keep(ctx context.Context) { kept = ctx }

var kept context.Context
${handlersThat({
  asserted: "assert(c)",
  switched: "switchOn(c)",
  passedAsAny: "asAny(c)",
  passedToLibrary: "toLibrary(c)",
  passedToAny: "toAny(c)",
  stored: "keep(c)",
})}`);

    expect(found).toEqual({
      asserted: ["400 when ok", "201 when not ok"],
      switched: DOUBTFUL,
      passedAsAny: ["400 when always"],
      passedToLibrary: DOUBTFUL,
      passedToAny: DOUBTFUL,
      stored: DOUBTFUL,
    });
  });

  it("is read in every implementation an interface's method has", async () => {
    const implementations = (second: string) => `
type saver interface{ Save(ctx context.Context) }

type disk struct{}

func (d *disk) Save(ctx context.Context) { s.store.Create(ctx, "a") }

type memory struct{}

func (m *memory) Save(ctx context.Context) { ${second} }

func through(c *web.Context) {
	var v saver = &disk{}
	if c.Query("fast") {
		v = &memory{}
	}
	v.Save(c)
	c.JSON(201, nil)
}
`;
    const alone = await sentBy(implementations("ctx.Done()"));
    const back = await sentBy(
      implementations("ctx.(*web.Context).JSON(400, nil)"),
    );
    const written = await sentBy(implementations("ctx.(*page).title = id"));

    expect({ alone, back, written }).toEqual({
      alone: { through: CERTAIN },
      back: { through: DOUBTFUL },
      written: { through: DOUBTFUL },
    });
  });
});

describe("a method suss can't find for a service", () => {
  const SERVICES = `
type saver interface {
	Save(ctx context.Context)
	Load(ctx context.Context)
	Find(ctx context.Context)
	Close(ctx context.Context)
}

type loud struct{}

func (l *loud) Save(ctx context.Context) { (ctx).(*web.Context).JSON(400, nil) }

func (l *loud) Load(ctx context.Context) {
	switch one := ctx.(type) {
	case *web.Context:
		one.JSON(400, nil)
	}
}

func (l *loud) Find(ctx context.Context) { respond(ctx) }

func respond(ctx context.Context) { ctx.(*web.Context).JSON(400, nil) }

func (l *loud) Close(ctx context.Context) { ctx.Done() }

type quiet struct{}

func (q *quiet) Save(ctx context.Context) { ctx.Done() }

type savers interface{ Pick(id string) (saver, error) }

type registry struct{ found map[string]saver }

func (r *registry) Pick(id string) (saver, bool) {
	one, ok := r.found[id]
	return one, ok
}

type app struct {
	saves  saver
	savers savers
	known  *registry
}

type router struct{ app *app }

func start(fast bool) *router {
	if fast {
		return &router{app: &app{saves: &loud{}}}
	}
	return &router{app: &app{saves: &quiet{}}}
}
`;

  it("may respond when a method of the run with its name turns its context back", async () => {
    const found = await sentBy(`${SERVICES}
func (a *app) asserts(c *web.Context) {
	a.saves.Save(c)
	c.JSON(201, nil)
}

func (a *app) switches(c *web.Context) {
	a.saves.Load(c)
	c.JSON(201, nil)
}

func (r *router) nested(c *web.Context) {
	r.app.saves.Save(c)
	c.JSON(201, nil)
}

func (a *app) picked(c *web.Context) {
	one, _ := a.savers.Pick("a")
	one.Save(c)
	c.JSON(201, nil)
}

func (a *app) fromMap(c *web.Context) {
	one, _ := a.known.Pick("a")
	one.Save(c)
	c.JSON(201, nil)
}
`);

    expect(found).toEqual({
      asserts: DOUBTFUL,
      switches: DOUBTFUL,
      nested: DOUBTFUL,
      picked: DOUBTFUL,
      fromMap: DOUBTFUL,
    });
  });

  // Following the functions too would doubt many statuses that are right. Reading the method itself needs the types a field can have.
  it.fails("may respond when that method leaves it to a function", async () => {
    const found = await sentBy(`${SERVICES}
func (a *app) throughFunction(c *web.Context) {
	a.saves.Find(c)
	c.JSON(201, nil)
}
`);

    expect(found).toEqual({ throughFunction: DOUBTFUL });
  });

  it("can't respond when none does", async () => {
    const found = await sentBy(`${SERVICES}
type page struct{ value any }

// A page's Close turns back something other than a context it was passed.
func (p *page) Close(value any) { p.value.(*web.Context).JSON(400, value) }

func (a *app) closes(c *web.Context) {
	a.saves.Close(c)
	c.JSON(201, nil)
}

func (a *app) asksContext(c *web.Context) {
	ctx := context.WithValue(context.Background(), "a", 1)
	a.saves.Save(ctx)
	c.JSON(201, nil)
}
`);

    expect(found).toEqual({ closes: CERTAIN, asksContext: CERTAIN });
  });
});

describe("any writer that is also a context", () => {
  it("is handed on the same way", async () => {
    const found = await sentBy(
      `
type both interface {
	http.ResponseWriter
	context.Context
}

type page struct {
	*web.Context
	title string
}

func written(w both, r *http.Request) {
	s.store.Create(w, "a")
	w.WriteHeader(201)
}

func toLibrary(w both, r *http.Request) {
	driver.Put(w, "a")
	w.WriteHeader(201)
}
`,
      NET_HTTP,
      WRITER,
    );
    const embedded = await sentBy(`
type page struct {
	*web.Context
	title string
}

func inStruct(c *web.Context) {
	p := &page{Context: c, title: "a"}
	s.store.Create(p, "a")
	c.JSON(201, nil)
}

func wait(ctx context.Context) {
	<-ctx.Done()
	if ctx.Err() == nil {
		s.store.Create(ctx, "a")
	}
}

func inStructRead(c *web.Context) {
	p := &page{Context: c, title: "a"}
	wait(p)
	c.JSON(201, nil)
}

func (p *page) fail() { p.JSON(400, nil) }

func inStructSent(c *web.Context) {
	p := &page{Context: c, title: "a"}
	p.fail()
	c.JSON(201, nil)
}
`);

    expect({ ...found, ...embedded }).toEqual({
      written: CERTAIN,
      toLibrary: DOUBTFUL,
      inStruct: CERTAIN,
      inStructRead: CERTAIN,
      inStructSent: DOUBTFUL,
    });
  });
});
