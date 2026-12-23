import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  copySource,
  frameworkProblems,
  pathFits,
  readFrameworkApp,
  routesNotCalled,
  routesOutOfStep,
} from "./frameworkApps.js";
import { removeRunDirectory, runDirectory } from "./suss.js";

import type { FrameworkApp, FrameworkBug } from "./frameworkApps.js";
import type { FindingRow, RouteRow } from "./rows.js";

const WIDGET: RouteRow = {
  kind: "route",
  method: "GET",
  path: "/widgets/{}",
  statuses: [200, 404],
};

const DEAD_BRANCH: FindingRow = {
  kind: "finding",
  from: "client",
  finding: "deadConsumerBranch",
  boundary: "GET /widgets/{}",
  severity: "warning",
  unit: "loadWidget",
  statuses: [404],
};

const NO_404: FrameworkBug = {
  row: { kind: "route", path: "/widgets/{}" },
  removes: { statuses: [404] },
  bug: "The 404 isn't read.",
};

function app(bugs: FrameworkBug[] = []): FrameworkApp {
  return {
    name: "widgets",
    version: "1",
    dir: "/nowhere/widgets",
    config: {
      lang: "typescript",
      packs: [],
      install: "npm",
      start: [],
      packages: ["widgets"],
      versions: ["1"],
    },
    requests: [{ route: "GET /widgets/{}", url: "/widgets/7" }],
    responses: {
      packages: { widgets: "1.0.0" },
      routes: [{ method: "GET", path: "/widgets/{}", statuses: [200, 404] }],
    },
    bugs,
  };
}

describe("frameworkProblems", () => {
  it("passes an app that reads the way its framework responds", () => {
    expect(frameworkProblems(app(), "route", [WIDGET])).toEqual([]);
    expect(frameworkProblems(app(), "finding", [WIDGET])).toEqual([]);
  });

  it("reports a status the framework never sent", () => {
    const rows = [{ ...WIDGET, statuses: [200, 404, 500] }];

    expect(frameworkProblems(app(), "route", rows)).toEqual([
      "differs  route GET /widgets/{}: statuses is [ 200, 404, 500 ], expected [ 200, 404 ]",
    ]);
  });

  it("reports a route under a wrong path as missing and extra", () => {
    const rows = [{ ...WIDGET, path: "//widgets/{}" }];

    expect(frameworkProblems(app(), "route", rows)).toEqual([
      'missing  route GET /widgets/{}: { "method": "GET", "path": "/widgets/{}", "statuses": [ 200, 404 ] }',
      'extra    route GET //widgets/{}: { "method": "GET", "path": "//widgets/{}", "statuses": [ 200, 404 ] }',
    ]);
  });

  it("passes a listed bug, and says to take it out once it is fixed", () => {
    const listed = app([NO_404]);
    const wrong = [{ ...WIDGET, statuses: [200] }];

    expect(frameworkProblems(listed, "route", wrong)).toEqual([]);
    expect(frameworkProblems(listed, "route", [WIDGET])).toEqual([
      "differs  route GET /widgets/{}: statuses is [ 200, 404 ], expected [ 200 ]",
      "bugs.json lists this bug, and suss now reads the app as if it were fixed: The 404 isn't read. Take the entry out, or limit it to the versions that still have the bug.",
    ]);
  });

  it("reports an entry whose row is not there", () => {
    const listed = app([{ ...NO_404, row: { kind: "route", path: "/gone" } }]);

    expect(frameworkProblems(listed, "route", [WIDGET])).toEqual([
      'An entry in bugs.json changes nothing, because its row is not in responses/1.json or already reads that way: { "removes": { "statuses": [ 404 ] }, "row": { "kind": "route", "path": "/gone" } }',
    ]);
  });

  it("reports a finding on the client until bugs.json lists it", () => {
    const other: FindingRow = { ...DEAD_BRANCH, unit: "showWidget" };
    const listed = app([{ extra: DEAD_BRANCH, bug: "The 404 isn't read." }]);

    expect(frameworkProblems(listed, "finding", [DEAD_BRANCH])).toEqual([]);
    expect(frameworkProblems(listed, "finding", [DEAD_BRANCH, other])).toEqual([
      'extra    finding deadConsumerBranch on GET /widgets/{} from the client in showWidget about status 404: { "boundary": "GET /widgets/{}", "finding": "deadConsumerBranch", "from": "client", "severity": "warning", "statuses": [ 404 ], "unit": "showWidget" }',
    ]);
  });
});

