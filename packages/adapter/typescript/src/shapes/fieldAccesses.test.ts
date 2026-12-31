import { Node, type Project } from "ts-morph";
import { describe, expect, it } from "vitest";

import {
  optionalShape,
  readHttpMetadata,
  shapeWhereSent,
} from "@suss/behavioral-ir";
import { createTestProject } from "@suss/test-project";

import { fetchRequests } from "../__fixtures__/fetchRequests.js";
import { createTypeScriptAdapter } from "../adapter.js";
import { findResponseVariable } from "./fieldAccesses.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

// ---------------------------------------------------------------------------
// Helper: create a project and get the first call expression
// ---------------------------------------------------------------------------

function createProject() {
  return createTestProject();
}

function getFirstCallExpression(project: Project, fileName: string) {
  const file = project.getSourceFileOrThrow(fileName);
  let result: Node | undefined;
  file.forEachDescendant((node) => {
    if (Node.isCallExpression(node) && result === undefined) {
      const text = node.getExpression().getText();
      if (text === "fetch" || text.includes(".getUser")) {
        result = node;
      }
    }
  });
  if (result === undefined || !Node.isCallExpression(result)) {
    throw new Error("No matching call expression found");
  }
  return result;
}

// ---------------------------------------------------------------------------
// findResponseVariable
// ---------------------------------------------------------------------------

