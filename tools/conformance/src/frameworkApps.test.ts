import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  calledRows,
  contractOf,
  copySource,
  expectedRun,
  frameworkProblems,
  frameworkRowsFor,
  pathFits,
  readFrameworkApp,
  recordsMayAlso,
  routesOutOfStep,
  unimplementedOperations,
} from "./frameworkApps.js";
import { rootFieldsOfDocument } from "./project.js";
import { outcomeAtPath, probeOutcomeAtPath } from "./responses.js";
import { removeRunDirectory, runDirectory } from "./suss.js";

import type { FrameworkApp, FrameworkBug } from "./frameworkApps.js";
import type {
  FindingRow,
  OperationRow,
  ResolverRow,
  RouteRow,
  SendRow,
  WorkerRow,
} from "./rows.js";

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

  it("compares what a library may also send in an app that records it", () => {
    const recorded: FrameworkApp = {
      ...app(),
      requests: [
        ...app().requests,
        { route: "GET /widgets/{}", url: "/widgets/8", mayAlso: true },
      ],
      responses: {
        packages: { widgets: "1.0.0" },
        routes: [
          {
            method: "GET",
            path: "/widgets/{}",
            statuses: [200, 404],
            mayAlso: [413],
          },
        ],
      },
    };

    expect(recordsMayAlso(app())).toBe(false);
    expect(recordsMayAlso(recorded)).toBe(true);
    expect(
      frameworkProblems(recorded, "route", [{ ...WIDGET, mayAlso: [413] }]),
    ).toEqual([]);
    expect(
      frameworkProblems(recorded, "route", [
        { ...WIDGET, mayAlso: [400, 413] },
      ]),
    ).toEqual([
      "differs  route GET /widgets/{}: mayAlso is [ 400, 413 ], expected [ 413 ]",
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
    write("runtime/vendor/pkg.js", "export const PATH = '/pkg';\n");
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
    expect(fs.existsSync(path.join(to, "vendor/pkg.js"))).toBe(false);
  });

  it("copies runtime-only files only when includeRuntimeOnly is set", () => {
    const to = path.join(dir, "copy-runtime");
    const app = readFrameworkApp(dir)[1];
    expect(app).toBeDefined();
    copySource(app as FrameworkApp, to, { includeRuntimeOnly: true });

    expect(fs.readFileSync(path.join(to, "vendor/pkg.js"), "utf8")).toContain(
      "/pkg",
    );
  });
});

describe("contractOf", () => {
  it("has the routes nobody serves too, which are the ones to report", () => {
    const withUnserved: FrameworkApp = {
      ...app(),
      responses: {
        ...app().responses,
        unserved: [{ method: "POST", path: "/widgets/{}", statuses: [404] }],
      },
    };
    const { paths } = contractOf(withUnserved);

    expect(paths).toEqual({
      "/widgets/{part1}": {
        get: {
          responses: { 200: { description: "" }, 404: { description: "" } },
        },
        post: { responses: { 404: { description: "" } } },
      },
    });
    expect(unimplementedOperations(withUnserved)).toEqual(["POST /widgets/{}"]);
  });
});

describe("expectedRun", () => {
  it("has nothing to say about an app with a route to pair", () => {
    expect(expectedRun(app([NO_404]))).toEqual([]);
  });

  it.each(["route", "call"] as const)(
    "expects an unpaired run when every %s is missing",
    (kind) => {
      const missing: FrameworkBug = {
        row: { kind },
        missing: true,
        bug: "The file isn't read.",
      };

      expect(expectedRun(app([missing]))).toEqual(["nothingPaired"]);
    },
  );

  it("expects the same when suss has the only route at another path", () => {
    const withoutPrefix: FrameworkBug = {
      row: { kind: "route", path: "/widgets/{}" },
      instead: { path: "/{}" },
      bug: "The prefix isn't read.",
    };

    expect(expectedRun(app([withoutPrefix]))).toEqual(["nothingPaired"]);
  });
});

