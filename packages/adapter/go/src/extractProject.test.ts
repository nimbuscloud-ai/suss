import { afterEach, describe, expect, it, vi } from "vitest";

import { goFixture } from "./__fixtures__/goProject.js";
import { NET_HTTP } from "./__fixtures__/responseUnits.js";
import { MUX, ROUTE_PACKS } from "./__fixtures__/routePacks.js";
import { GO_MOD } from "./__fixtures__/shownReach.js";
import { extractGoProject } from "./extractProject.js";
import { discoverGoProject, withoutTestFiles } from "./project.js";
import { goResponseBranches } from "./responses.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";
import type { ExtractionReport } from "@suss/extractor";
import type { GoFixture } from "./__fixtures__/goProject.js";
import type {
  ExtractGoOptions,
  ExtractGoResult,
  GoProjectPack,
} from "./extractProject.js";

vi.mock("./responses.js", async (original) => {
  const actual = await original<typeof import("./responses.js")>();
  return {
    ...actual,
    goResponseBranches: vi.fn(actual.goResponseBranches),
  };
});

const written: GoFixture[] = [];

afterEach(() => {
  for (const fixture of written.splice(0)) {
    fixture.remove();
  }
});

const SERVE_MUX: GoProjectPack = { ...MUX, ...NET_HTTP };

/** Reads a project the test writes, with a go.mod for `example.com/app`. */
async function extracted(
  files: Record<string, string>,
  options: Partial<ExtractGoOptions> = {},
): Promise<ExtractGoResult> {
  const fixture = await goFixture({ "go.mod": GO_MOD, ...files });
  written.push(fixture);
  return extractGoProject({
    project: discoverGoProject(fixture.root),
    packs: [SERVE_MUX],
    ...options,
  });
}

function idsOf(summaries: readonly BehavioralSummary[]): string[] {
  return summaries.map(({ kind, identity }) => `${kind} ${identity.id}`).sort();
}

function summaryOf(
  { summaries }: ExtractGoResult,
  id: string,
): BehavioralSummary {
  const found = summaries.find(({ identity }) => identity.id === id);
  if (found === undefined) {
    throw new Error(`no ${id} among ${idsOf(summaries).join(", ")}`);
  }
  return found;
}

/** What a summary's paths end in: the status of a response, and the kind of anything else. */
function endingsOf({ transitions }: BehavioralSummary): string[] {
  return transitions.map(({ output }) => {
    if (output.type !== "response") {
      return output.type;
    }
    const { statusCode } = output;
    return statusCode?.type === "literal" ? String(statusCode.value) : "unread";
  });
}

function effectsOf({ transitions }: BehavioralSummary): Effect[] {
  return transitions.flatMap(({ effects }) => effects);
}

const STORE = `package store

import "errors"

type Order struct {
	ID string \`json:"id"\`
}

type Store interface{ FindOrder(id string) (*Order, error) }

type Memory struct{ url string }

func New(url string) Store { return &Memory{url: url} }

func (m *Memory) FindOrder(id string) (*Order, error) {
	if id == "" {
		return nil, errors.New("no id")
	}
	return &Order{ID: id}, nil
}

func unused() {}
`;

const MAIN = `package main

import (
	"encoding/json"
	"net/http"
	"os"

	"example.com/app/store"
)

type Server struct{ store store.Store }

func (s *Server) getOrder(w http.ResponseWriter, r *http.Request) {
	order, err := s.store.FindOrder(r.PathValue("id"))
	if err != nil {
		http.Error(w, "missing", http.StatusNotFound)
		return
	}
	json.NewEncoder(w).Encode(order)
}

func main() {
	s := &Server{store: store.New(os.Getenv("DATABASE_URL"))}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /orders/{id}", s.getOrder)
	http.ListenAndServe(":8080", mux)
}
`;

const APP = { "main.go": MAIN, "store/store.go": STORE };