describe("findResponseVariable", () => {
  it("finds variable from const res = await fetch(...)", async () => {
    const project = createProject();
    project.createSourceFile(
      "test.ts",
      `
      async function f() {
        const res = await fetch("/api");
        return res.json();
      }
    `,
    );
    const call = getFirstCallExpression(project, "test.ts");
    expect(findResponseVariable(call)).toBe("res");
  });

  it("finds variable from const result = await client.getUser(...)", async () => {
    const project = createProject();
    project.createSourceFile(
      "test.ts",
      `
      async function f() {
        const result = await (null as any).getUser({});
        return result.body;
      }
    `,
    );
    const call = getFirstCallExpression(project, "test.ts");
    expect(findResponseVariable(call)).toBe("result");
  });

  it("returns null for unassigned calls", async () => {
    const project = createProject();
    project.createSourceFile(
      "test.ts",
      `
      async function f() {
        await fetch("/api");
      }
    `,
    );
    const call = getFirstCallExpression(project, "test.ts");
    expect(findResponseVariable(call)).toBeNull();
  });

  it("returns null for destructured assignments via the simple-identifier API", async () => {
    // findResponseVariable is the legacy shape; richer destructuring info is
    // available via findResponseAccessor. Pin the legacy contract here.
    const project = createProject();
    project.createSourceFile(
      "test.ts",
      `
      async function f() {
        const { data } = await fetch("/api");
        return data;
      }
    `,
    );
    const call = getFirstCallExpression(project, "test.ts");
    expect(findResponseVariable(call)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Integration: expectedInput on consumer transitions
// ---------------------------------------------------------------------------

const fetchPack: PatternPack = {
  name: "fetch",
  protocol: "http",
  languages: ["typescript"],
  discovery: [],
  requestRecognizers: fetchRequests(),
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

describe("expectedInput on client transitions", () => {
  it("populates expectedInput with body fields read after status check", async () => {
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadUser(id: string) {
        const res = await fetch("/users/" + id);
        if (res.status === 200) {
          const data = res.body;
          return { name: data.name, email: data.email };
        }
        throw new Error("failed");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);

    // Find the transition in the status === 200 branch
    const transitions = summaries[0].transitions;
    const bodyTransition = transitions.find(
      (t) =>
        t.expectedInput !== undefined &&
        t.expectedInput !== null &&
        t.expectedInput.type === "record",
    );

    // Should have captured body.name and body.email accesses
    expect(bodyTransition).toBeDefined();
    const input1 = bodyTransition?.expectedInput;
    expect(input1?.type).toBe("record");
    if (input1?.type === "record") {
      expect(input1.properties).toHaveProperty("body");
    }
  });

  it("sets expectedInput to null when no response fields are accessed", async () => {
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function ping() {
        const res = await fetch("/health");
        if (res.status !== 200) {
          throw new Error("unhealthy");
        }
        return true;
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);

    // No body field accesses: all transitions should have no expectedInput
    for (const t of summaries[0].transitions) {
      expect(t.expectedInput).toBeUndefined();
    }
  });

  it("captures nested property accesses like result.body.user.name", async () => {
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadUser() {
        const res = await fetch("/api/user");
        if (res.status === 200) {
          return res.body.user.name;
        }
        throw new Error("fail");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);

    const withInput = summaries[0].transitions.find(
      (t) => t.expectedInput !== undefined,
    );
    expect(withInput).toBeDefined();
    // Should have body.user.name
    const input = withInput?.expectedInput;
    expect(input?.type).toBe("record");
    if (input?.type === "record") {
      expect(input.properties).toHaveProperty("body");
      const body = input.properties.body;
      expect(body.type).toBe("record");
      if (body.type === "record") {
        expect(body.properties).toHaveProperty("user");
        const user = body.properties.user;
        expect(user.type).toBe("record");
        if (user.type === "record") {
          expect(user.properties).toHaveProperty("name");
        }
      }
    }
  });

  it("tracks fields read via destructured response (axios-style)", async () => {
    // Real axios usage: `const { data, status } = await axios.get(...)`.
    // Status checks become accesses to `status` (resolved to the underlying
    // property), and field reads on `data` become `data.x` chains.
    const axiosLikePack: PatternPack = {
      ...fetchPack,
      name: "axios-like",
      responseSemantics: [
        { name: "data", access: "property", semantics: { type: "body" } },
        {
          name: "status",
          access: "property",
          semantics: { type: "statusCode" },
        },
      ],
    };
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadUser(id: string) {
        const { data, status } = await fetch("/users/" + id);
        if (status === 404) {
          return null;
        }
        return { name: data.name, email: data.email };
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosLikePack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);

    const withBodyFields = summaries[0].transitions.find(
      (t) =>
        t.expectedInput?.type === "record" &&
        t.expectedInput.properties.data !== undefined,
    );
    expect(withBodyFields).toBeDefined();
    const input = withBodyFields?.expectedInput;
    if (input?.type === "record" && input.properties.data?.type === "record") {
      expect(input.properties.data.properties).toHaveProperty("name");
      expect(input.properties.data.properties).toHaveProperty("email");
    } else {
      throw new Error("expected nested data record with name + email");
    }
    // Status accesses should be filtered as non-body
    if (input?.type === "record") {
      expect(input.properties).not.toHaveProperty("status");
    }
  });

  it("respects renamed destructured bindings (`{ status: code }`)", async () => {
    const axiosLikePack: PatternPack = {
      ...fetchPack,
      name: "axios-like",
      responseSemantics: [
        { name: "data", access: "property", semantics: { type: "body" } },
        {
          name: "status",
          access: "property",
          semantics: { type: "statusCode" },
        },
      ],
    };
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadUser() {
        const { data: payload, status: code } = await fetch("/u");
        if (code === 404) return null;
        return payload.id;
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [axiosLikePack],
    });
    const summaries = await adapter.extractAll();
    const withInput = summaries[0].transitions.find(
      (t) => t.expectedInput?.type === "record",
    );
    expect(withInput).toBeDefined();
    const input = withInput?.expectedInput;
    if (input?.type === "record" && input.properties.data?.type === "record") {
      // Local binding was `payload` but it's recorded against the underlying
      // `data` property: that's what the provider declares.
      expect(input.properties.data.properties).toHaveProperty("id");
    } else {
      throw new Error("expected data record with id");
    }
  });

  it("leaves out what a pack lists when it doesn't list a body member", async () => {
    const statusOnlyPack: PatternPack = {
      ...fetchPack,
      name: "status-only",
      responseSemantics: [
        { name: "code", access: "property", semantics: { type: "statusCode" } },
      ],
    };
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function loadUser(id: string) {
        const user = await fetch("/users/" + id);
        if (user.code === 404) {
          return null;
        }
        return user.email;
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [statusOnlyPack],
    });
    const summaries = await adapter.extractAll();
    const read = summaries[0].transitions.flatMap(({ expectedInput }) =>
      expectedInput?.type === "record"
        ? Object.keys(expectedInput.properties)
        : [],
    );
    expect([...new Set(read)]).toEqual(["email"]);
  });

  // A pack with fetch-shaped response semantics, so `.json()` counts as
  // a body accessor and `.status` gets filtered out. Mirrors @suss/client-web.
  const webPack: PatternPack = {
    ...fetchPack,
    name: "web",
    responseSemantics: [
      {
        name: "ok",
        access: "property",
        semantics: { type: "statusRange", min: 200, max: 299 },
      },
      { name: "status", access: "property", semantics: { type: "statusCode" } },
      { name: "json", access: "method", semantics: { type: "body" } },
      { name: "text", access: "method", semantics: { type: "body" } },
      { name: "body", access: "property", semantics: { type: "body" } },
      { name: "headers", access: "property", semantics: { type: "headers" } },
    ],
  };

  it("tracks fields read through a fetch().then(res => ...) chain", async () => {
    // No variable binding: the response flows through `.then` callback
    // parameters. `data.name` after `res.json()` is a body field read.
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export function loadUser(id: string) {
        return fetch("/users/" + id)
          .then((res) => res.json())
          .then((data) => data.name);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webPack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);

    const withInput = summaries[0].transitions.find(
      (t) => t.expectedInput?.type === "record",
    );
    expect(withInput).toBeDefined();
    const input = withInput?.expectedInput;
    // Body reached via `res.json()`: recorded under the `json` accessor,
    // which the checker strips as a body accessor when comparing.
    if (input?.type === "record" && input.properties.json?.type === "record") {
      expect(input.properties.json.properties).toHaveProperty("name");
    } else {
      throw new Error("expected json record carrying name");
    }
  });

  it("keeps status-conditioned field accesses through a .then chain", async () => {
    // Status branch inside the `.then` callback: the non-404 path reads a
    // body field. `res.status` is filtered as non-body; `data.fullName`
    // through `res.json()` is the body read.
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export function loadUser(id: string) {
        return fetch("/users/" + id).then((res) => {
          if (res.status === 404) {
            return null;
          }
          return res.json().then((data) => data.fullName);
        });
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webPack],
    });
    const summaries = await adapter.extractAll();
    expect(summaries).toHaveLength(1);

    const withInput = summaries[0].transitions.find(
      (t) =>
        t.expectedInput?.type === "record" &&
        t.expectedInput.properties.json !== undefined,
    );
    expect(withInput).toBeDefined();
    const input = withInput?.expectedInput;
    if (input?.type === "record" && input.properties.json?.type === "record") {
      expect(input.properties.json.properties).toHaveProperty("fullName");
    } else {
      throw new Error("expected json record carrying fullName");
    }
    // Status must not surface as a body field on any transition.
    for (const t of summaries[0].transitions) {
      if (t.expectedInput?.type === "record") {
        expect(t.expectedInput.properties).not.toHaveProperty("status");
      }
    }
  });

  it("follows a two-hop chain where json() flows into the next callback", async () => {
    // `res.json()` result binds to `data`; a nested read `data.profile.name`
    // must nest under the body accessor: json → profile → name.
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export function loadUser(id: string) {
        return fetch("/users/" + id)
          .then((res) => res.json())
          .then((data) => data.profile.name);
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webPack],
    });
    const summaries = await adapter.extractAll();
    const withInput = summaries[0].transitions.find(
      (t) => t.expectedInput?.type === "record",
    );
    const input = withInput?.expectedInput;
    if (
      input?.type === "record" &&
      input.properties.json?.type === "record" &&
      input.properties.json.properties.profile?.type === "record"
    ) {
      expect(
        input.properties.json.properties.profile.properties,
      ).toHaveProperty("name");
    } else {
      throw new Error("expected json.profile.name nesting");
    }
  });

  it("filters out status/ok/headers accesses", async () => {
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function check() {
        const res = await fetch("/check");
        if (res.ok && res.status === 200) {
          console.log(res.headers);
          return res.body.data;
        }
        throw new Error("fail");
      }
    `,
    );

    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    });
    const summaries = await adapter.extractAll();
    const withInput = summaries[0].transitions.find(
      (t) => t.expectedInput !== undefined,
    );
    expect(withInput).toBeDefined();
    const input = withInput?.expectedInput;
    expect(input).toBeDefined();
    // Should only have body.data, not status/ok/headers
    expect(input?.type).toBe("record");
    if (input?.type === "record") {
      expect(input.properties).toHaveProperty("body");
      expect(input.properties).not.toHaveProperty("status");
      expect(input.properties).not.toHaveProperty("ok");
      expect(input.properties).not.toHaveProperty("headers");
    }
  });

  /** The body fields each client summary expects, as `name: field,field`. */
  async function expectedBodyFields(source: string): Promise<string[]> {
    const project = createProject();
    project.createSourceFile("consumer.ts", source);
    const adapter = createTypeScriptAdapter({
      project,
      frameworks: [webPack],
    });
    const fields: string[] = [];
    for (const summary of await adapter.extractAll()) {
      const read = new Set<string>();
      for (const transition of summary.transitions) {
        const input = transition.expectedInput;
        const body =
          input?.type === "record" ? input.properties.json : undefined;
        for (const name of body?.type === "record"
          ? Object.keys(body.properties)
          : []) {
          read.add(name);
        }
      }
      const binding = summary.identity.boundaryBinding?.semantics;
      const path = binding?.name === "rest" ? binding.path : "";
      fields.push(
        `${summary.identity.name} ${path}: ${[...read].sort().join(",")}`,
      );
    }
    return fields.sort();
  }

  it("keeps a nested function's reads out of the function it is declared in", async () => {
    const fields = await expectedBodyFields(`
      export function initToggle(id: string) {
        function unblock() {
          fetch("/blocks/" + id, { method: "DELETE" })
            .then((response) => response.json())
            .then((response) => {
              if (response.result === "unblocked") {
                return;
              }
              alert(response.error);
            });
        }
        fetch("/blocks/" + id)
          .then((response) => response.json())
          .then((response) => {
            if (response.result === "blocking") {
              document.body.addEventListener("click", unblock);
            }
          });
      }
    `);

    expect(fields).toEqual([
      "initToggle /blocks/{id}: result",
      "unblock /blocks/{id}: error,result",
    ]);
  });

  it("keeps two calls in one function apart when their callbacks reuse a name", async () => {
    const fields = await expectedBodyFields(`
      export function loadBoth(id: string) {
        fetch("/orders/" + id)
          .then((response) => response.json())
          .then((response) => console.log(response.total));
        fetch("/users/" + id)
          .then((response) => response.json())
          .then((response) => console.log(response.email));
      }
    `);

    expect(fields).toEqual([
      "loadBoth /orders/{id}: total",
      "loadBoth /users/{id}: email",
    ]);
  });

  it("follows the parsed body through whatever name the caller gives it", async () => {
    const fields = await expectedBodyFields(`
      export async function awaited(id: string) {
        const res = await fetch("/invoices/" + id);
        const invoice = await res.json();
        return invoice.payerName;
      }

      export async function destructured(id: string) {
        const res = await fetch("/receipts/" + id);
        const { payerName, total: amount } = await res.json();
        return [payerName, amount];
      }

      export async function parenthesized(id: string) {
        const res = await fetch("/refunds/" + id);
        return (await res.json()).payerName;
      }
    `);

    expect(fields).toEqual([
      "awaited /invoices/{id}: payerName",
      "destructured /receipts/{id}: payerName,total",
      "parenthesized /refunds/{id}: payerName",
    ]);
  });

  const read: TypeShape = { type: "unknown" };
  const fields = (properties: Record<string, TypeShape>): TypeShape => ({
    type: "record",
    properties,
  });
  const itemsIfThere: TypeShape = {
    type: "record",
    properties: { items: optionalShape(read) },
    nullSafe: true,
  };

  it.each([
    [
      "each read where its variable is at that line",
      "const kind = body.kind; body = body.data; return [kind, body.items];",
      fields({ kind: read, data: fields({ items: read }) }),
    ],
    [
      "`items` in both when an `if` may have unwrapped the body",
      "if (isWrapped) { body = body.data; } return body.items;",
      fields({ data: itemsIfThere, items: optionalShape(read) }),
    ],
    [
      "`items` in both when the body stands in for missing data",
      "body = body.data || body; return body.items;",
      fields({
        data: optionalShape(itemsIfThere),
        items: optionalShape(read),
      }),
    ],
  ])("puts %s", async (_title, rest, json) => {
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `export async function load(isWrapped: boolean) {
        const res = await fetch("/orders");
        let body = await res.json();
        ${rest}
      }`,
    );
    const adapter = createTypeScriptAdapter({ project, frameworks: [webPack] });
    const [summary] = await adapter.extractAll();
    expect(summary?.transitions.map((t) => t.expectedInput)).toEqual([
      fields({ json }),
    ]);
  });

  it("puts a read on the branches whose guards it is written under", async () => {
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `
      declare function notify(message: string): void;
      export async function removeInvoice(id: string) {
        const res = await fetch("/invoices/" + id, { method: "DELETE" });
        if (res.status === 200) {
          notify("removed");
        } else {
          const { error } = await res.json();
          notify(error.message);
        }
      }
    `,
    );
    const adapter = createTypeScriptAdapter({ project, frameworks: [webPack] });
    const [summary] = await adapter.extractAll();

    // The fall-through says nothing about the status, so it reads nothing
    // the else arm reads.
    const readOn = (summary?.transitions ?? []).map((t) => {
      const body =
        t.expectedInput?.type === "record"
          ? t.expectedInput.properties.json
          : undefined;
      const fields =
        body?.type === "record" ? Object.keys(body.properties) : [];
      const guard = t.conditions[0]?.type ?? "none";
      return `${guard}: ${fields.join(",")}`;
    });
    expect(readOn.sort()).toEqual([
      "comparison: ",
      "negation: error",
      "none: ",
    ]);
  });

  it("takes a method called on a body field as no field of its own", async () => {
    const fields = await expectedBodyFields(`
      export async function lineNames(id: string) {
        const res = await fetch("/invoices/" + id);
        const invoice = await res.json();
        return invoice.lines.map((line: { name: string }) => line.name);
      }
    `);

    expect(fields).toEqual(["lineNames /invoices/{id}: lines"]);
  });

  it("marks a value null-safe when every field read off it uses `?.`", async () => {
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function parentName(id: string) {
        const res = await fetch("/nodes/" + id);
        const body = await res.json();
        return [body.parent?.name, body.parent?.id, body?.owner.name];
      }
    `,
    );
    const adapter = createTypeScriptAdapter({ project, frameworks: [webPack] });
    const [summary] = await adapter.extractAll();
    const unknown = { type: "unknown" };

    expect(summary?.transitions.map((t) => t.expectedInput)).toEqual([
      {
        type: "record",
        properties: {
          json: {
            type: "record",
            properties: {
              parent: {
                type: "record",
                properties: { name: unknown, id: unknown },
                nullSafe: true,
              },
              owner: { type: "record", properties: { name: unknown } },
            },
          },
        },
      },
    ]);
  });

  /** For each branch of the client in `source`, the body it reads. */
  async function bodyReadPerBranch(source: string): Promise<unknown[]> {
    const project = createProject();
    project.createSourceFile("consumer.ts", source);
    const adapter = createTypeScriptAdapter({ project, frameworks: [webPack] });
    const [summary] = await adapter.extractAll();
    return (summary?.transitions ?? []).map(({ expectedInput }) =>
      expectedInput?.type === "record"
        ? (expectedInput.properties.json ?? null)
        : null,
    );
  }

  const record = (properties: object, more: object = {}) => ({
    type: "record",
    properties,
    ...more,
  });
  const unknown = { type: "unknown" };

  it.each([
    ["read by name later", "const next = body.page?.next; use(next);", true],
    [
      "read off a name for the object",
      "const page = body.page; const next = page?.next; use(next);",
      true,
    ],
    ["read without `?.`", "const next = body.page.next; use(next);", false],
    [
      "taken by a pattern, beside a `?.`",
      "const { page: { next } } = body; use(next, body.page?.next);",
      false,
    ],
  ])(
    "knows whether a field is null-safe when it's %s",
    async (_, code, safe) => {
      const reads = await bodyReadPerBranch(`
      declare function use(...values: unknown[]): void;
      export async function list() {
        const res = await fetch("/items");
        const body = await res.json();
        ${code}
      }
    `);

      expect(reads).toEqual([
        record({
          page: record({ next: unknown }, safe ? { nullSafe: true } : {}),
        }),
      ]);
    },
  );

  it.each([
    ["use(page);", true],
    ["use(page?.id);", true],
    ["if (page) { use(page.id); }", true],
    ["if (page?.id) { use(page.id); }", true],
    ["if (body.meta?.page) { use(page.id); }", true],
    ["if (!page) { return null; } use(page.id);", true],
    ["use(page ? page.id : null);", true],
    ["use(page && page.id);", true],
    ["use(page.id);", false],
    ["use(page.trim());", false],
    ["if (page.id) { use(page.id); }", false],
  ])(
    "after `const page = body.meta?.page`, takes `%s` as safe for a null `meta`: %s",
    async (code, safe) => {
      const reads = await bodyReadPerBranch(`
      declare function use(...values: unknown[]): void;
      export async function list() {
        const res = await fetch("/items");
        const body = await res.json();
        const page = body.meta?.page;
        ${code}
      }
    `);

      const metas = reads.map((read) => {
        const body = read as { properties: Record<string, TypeShape> } | null;
        const field = body?.properties.meta;
        return field === undefined ? undefined : shapeWhereSent(field);
      });
      expect(metas.length).toBeGreaterThan(0);
      for (const meta of metas) {
        expect(meta).toMatchObject({ type: "record" });
        expect(meta !== undefined && "nullSafe" in meta).toBe(safe);
      }
    },
  );

  it("gives both objects the fields read off a name that is one of them", async () => {
    const reads = await bodyReadPerBranch(`
      declare function use(...values: unknown[]): void;
      export async function chart() {
        const res = await fetch("/chart");
        const body = await res.json();
        const shown = body.data ?? body.previous;
        use(shown?.title ?? "none", shown?.items);
      }
    `);

    const optional = (shape: object) => ({
      type: "union",
      variants: [shape, { type: "undefined" }],
    });
    const fields = record(
      { title: optional(unknown), items: optional(unknown) },
      { nullSafe: true },
    );
    const paths = [
      ["data", "title"],
      ["previous", "title"],
    ];
    expect(reads).toEqual([
      record(
        { data: optional(fields), previous: optional(fields) },
        { readsWithDefault: [{ paths }] },
      ),
    ]);
  });

  it.each([
    [
      "the condition of a `do ... while`",
      (body: string) => `let data; do { ${body} } while (data.next);`,
      optionalShape({ type: "unknown" }),
    ],
    [
      "the third part of a `for`",
      (body: string) => `let data; for (;; use(data.next)) { ${body} }`,
      unknown,
    ],
  ])(
    "puts a read in %s on no branch that ends in the body",
    async (_, loop, next) => {
      const reads = await bodyReadPerBranch(`
      declare function use(...values: unknown[]): void;
      export async function list() {
        ${loop(`
          const res = await fetch("/items");
          if (!res.ok) {
            const failed = await res.json();
            throw new Error(failed.error);
          }
          data = await res.json();
          use(data.items);
        `)}
      }
    `);

      expect(reads).toEqual([
        record({ error: unknown }),
        record({ items: unknown, next }),
      ]);
    },
  );

  it("doesn't put the reads of a loop under the status that a `break` tests", async () => {
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `
      declare function use(...values: unknown[]): void;
      export async function list() {
        while (true) {
          const res = await fetch("/items");
          if (res.status === 404) { break; }
          const data = await res.json();
          use(data.items);
        }
      }
    `,
    );
    const adapter = createTypeScriptAdapter({ project, frameworks: [webPack] });
    const [summary] = await adapter.extractAll();
    expect(summary?.transitions).toMatchObject([
      {
        conditions: [],
        isDefault: true,
        expectedInput: record({ json: record({ items: unknown }) }),
      },
    ]);
  });

  it("drops reads of fields the client sets first, while keeping reads before writes and read-modify-writes", async () => {
    const project = createProject();
    project.createSourceFile(
      "consumer.ts",
      `
      export async function setsFields(flag: boolean, dynamicKey: string, extra: Record<string, unknown>) {
        const res = await fetch("/item");
        const body: any = await res.json();
        const other: any = {};
        other.ignored = 1;
        Object.assign(other, { ignored: 1 });
        Object.assign(body);
        Object.assign(globalThis, { ignored: 1 });
        Object.assign(body, extra, { assignedKey: 1 });
        body.localTag = 1;
        body["bracketTag"] = 1;
        body[dynamicKey] = 1;
        body.count ??= 0;
        body.fallback ||= 0;
        body.meta = { inner: 1 };
        body.nested ??= {};
        if (flag) {
          body.branchTag = 1;
        }
        const readLater = () => body.callbackTag;
        body.callbackTag = 1;
        for (let i = 0; i < 2; i++) {
          if (i > 0) {
            void body.loopTag;
          }
          body.loopTag = 1;
        }
        return [
          body.title,
          body.localTag,
          body["bracketTag"],
          body.assignedKey,
          body.count,
          body.fallback,
          body.meta.inner,
          body.nested.missingInner,
          body.branchTag,
          readLater(),
        ];
      }

      export async function readsBeforeWrite() {
        const res = await fetch("/item");
        const body: any = await res.json();
        const before = body.readFirst;
        body.readFirst = 1;
        const beforeLoop = body.readBeforeLoop;
        for (let i = 0; i < 2; i++) {
          body.readBeforeLoop = 1;
        }
        body.selfRead = body.selfRead + 1;
        body.total += 1;
        return [before, beforeLoop, body.title];
      }
    `,
    );
    const adapter = createTypeScriptAdapter({ project, frameworks: [webPack] });
    const summaries = await adapter.extractAll();
    const byName = new Map(summaries.map((s) => [s.identity.name, s]));
    expect(byName.get("setsFields")?.transitions[0]?.expectedInput).toEqual(
      record({
        json: record({
          title: unknown,
          nested: record({ missingInner: unknown }),
        }),
      }),
    );
    expect(
      byName.get("readsBeforeWrite")?.transitions[0]?.expectedInput,
    ).toEqual(
      record({
        json: record({
          readFirst: unknown,
          readBeforeLoop: unknown,
          selfRead: unknown,
          total: unknown,
          title: unknown,
        }),
      }),
    );
  });

  it("records equality, inequality, and array includes tests on response body fields outside branch conditions", async () => {
    const webPack: PatternPack = {
      name: "fetch",
      protocol: "http",
      languages: ["typescript"],
      discovery: [],
      requestRecognizers: fetchRequests({ sends: "GET", url: { at: 0 } }),
      terminals: [
        { kind: "return", match: { type: "returnStatement" }, extraction: {} },
      ],
      inputMapping: { type: "positionalParams", params: [] },
      responseSemantics: [
        {
          name: "ok",
          access: "property",
          semantics: { type: "statusRange", min: 200, max: 299 },
        },
        { name: "json", access: "method", semantics: { type: "body" } },
      ],
    };
    const project = createProject();
    project.createSourceFile(
      "checks.ts",
      `
      declare function setAvailable(v: boolean): void;
      declare const dynamicTag: string;

      export function checkDomain() {
        fetch("/domain/validate").then(async (res) => {
          if (!res.ok) return;
          const data: any = await res.json();
          setAvailable(data.status === "available");
          setAvailable("available" === data.status);
          setAvailable(data.code !== 200);
          setAvailable(data.active == true);
          setAvailable(data.legacy != null);
          setAvailable(data.count > 0);
          setAvailable(["ready", "queued", dynamicTag].includes(data.phase));
        });
      }
    `,
    );
    const adapter = createTypeScriptAdapter({ project, frameworks: [webPack] });
    const summaries = await adapter.extractAll();
    const summary = summaries.find((s) => s.identity.name === "checkDomain");
    expect(summary && readHttpMetadata(summary)?.valueTests).toEqual([
      { path: ["status"], op: "eq", value: "available" },
      { path: ["code"], op: "neq", value: 200 },
      { path: ["active"], op: "eq", value: true },
      { path: ["phase"], op: "eq", value: "ready" },
      { path: ["phase"], op: "eq", value: "queued" },
    ]);
  });
});