describe("pathFits", () => {
  it.each([
    ["/widgets", "/widgets", true],
    ["/widgets", "/widgets?size=2", true],
    ["/widgets", "/widgets/7", false],
    ["/widgets/{}", "/widgets/7", true],
    ["/widgets", "/widgets/", true],
    ["/widgets/{}", "/widgets/", false],
    ["/files/{}", "/files/a/b", true],
    ["/{}.txt", "/hours.txt", true],
    ["/{}.txt", "/hourstxt", false],
  ])("says whether %s takes %s: %s", (route, url, fits) => {
    expect(pathFits(route, url)).toBe(fits);
  });
});

describe("calledRows", () => {
  it("has a row for a route the client calls, and reports one it doesn't", () => {
    const post = calledRows(app(), [{ method: "POST", path: "/widgets/{}" }]);
    const get = calledRows(app(), [{ method: "GET", path: "/widgets/{}" }]);

    expect(frameworkProblems(app(), "call", get)).toEqual([]);
    expect(frameworkProblems(app(), "call", post)).toEqual([
      'missing  call GET /widgets/{}: { "method": "GET", "path": "/widgets/{}" }',
    ]);
  });
});

describe("routesOutOfStep", () => {
  it("lists a requested route with no recorded response", () => {
    const more = { route: "POST /widgets", url: "/widgets" };
    const requested = { ...app(), requests: [...app().requests, more] };

    expect(routesOutOfStep(app())).toEqual([]);
    expect(routesOutOfStep(requested)).toEqual(["POST /widgets"]);
  });

  it("checks unserved routes separately from served routes and requires 404", () => {
    const withUnserved: FrameworkApp = {
      ...app(),
      requests: [
        ...app().requests,
        { route: "GET /dropped", url: "/dropped", unserved: true },
      ],
      responses: {
        ...app().responses,
        unserved: [{ method: "GET", path: "/dropped", statuses: [404] }],
      },
    };
    expect(routesOutOfStep(withUnserved)).toEqual([]);
    expect(
      frameworkProblems(withUnserved, "route", [
        {
          kind: "route",
          method: "GET",
          path: "/widgets/{}",
          statuses: [200, 404],
        },
      ]),
    ).toEqual([]);
    expect(
      frameworkProblems(withUnserved, "route", [
        {
          kind: "route",
          method: "GET",
          path: "/widgets/{}",
          statuses: [200, 404],
        },
        {
          kind: "route",
          method: "GET",
          path: "/dropped",
          statuses: [200],
        },
      ]),
    ).toEqual([
      'extra    route GET /dropped: { "method": "GET", "path": "/dropped", "statuses": [ 200 ] }',
    ]);

    const servedInstead: FrameworkApp = {
      ...withUnserved,
      responses: {
        ...withUnserved.responses,
        unserved: [{ method: "GET", path: "/dropped", statuses: [200] }],
      },
    };
    expect(routesOutOfStep(servedInstead)).toEqual([
      "unserved GET /dropped (200)",
    ]);
  });

  it("flags an unprobed non-Subscription GraphQL resolver as out of step, while allowing unprobed Subscription resolvers", () => {
    const graphqlApp: FrameworkApp = {
      name: "museum-gql",
      version: "1",
      dir: "/nowhere/museum-gql",
      config: {
        protocol: "graphql",
        lang: "typescript",
        packs: ["apollo", "apollo-client"],
        install: "npm",
        start: [],
        packages: ["@apollo/server"],
        versions: ["1"],
      },
      requests: [
        { field: "Query.exhibit", query: '{ exhibit(id: "1") { id } }' },
      ],
      responses: {
        packages: { "@apollo/server": "5.0.0" },
        routes: [],
        resolvers: [
          {
            type: "Query",
            field: "exhibit",
            args: ["id"],
            outcomes: ["null", "value"],
          },
          {
            type: "Subscription",
            field: "exhibitUpdated",
            args: ["wing"],
          },
        ],
      },
      bugs: [],
    };
    const actual: ResolverRow[] = [
      {
        kind: "resolver",
        type: "Query",
        field: "exhibit",
        args: ["id"],
        outcomes: ["null", "value"],
        errors: [],
      },
      {
        kind: "resolver",
        type: "Subscription",
        field: "exhibitUpdated",
        args: ["wing"],
        outcomes: ["value"],
      },
    ];

    expect(frameworkRowsFor(graphqlApp)).toEqual([
      "resolver",
      "operation",
      "finding",
    ]);
    expect(expectedRun(graphqlApp)).toEqual([]);
    expect(routesOutOfStep(graphqlApp)).toEqual([]);
    expect(frameworkProblems(graphqlApp, "resolver", actual)).toEqual([]);

    const ops: OperationRow[] = [
      { kind: "operation", type: "Query", field: "exhibit" },
    ];
    expect(frameworkProblems(graphqlApp, "operation", ops)).toEqual([]);
    expect(frameworkProblems(graphqlApp, "operation", [])).toEqual([
      'missing  operation Query.exhibit: { "field": "exhibit", "type": "Query" }',
    ]);

    const missingProbe: FrameworkApp = {
      ...graphqlApp,
      responses: {
        ...graphqlApp.responses,
        resolvers: [
          ...(graphqlApp.responses.resolvers ?? []),
          { type: "Exhibit", field: "gallery", args: [] },
        ],
      },
    };
    expect(routesOutOfStep(missingProbe)).toEqual(["Exhibit.gallery"]);
  });
});

