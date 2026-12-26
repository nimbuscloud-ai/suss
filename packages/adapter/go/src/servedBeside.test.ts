import { afterAll, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { goRouteUnits } from "./discovery.js";

import type { ServedBesideEntry } from "@suss/behavioral-ir";
import type { GoRoutePack } from "./discovery.js";

afterAll(removePackProjects);

/** A made-up library shaped like gin and chi together: groups, mounts, a fallback and static directories. */
const WEB: GoRoutePack = {
  name: "made-up-web",
  protocol: "http",
  routes: [
    {
      table: {
        roots: { kinds: { New: 0 }, children: { in: "receiver" }, in: "file" },
        from: ["example.com/web"],
        joins: "merged",
        loops: [],
        roles: {
          Group: {
            role: "scopes",
            path: [{ at: 0 }],
            noValue: "unreadable",
            children: { in: "receiver" },
          },
          Mount: {
            role: "mount",
            table: [{ at: 1 }],
            at: [{ at: 0 }],
            prefix: "inFront",
          },
          GET: {
            role: "serves",
            methods: ["GET"],
            path: [{ at: 0 }],
            handler: { value: [{ last: true }] },
          },
        },
      },
      pathSyntax: "colons",
    },
  ],
  servedBeside: {
    fallbacks: ["NoRoute"],
    statics: { Static: { at: 0 } },
  },
};

function said(entries: readonly ServedBesideEntry[]): string[] {
  return entries.map(
    (entry) =>
      `${entry.by} ${entry.path ?? "anything"} ${entry.written ?? ""}:${entry.line}`,
  );
}

describe("what a library serves beside its routes", () => {
  it("lists a fallback as serving anything, a static directory on the root under its prefix, and one under a group as anything", async () => {
    const at = await packProject({
      "main.go": `package main

import "example.com/web"

func ping(c *web.Context) {}

func main() {
	r := web.New()
	r.GET("/ping", ping)
	r.Static("/assets", "./public")
	api := r.Group("/api")
	api.Static("/docs", "./docs")
	r.NoRoute(ping)
}
`,
    });
    const { servedBeside } = goRouteUnits(at.files(), [WEB], at.db);

    expect(said(servedBeside.get("made-up-web") ?? [])).toEqual([
      "static /assets/* r.Static:10",
      "unread anything api.Static:12",
      "unread anything r.NoRoute:13",
    ]);
  });

  it("lists a mount of something the table can't read as serving every path under where it is mounted", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"example.com/other"
	"example.com/web"
)

func ping(c *web.Context) {}

func main() {
	r := web.New()
	r.GET("/ping", ping)
	r.Mount("/legacy", other.Handler())
}
`,
    });
    const { servedBeside } = goRouteUnits(at.files(), [WEB], at.db);

    expect(
      (servedBeside.get("made-up-web") ?? []).map(
        (entry) => `${entry.by} ${entry.path ?? "anything"}`,
      ),
    ).toEqual(["mount /legacy/*"]);
  });

  /** A ServeMux, which a router of the library above is mounted on. */
  const MUX: GoRoutePack = {
    name: "made-up-mux",
    protocol: "http",
    routes: [
      {
        table: {
          roots: {
            kinds: { NewServeMux: 0 },
            children: { in: "receiver" },
            in: "file",
          },
          from: ["net/http"],
          joins: "asWritten",
          loops: [],
          roles: {
            Handle: {
              role: "serves",
              methods: { inPath: { unstated: ["*"] } },
              path: [{ at: 0 }],
              handler: { value: [{ at: 1 }] },
            },
          },
        },
        pathSyntax: "serveMux",
        stripsPrefix: {
          importedFrom: ["net/http"],
          named: ["StripPrefix"],
          prefix: { at: 0 },
          handler: { at: 1 },
        },
      },
    ],
  };

  async function besideMounted(mounts: string): Promise<string[]> {
    const at = await packProject({
      "main.go": `package main

import (
	"net/http"
	"os"

	"example.com/other"
	"example.com/web"
)

func ping(c *web.Context) {}

func main() {
	sub := web.New()
	sub.GET("/sub", ping)
	r := web.New()
	r.GET("/api/ping", ping)
	r.Static("/api/files", "./files")
	r.Static("/pages", "./pages")
	r.Group("/g").Static("/docs", "./docs")
	r.NoRoute(ping)
	r.Mount("/legacy", other.Handler())
	r.Mount("/s", sub)
	sub.NoRoute(ping)
	mux := http.NewServeMux()
	_ = os.Getenv
	${mounts}
}
`,
    });
    const { servedBeside } = goRouteUnits(at.files(), [WEB, MUX], at.db);
    return (servedBeside.get("made-up-web") ?? []).map(
      ({ by, path = "anything", methods, written }) =>
        [by, path, written, ...(methods ?? [])].join(" "),
    );
  }

  it("lists what a mounted router serves at each place its routes are served", async () => {
    const entries = await besideMounted(
      `mux.Handle("/v1/", http.StripPrefix("/v1", r))
	mux.Handle("GET /v2/", http.StripPrefix("/v2", r))`,
    );

    expect(entries).toEqual([
      "mount /v1/legacy/* Mount",
      "mount /v2/legacy/* Mount GET",
      "static /v1/api/files/* r.Static GET HEAD",
      "static /v2/api/files/* r.Static GET",
      "static /v1/pages/* r.Static GET HEAD",
      "static /v2/pages/* r.Static GET",
      'static /v1/* r.Group("/g").Static GET HEAD',
      'static /v2/* r.Group("/g").Static GET',
      "mount /v1/* r.NoRoute",
      "mount /v2/* r.NoRoute GET",
      "mount /v1/* sub.NoRoute",
      "mount /v2/* sub.NoRoute GET",
    ]);
  });

  it("leaves out what a mount with no prefix taken off doesn't reach, and keeps the rest under the mount's path", async () => {
    expect(await besideMounted('mux.Handle("/api/", r)')).toEqual([
      "static /api/files/* r.Static GET HEAD",
      'static /api/* r.Group("/g").Static GET HEAD',
      "mount /api/* r.NoRoute",
      "mount /api/* sub.NoRoute",
    ]);
  });

  it("lists everything as serving any path behind a prefix that doesn't read or on the default mux", async () => {
    const anything = [
      "unread anything Mount",
      "unread anything r.Static",
      "unread anything r.Static",
      'unread anything r.Group("/g").Static',
      "unread anything r.NoRoute",
      "unread anything sub.NoRoute",
    ];

    expect(
      await besideMounted(
        'mux.Handle("/", http.StripPrefix(os.Getenv("BASE"), r))',
      ),
    ).toEqual(anything);
    expect(
      await besideMounted('http.Handle("/x/", http.StripPrefix("/x", r))'),
    ).toEqual(anything);
  });

  const DECLARED: GoRoutePack = {
    ...WEB,
    servedBeside: {
      fallbacks: ["NotFound", "MethodNotAllowed", "NoRoute", "NoMethod"],
      statics: {
        Static: { at: 0 },
        StaticFile: { at: 0, exact: true },
        StaticFS: { at: 0 },
        StaticFileFS: { at: 0, exact: true },
      },
    },
  };

  it("lists every method the pack declares when it is called on a router, however the router got there", async () => {
    const at = await packProject({
      "main.go": `package main

import "example.com/web"

type Server struct{ r *web.Engine }

func ping(c *web.Context) {}

func late(r *web.Engine) {
	r.NotFound(ping)
}

func (s *Server) more() {
	s.r.MethodNotAllowed(ping)
}

func main() {
	r := web.New()
	r.GET("/ping", ping)
	r.NoRoute(ping)
	r.NoMethod(ping)
	r.Static("/a", "./a")
	r.StaticFile("/b", "./b")
	r.StaticFS("/c", nil)
	r.StaticFileFS("/d", "d", nil)
	late(r)
}
`,
    });
    const { servedBeside } = goRouteUnits(at.files(), [DECLARED], at.db);
    const written = (servedBeside.get("made-up-web") ?? []).map(
      (entry) => `${entry.by} ${entry.path ?? "anything"} ${entry.written}`,
    );

    expect(written.sort()).toEqual([
      "static /a/* r.Static",
      "static /b r.StaticFile",
      "static /c/* r.StaticFS",
      "static /d r.StaticFileFS",
      "unread anything r.NoMethod",
      "unread anything r.NoRoute",
      "unread anything r.NotFound",
      "unread anything s.r.MethodNotAllowed",
    ]);
  });

  it("leaves out a call of the same name on a package, a project type or another library's type, and any in test code", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"net/http"

	"example.com/other"
	"example.com/web"
)

type page struct{}

func (p *page) NotFound(c *web.Context) {}

func (p *page) Static(path string, dir string) {}

func ping(c *web.Context) {}

func missing(w http.ResponseWriter, r *http.Request, o *other.Thing) {
	http.NotFound(w, r)
	o.NoRoute(w)
	p := &page{}
	p.NotFound(nil)
	p.Static("/x", "./x")
}

func main() {
	r := web.New()
	r.GET("/ping", ping)
}
`,
      "main_test.go": `package main

import (
	"testing"

	"example.com/web"
)

func TestPing(t *testing.T) {
	r := web.New()
	r.NoRoute(ping)
}
`,
      "testdata/server.go": `package testdata

import "example.com/web"

func Serve() {
	r := web.New()
	r.Static("/all", "./all")
}
`,
    });
    const { servedBeside } = goRouteUnits(at.files(), [DECLARED], at.db);

    expect(servedBeside.get("made-up-web")).toEqual([]);
  });

  it("states an empty list for a pack that looked and found nothing beside its routes", async () => {
    const at = await packProject({
      "main.go": `package main

import "example.com/web"

func ping(c *web.Context) {}

func main() {
	r := web.New()
	r.GET("/ping", ping)
}
`,
    });
    const { servedBeside } = goRouteUnits(at.files(), [WEB], at.db);

    expect(servedBeside.get("made-up-web")).toEqual([]);
  });
});