describe("extractGoProject", () => {
  it("gives a summary to each route, to main and to every function they reach", async () => {
    const { summaries } = await extracted(APP);

    expect(idsOf(summaries)).toEqual([
      "handler main.go::Server.getOrder",
      "library main.go::main",
      "library store/store.go::Memory.FindOrder",
      "library store/store.go::New",
    ]);
  });

  it("binds a route to its method and path, and lists the statuses its paths send", async () => {
    const run = await extracted(APP);
    const route = summaryOf(run, "main.go::Server.getOrder");

    expect(route.identity.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/orders/{id}",
    });
    expect(endingsOf(route)).toEqual(["404", "200"]);
  });

  it("adds what middleware responds with to the route it runs around, and leaves out the path that hands the request on", async () => {
    const run = await extracted({
      ...APP,
      "main.go": MAIN.replace(
        'mux.HandleFunc("GET /orders/{id}", s.getOrder)',
        'mux.Handle("GET /orders/{id}", auth(http.HandlerFunc(s.getOrder)))',
      ),
      "auth.go": `package main

import "net/http"

func auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "" {
			http.Error(w, "no token", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}
`,
    });
    const middleware = run.summaries.filter(
      ({ kind }) => kind === "middleware",
    );

    expect(middleware.map(endingsOf)).toEqual([["401", "delegate"]]);
    expect(middleware.map(({ confidence }) => confidence.level)).toEqual([
      "high",
    ]);
    expect(endingsOf(summaryOf(run, "main.go::Server.getOrder"))).toEqual([
      "401",
      "404",
      "200",
    ]);
  });

  it.each([
    [
      "that Use registers",
      `r := chi.NewRouter()
	if os.Getenv("PRIVATE") != "" {
		r.Use(auth)
	}
	r.Get("/orders", list)
	http.ListenAndServe(":8080", r)`,
      "only some ways to this route call r.Use(...)",
    ],
    [
      "around the handler",
      `mux := http.NewServeMux()
	var h http.Handler = http.HandlerFunc(list)
	if os.Getenv("PRIVATE") != "" {
		h = auth(h)
	}
	mux.Handle("GET /orders", h)
	http.ListenAndServe(":8080", mux)`,
      "only some ways to this route run auth",
    ],
    [
      "around the router",
      `mux := http.NewServeMux()
	mux.HandleFunc("GET /orders", list)
	var h http.Handler = mux
	if os.Getenv("PRIVATE") != "" {
		h = auth(mux)
	}
	http.ListenAndServe(":8080", h)`,
      "only some ways to this route run auth",
    ],
  ])(
    "adds what middleware %s under an if responds with, in doubt and with the reason",
    async (_, body, reason) => {
      const library = body.includes("chi.") ? '\n\t"example.com/chi"' : "";
      const run = await extracted(
        {
          "main.go": `package main

import (
	"net/http"
	"os"
${library}
)

func auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "" {
			http.Error(w, "no token", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func list(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusNoContent)
}

func main() {
	${body}
}
`,
        },
        { packs: ROUTE_PACKS.chi.map((pack) => ({ ...pack, ...NET_HTTP })) },
      );
      const route = summaryOf(run, "main.go::list");

      expect(endingsOf(route)).toEqual(["401", "204"]);
      expect(
        route.transitions.map(({ confidence }) => confidence?.reason),
      ).toEqual([reason, undefined]);
    },
  );

  it("links a call to the summary of the function it runs, also through an interface with one type behind it", async () => {
    const run = await extracted(APP);
    const callsOf = (id: string) =>
      new Map(
        effectsOf(summaryOf(run, id)).flatMap((effect) =>
          effect.type === "invocation" ? [[effect.callee, effect.summary]] : [],
        ),
      );

    expect(callsOf("main.go::main").get("store.New")).toBe(
      "store/store.go::New",
    );
    expect(callsOf("main.go::Server.getOrder").get("s.store.FindOrder")).toBe(
      "store/store.go::Memory.FindOrder",
    );
  });

  it("reads the environment variables a function reads, without a pack for them", async () => {
    const run = await extracted(APP);
    const reads = effectsOf(summaryOf(run, "main.go::main")).flatMap(
      (effect) => (effect.type === "interaction" ? [effect.interaction] : []),
    );

    expect(reads).toEqual([
      expect.objectContaining({ class: "config-read", name: "DATABASE_URL" }),
    ]);
  });

  it("gives a route whose handler comes from a library a summary that announces it", async () => {
    const { summaries } = await extracted({
      "main.go": `package main

import (
	"net/http"

	"example.com/status"
)

func main() {
	mux := http.NewServeMux()
	mux.Handle("GET /status", status.Handler())
	http.ListenAndServe(":8080", mux)
}
`,
    });
    const route = summaries.find(({ kind }) => kind === "handler");

    expect(route?.identity.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/status",
    });
    expect(route?.transitions).toEqual([]);
  });

  it("marks a route that only a test registers as test code, and leaves it out with the test files", async () => {
    const files = {
      ...APP,
      "main_test.go": `package main

import (
	"net/http"
	"testing"
)

func ping(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) }

func TestPing(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /ping", ping)
}
`,
    };
    const fixture = await goFixture({ "go.mod": GO_MOD, ...files });
    written.push(fixture);
    const project = discoverGoProject(fixture.root);
    const all = await extractGoProject({ project, packs: [SERVE_MUX] });
    const production = await extractGoProject({
      project: withoutTestFiles(project),
      packs: [SERVE_MUX],
    });

    expect(summaryOf(all, "main_test.go::ping").location.inTests).toBe(true);
    expect(
      summaryOf(all, "main.go::Server.getOrder").location.inTests,
    ).toBeUndefined();
    expect(idsOf(production.summaries)).toEqual(
      idsOf((await extracted(APP)).summaries),
    );
  });

  it("leaves a gap where it can't follow a call, unless the run asks for none", async () => {
    const files = {
      "main.go": `package main

type command struct{ run func() }

func main() {
	for _, one := range []command{{run: load}} {
		one.run()
	}
}

func load() {}
`,
    };
    const noted = await extracted(files);
    const silent = await extracted(files, { gapHandling: "silent" });

    expect(
      summaryOf(noted, "main.go::main").gaps.map(({ callee }) => callee),
    ).toEqual(["one.run"]);
    expect(summaryOf(silent, "main.go::main").gaps).toEqual([]);
  });

  it("lists a file it can't read, and reads the rest", async () => {
    const run = await extracted({ ...APP, "store/empty.go": "// draft\n" });

    expect(run.unreadFiles.map(({ reason }) => reason)).toEqual([
      "the file has no package clause",
    ]);
    expect(run.summaries).toHaveLength(4);
  });

  it("reads every handler with the pack itself, by which the reads of helpers are kept", async () => {
    const read = vi.mocked(goResponseBranches);
    read.mockClear();
    await extracted({
      ...APP,
      "health.go": `package main

import "net/http"

func init() {
	http.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(204)
	})
}
`,
    });

    expect(read).toHaveBeenCalledTimes(2);
    for (const [, { patterns }] of read.mock.calls) {
      expect(patterns).toBe(SERVE_MUX);
    }
  });

  it("reports what each pack found and how long each step took", async () => {
    const reports: ExtractionReport[] = [];
    const steps: string[] = [];
    await extracted(APP, {
      onExtractionReport: (report) => reports.push(report),
      onTiming: ({ phases }) => steps.push(...phases.map(({ label }) => label)),
    });

    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      filesWalked: 2,
      summaries: 4,
      emptyStage: null,
      packs: [
        { pack: "mux", version: null, discovers: true, unitsDiscovered: 1 },
      ],
    });
    expect(steps.sort()).toEqual(["discover", "parse", "summarize"]);
  });
});