describe("outcomeAtPath and probeOutcomeAtPath", () => {
  it("treats null at a parent with an error at a non-null child's path as error with its message", () => {
    expect(
      probeOutcomeAtPath(
        {
          data: { exhibit: null },
          errors: [{ message: "Gallery closed", path: ["exhibit", "gallery"] }],
        },
        "Exhibit.gallery",
        ["exhibit", "gallery"],
      ),
    ).toEqual({ outcome: "error", error: "Gallery closed" });
    expect(
      outcomeAtPath(
        {
          data: { exhibit: null },
          errors: [{ message: "Gallery closed", path: ["exhibit", "gallery"] }],
        },
        "Exhibit.gallery",
        ["exhibit", "gallery"],
      ),
    ).toBe("error");
    expect(
      outcomeAtPath({ data: { exhibit: null } }, "Query.exhibit", ["exhibit"]),
    ).toBe("null");
    expect(
      outcomeAtPath({ data: { exhibit: { id: "1" } } }, "Query.exhibit", [
        "exhibit",
      ]),
    ).toBe("value");
  });
});

describe("rootFieldsOfDocument", () => {
  it("extracts top-level root fields while skipping nested selections, aliases, and directives", () => {
    expect(
      rootFieldsOfDocument(`
        # comment
        query GetMuseum($id: ID!) {
          first: exhibit(id: $id) @include(if: true) {
            id
            curator { name }
          }
          deskHours(desk: "north")
        }
      `),
    ).toEqual(["deskHours", "exhibit"]);
  });

  it("expands named fragment spreads and inline fragments without treating fragment names as fields", () => {
    expect(
      rootFieldsOfDocument(`
        query Home {
          ...HomeFields
          ... on Query {
            exhibits { id }
          }
        }
        fragment HomeFields on Query {
          deskHours
        }
      `),
    ).toEqual(["deskHours", "exhibits"]);
  });
  it("reads only the first operation in a document with multiple operations", () => {
    expect(
      rootFieldsOfDocument(`
        query First {
          exhibit(id: "1") { id }
        }
        mutation Second {
          reservePass(id: "1") { id }
        }
      `),
    ).toEqual(["exhibit"]);
  });
  it("matches client calls with placeholders against concrete recorded routes only when no direct route fits", () => {
    const withRoutes: FrameworkApp = {
      ...app(),
      responses: {
        packages: { express: "5.3.0" },
        routes: [
          { method: "GET", path: "/api/sales/eu/orders", statuses: [200] },
          { method: "GET", path: "/taken-apart/emea/orders", statuses: [200] },
        ],
      },
    };
    expect(
      calledRows(withRoutes, [
        { method: "GET", path: "/api/{}/orders" },
        { method: "GET", path: "/taken-apart/sales/orders" },
      ]),
    ).toEqual([{ kind: "call", method: "GET", path: "/api/sales/eu/orders" }]);

    const siblingStatic: FrameworkApp = {
      ...app(),
      responses: {
        packages: { express: "5.3.0" },
        routes: [
          { method: "GET", path: "/orders/{}", statuses: [200] },
          { method: "GET", path: "/orders/search", statuses: [200] },
        ],
      },
    };
    expect(
      calledRows(siblingStatic, [{ method: "GET", path: "/orders/{}" }]),
    ).toEqual([{ kind: "call", method: "GET", path: "/orders/{}" }]);
  });
});