describe("an app with two versions", () => {
  let dir = "";

  const write = (file: string, text: string) => {
    const full = path.join(dir, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  };

  beforeAll(() => {
    dir = runDirectory(path.join(os.tmpdir(), "suss-conformance"), "versions");
    const both = { route: "GET /a", url: "/a" };
    const newer = { route: "GET /b", url: "/b", versions: ["2"] };
    const older = { ...NO_404, versions: ["1"] };
    write("app.json", JSON.stringify({ versions: ["1", "2"] }));
    write("requests.json", JSON.stringify({ requests: [both, newer] }));
    write("bugs.json", JSON.stringify({ bugs: [older] }));
    write("responses/2.json", JSON.stringify({ packages: {}, routes: [1] }));
    write("app/manifest", "2");
    write("app/server", "shared");
    write("app-1/manifest", "1");
  });

  afterAll(() => {
    removeRunDirectory(dir);
  });

  it("gives each version its own requests, responses and bugs", () => {
    const [first, second] = readFrameworkApp(dir);

    expect(first?.requests.map((one) => one.url)).toEqual(["/a"]);
    expect(first?.responses.routes).toEqual([]);
    expect(first?.bugs).toHaveLength(1);
    expect(second?.requests.map((one) => one.url)).toEqual(["/a", "/b"]);
    expect(second?.responses.routes).toEqual([1]);
    expect(second?.bugs).toEqual([]);
  });

  it.each([
    [0, "1"],
    [1, "2"],
  ])("puts a version's own files over the shared ones", (index, manifest) => {
    const to = path.join(dir, `copy-${index}`);
    const app = readFrameworkApp(dir)[index];
    expect(app).toBeDefined();
    copySource(app as FrameworkApp, to);

    expect(fs.readFileSync(path.join(to, "manifest"), "utf8")).toBe(manifest);
    expect(fs.readFileSync(path.join(to, "server"), "utf8")).toBe("shared");
  });
});

describe("pathFits", () => {
  it.each([
    ["/widgets", "/widgets", true],
    ["/widgets", "/widgets?size=2", true],
    ["/widgets", "/widgets/7", false],
    ["/widgets/{}", "/widgets/7", true],
    ["/widgets/{}", "/widgets/", false],
    ["/files/{}", "/files/a/b", true],
    ["/{}.txt", "/hours.txt", true],
    ["/{}.txt", "/hourstxt", false],
  ])("says whether %s takes %s: %s", (route, url, fits) => {
    expect(pathFits(route, url)).toBe(fits);
  });
});

describe("routesNotCalled", () => {
  it("lists the routes no client call goes to", () => {
    const post = [{ method: "POST", path: "/widgets/{}" }];
    const get = [{ method: "GET", path: "/widgets/{}" }];

    expect(routesNotCalled(app(), post)).toEqual(["GET /widgets/{}"]);
    expect(routesNotCalled(app(), get)).toEqual([]);
  });
});

describe("routesOutOfStep", () => {
  it("lists a requested route with no recorded response", () => {
    const more = { route: "POST /widgets", url: "/widgets" };
    const requested = { ...app(), requests: [...app().requests, more] };

    expect(routesOutOfStep(app())).toEqual([]);
    expect(routesOutOfStep(requested)).toEqual(["POST /widgets"]);
  });
});