describe("expectedFindings", () => {
  it("passes when check reports an expected finding listed on the app", () => {
    const withExpected: FrameworkApp = {
      ...app(),
      config: {
        ...app().config,
        expectedFindings: [DEAD_BRANCH],
      },
    };
    expect(frameworkProblems(withExpected, "finding", [DEAD_BRANCH])).toEqual(
      [],
    );
    expect(frameworkProblems(withExpected, "finding", [])).toHaveLength(1);
  });
});

describe("queue framework apps", () => {
  const queueApp: FrameworkApp = {
    name: "museum-queue",
    version: "1",
    dir: "/nowhere/museum-queue",
    config: {
      protocol: "queue",
      lang: "typescript",
      packs: ["node", "bullmq"],
      install: "npm",
      start: [],
      packages: ["bullmq"],
      versions: ["1"],
      redis: true,
    },
    requests: [{ producer: "queueReceipt", args: ["pass-1"] }],
    responses: {
      packages: { bullmq: "6.9.1" },
      broker: "redis 8.12.2",
      routes: [],
      sends: [
        {
          messageBus: "bullmq",
          producer: "queueReceipt",
          channel: "receipts",
          job: "receipt",
          payload: ["passId", "visitor"],
        },
      ],
      workers: [
        {
          messageBus: "bullmq",
          channel: "receipts",
          handler: "processReceipt",
          receives: ["passId", "visitor"],
        },
      ],
    },
    bugs: [],
  };

  it("wants a recording for a producer that sends nothing", () => {
    const requests = [
      ...queueApp.requests,
      { producer: "queuePaused", sendsNothing: true as const },
    ];
    const recorded = { ...queueApp.responses, sendsNothing: ["queuePaused"] };

    expect(routesOutOfStep({ ...queueApp, requests })).toEqual(["queuePaused"]);
    expect(
      routesOutOfStep({ ...queueApp, requests, responses: recorded }),
    ).toEqual([]);
    expect(routesOutOfStep({ ...queueApp, responses: recorded })).toEqual([
      "queuePaused",
    ]);
  });

  it("compares send and worker rows exactly, catching wrong receives, wrong messageBus, swapped handlers, and extra workers on the same channel", () => {
    const sends: SendRow[] = [
      {
        kind: "send",
        messageBus: "bullmq",
        producer: "queueReceipt",
        channel: "receipts",
        job: "receipt",
        payload: ["passId", "visitor"],
      },
    ];
    const exactWorker: WorkerRow[] = [
      {
        kind: "worker",
        messageBus: "bullmq",
        channel: "receipts",
        handler: "processReceipt",
        receives: ["passId", "visitor"],
      },
    ];

    expect(frameworkRowsFor(queueApp)).toEqual([
      "send",
      "worker",
      "result",
      "finding",
    ]);
    expect(expectedRun(queueApp)).toEqual([]);
    expect(routesOutOfStep(queueApp)).toEqual([]);
    expect(frameworkProblems(queueApp, "send", sends)).toEqual([]);
    expect(frameworkProblems(queueApp, "worker", exactWorker)).toEqual([]);

    // Wrong messageBus on a send fails (missing expected bus + extra wrong bus).
    const wrongBusSend: SendRow[] = [{ ...sends[0], messageBus: "nats" }];
    expect(frameworkProblems(queueApp, "send", wrongBusSend)).toHaveLength(2);

    // Reading a strict subset (or wrong field) on a worker fails.
    const subsetWorker: WorkerRow[] = [
      { ...exactWorker[0], receives: ["visitor"] },
    ];
    expect(frameworkProblems(queueApp, "worker", subsetWorker)).toHaveLength(1);

    // Swapping handlers fails.
    const swappedHandler: WorkerRow[] = [
      { ...exactWorker[0], handler: "processDigest" },
    ];
    expect(frameworkProblems(queueApp, "worker", swappedHandler)).toHaveLength(
      2,
    );

    // A second worker on the same channel is reported as extra instead of merged away.
    const duplicateChannelWorker: WorkerRow[] = [
      exactWorker[0],
      {
        kind: "worker",
        messageBus: "bullmq",
        channel: "receipts",
        handler: "secondWorker",
        receives: ["passId", "visitor"],
      },
    ];
    expect(
      frameworkProblems(queueApp, "worker", duplicateChannelWorker),
    ).toHaveLength(1);
  });

  it("compares Sidekiq workers by class#perform and exact positional receives", () => {
    const sidekiqApp: FrameworkApp = {
      ...queueApp,
      responses: {
        packages: { sidekiq: "8.1.8" },
        routes: [],
        sends: [
          {
            messageBus: "sidekiq",
            producer: "enqueueReceipt",
            channel: "mailers#PassReceiptJob",
            payload: ["$0", "$1"],
          },
          {
            messageBus: "sidekiq",
            producer: "enqueueUrgent",
            channel: "urgent#PassReceiptJob",
            payload: ["$0", "$1"],
          },
        ],
        workers: [
          {
            messageBus: "sidekiq",
            channel: "mailers#PassReceiptJob",
            handler: "PassReceiptJob#perform",
            receives: ["$0", "$1"],
          },
          {
            messageBus: "sidekiq",
            channel: "ExhibitAuditJob",
            handler: "ExhibitAuditJob#perform",
            receives: ["$0"],
          },
          {
            messageBus: "sidekiq",
            channel: "archive#ArchiveExhibitJob",
            handler: "ArchiveExhibitJob#perform",
            receives: ["$0"],
          },
        ],
      },
    };
    const actualSends: SendRow[] = [
      {
        kind: "send",
        messageBus: "sidekiq",
        producer: "enqueueReceipt",
        channel: "PassReceiptJob",
        payload: ["$0", "$1"],
      },
      {
        kind: "send",
        messageBus: "sidekiq",
        producer: "enqueueUrgent",
        channel: "urgent#PassReceiptJob",
        payload: ["$0", "$1"],
      },
    ];
    expect(frameworkProblems(sidekiqApp, "send", actualSends)).toEqual([]);

    // Dropping one parameter from PassReceiptJob#perform fails.
    const missingParam: WorkerRow[] = [
      {
        kind: "worker",
        messageBus: "sidekiq",
        channel: "mailers#PassReceiptJob",
        handler: "PassReceiptJob#perform",
        receives: ["$0"],
      },
      {
        kind: "worker",
        messageBus: "sidekiq",
        channel: "ExhibitAuditJob",
        handler: "ExhibitAuditJob#perform",
        receives: ["$0"],
      },
      {
        kind: "worker",
        messageBus: "sidekiq",
        channel: "archive#ArchiveExhibitJob",
        handler: "ArchiveExhibitJob#perform",
        receives: ["$0"],
      },
    ];
    expect(frameworkProblems(sidekiqApp, "worker", missingParam)).toHaveLength(
      1,
    );

    // Swapping ExhibitAuditJob and ArchiveExhibitJob handlers fails.
    const swappedJobs: WorkerRow[] = [
      {
        kind: "worker",
        messageBus: "sidekiq",
        channel: "mailers#PassReceiptJob",
        handler: "PassReceiptJob#perform",
        receives: ["$0", "$1"],
      },
      {
        kind: "worker",
        messageBus: "sidekiq",
        channel: "ExhibitAuditJob",
        handler: "ArchiveExhibitJob#perform",
        receives: ["$0"],
      },
      {
        kind: "worker",
        messageBus: "sidekiq",
        channel: "archive#ArchiveExhibitJob",
        handler: "ExhibitAuditJob#perform",
        receives: ["$0"],
      },
    ];
    expect(frameworkProblems(sidekiqApp, "worker", swappedJobs)).toHaveLength(
      4,
    );

    // Recording an extra worker on a second message bus fails.
    const extraBusWorker: WorkerRow[] = [
      {
        kind: "worker",
        messageBus: "sidekiq",
        channel: "mailers#PassReceiptJob",
        handler: "PassReceiptJob#perform",
        receives: ["$0", "$1"],
      },
      {
        kind: "worker",
        messageBus: "bullmq",
        channel: "mailers#PassReceiptJob",
        handler: "PassReceiptJob#perform",
        receives: ["$0", "$1"],
      },
      {
        kind: "worker",
        messageBus: "sidekiq",
        channel: "ExhibitAuditJob",
        handler: "ExhibitAuditJob#perform",
        receives: ["$0"],
      },
      {
        kind: "worker",
        messageBus: "sidekiq",
        channel: "archive#ArchiveExhibitJob",
        handler: "ArchiveExhibitJob#perform",
        receives: ["$0"],
      },
    ];
    expect(
      frameworkProblems(sidekiqApp, "worker", extraBusWorker),
    ).toHaveLength(1);
  });

  it("expects nothingPaired when every send targets a different queue than the worker", () => {
    const mismatched: FrameworkApp = {
      ...queueApp,
      responses: {
        ...queueApp.responses,
        sends: [
          {
            messageBus: "bullmq",
            producer: "queueReceipt",
            channel: "wrong-queue",
            job: "receipt",
            payload: ["passId"],
          },
        ],
      },
    };

    expect(expectedRun(mismatched)).toEqual(["nothingPaired"]);
  });
});

describe("GraphQL union types recording and comparison", () => {
  it("extracts __typename from object and list probe values, omitting it otherwise", () => {
    expect(
      probeOutcomeAtPath(
        { data: { search: { __typename: "Order", id: "1" } } },
        "Query.search",
        ["search"],
      ),
    ).toEqual({ outcome: "value", typeNames: ["Order"] });

    expect(
      probeOutcomeAtPath(
        {
          data: {
            items: [
              { __typename: "Refund", id: "2" },
              { __typename: "Order", id: "1" },
            ],
          },
        },
        "Query.items",
        ["items"],
      ),
    ).toEqual({ outcome: "value", typeNames: ["Order", "Refund"] });

    expect(
      probeOutcomeAtPath({ data: { order: { id: "1" } } }, "Query.order", [
        "order",
      ]),
    ).toEqual({ outcome: "value" });

    expect(
      probeOutcomeAtPath({ data: { search: null } }, "Query.search", [
        "search",
      ]),
    ).toEqual({ outcome: "null" });
  });

  it("compares types only on resolvers whose recorded response has types", () => {
    const graphqlApp: FrameworkApp = {
      name: "union-check",
      version: "1",
      dir: "/nowhere/union-check",
      config: {
        protocol: "graphql",
        lang: "typescript",
        packs: ["apollo"],
        install: "npm",
        start: [],
        packages: ["graphql"],
        versions: ["1"],
      },
      requests: [],
      responses: {
        packages: { graphql: "16.0.0" },
        routes: [],
        resolvers: [
          {
            type: "Query",
            field: "search",
            args: ["id"],
            outcomes: ["value"],
            types: ["Order", "Refund"],
          },
          {
            type: "Query",
            field: "order",
            args: ["id"],
            outcomes: ["value"],
          },
        ],
      },
      bugs: [],
    };

    const matched: ResolverRow[] = [
      {
        kind: "resolver",
        type: "Query",
        field: "search",
        args: ["id"],
        outcomes: ["value"],
        errors: [],
        types: ["Order", "Refund"],
      },
      {
        kind: "resolver",
        type: "Query",
        field: "order",
        args: ["id"],
        outcomes: ["value"],
        errors: [],
        types: ["Order"],
      },
    ];
    expect(frameworkProblems(graphqlApp, "resolver", matched)).toEqual([]);

    const missingTypes: ResolverRow[] = [
      {
        kind: "resolver",
        type: "Query",
        field: "search",
        args: ["id"],
        outcomes: ["value"],
        errors: [],
      },
      matched[1],
    ];
    expect(frameworkProblems(graphqlApp, "resolver", missingTypes)).toEqual([
      'differs  resolver Query.search: types is [], expected [ "Order", "Refund" ]',
    ]);
  });
});
