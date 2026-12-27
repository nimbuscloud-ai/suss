import { describe, expect, it } from "vitest";

import {
  runtimeConfigBinding,
  storageBinding,
  withRuntimeContractMetadata,
} from "@suss/behavioral-ir";

import { groundReferences } from "./grounding.js";
import { checkStorage, groundStorageAccesses } from "./storagePairing.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  Effect,
  Finding,
  Transition,
} from "@suss/behavioral-ir";
import type { ComparedPair } from "../pairing/comparedPair.js";
import type { UncheckedStore } from "./unreadStores.js";

function makeProvider(opts: {
  container: string | null;
  storageSystem?: string | null;
  scope?: string;
  accessPath?: string | null;
  fields: Array<{
    name: string;
    type?: string;
    nullable?: boolean;
    derived?: boolean;
    relationKey?: string[];
    joinContainer?: string;
  }>;
  physicalTable?: string;
  /** A SQL schema declares every field, so that is the default here. */
  fieldSet?: "exhaustive" | "partial" | "none";
  keyFields?: string[];
  recognition?: string;
}): BehavioralSummary {
  return {
    kind: "library",
    location: {
      file: "schema.prisma",
      range: { start: 1, end: 10 },
      exportName: null,
    },
    identity: {
      name: opts.container ?? "<unnamed>",
      exportPath: null,
      boundaryBinding: storageBinding({
        recognition: opts.recognition ?? "prisma",
        storageSystem:
          opts.storageSystem === undefined ? "postgresql" : opts.storageSystem,
        scope: opts.scope ?? "default",
        container: opts.container,
        accessPath: opts.accessPath ?? null,
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: {
      storageContract: {
        fieldSet: opts.fieldSet ?? "exhaustive",
        ...(opts.keyFields !== undefined
          ? { identifies: { kind: "keyFields", fields: opts.keyFields } }
          : {}),
        fields: opts.fields,
        ...(opts.physicalTable !== undefined
          ? { physicalTable: opts.physicalTable }
          : {}),
      },
    },
  };
}

function makeAccessSummary(opts: {
  name: string;
  file: string;
  accesses: Array<{
    container: string | null;
    recognition?: string;
    storageSystem?: string;
    scope?: string;
    accessPath?: string | null;
    kind: "read" | "write";
    fields: string[];
    selector?: string[];
    operation?: string;
    relationPath?: string[];
    relationKey?: true;
  }>;
}): BehavioralSummary {
  const transition: Transition = {
    id: "t0",
    conditions: [],
    output: { type: "return", value: null },
    effects: opts.accesses.map(
      (a): Effect => ({
        type: "interaction",
        binding: storageBinding({
          recognition: a.recognition ?? "test",
          storageSystem: a.storageSystem ?? "postgresql",
          scope: a.scope ?? "default",
          container: a.container,
          accessPath: a.accessPath ?? null,
        }) satisfies BoundaryBinding,
        interaction: {
          class: "storage-access",
          kind: a.kind,
          fields: a.fields,
          ...(a.selector !== undefined ? { selector: a.selector } : {}),
          ...(a.operation !== undefined ? { operation: a.operation } : {}),
          ...(a.relationPath !== undefined
            ? { relationPath: a.relationPath }
            : {}),
          ...(a.relationKey === true ? { relationKey: true } : {}),
        },
      }),
    ),
    location: { start: 5, end: 10 },
    isDefault: true,
  };
  return {
    kind: "handler",
    location: {
      file: opts.file,
      range: { start: 1, end: 20 },
      exportName: opts.name,
    },
    identity: {
      name: opts.name,
      exportPath: [opts.name],
      boundaryBinding: null,
    },
    inputs: [],
    transitions: [transition],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

describe("checkStorage", () => {
  it("keeps two services' same-named tables apart", () => {
    // Both services keep a users table under the scope "default", so
    // the pairing key alone puts them together and each schema used to
    // check the other service's queries.
    const provider = {
      ...makeProvider({ container: "users", fields: [{ name: "id" }] }),
      location: {
        file: "billing/schema.prisma",
        range: { start: 1, end: 10 },
        exportName: null,
        workspace: "billing",
      },
    };
    const access = {
      ...makeAccessSummary({
        name: "readProfile",
        file: "identity/src/handler.ts",
        accesses: [{ container: "users", kind: "read", fields: ["email"] }],
      }),
      location: {
        file: "identity/src/handler.ts",
        range: { start: 1, end: 20 },
        exportName: "readProfile",
        workspace: "identity",
      },
    };
    expect(
      checkStorage([provider, access]).filter(
        (f) => f.kind === "boundaryFieldUnknown",
      ),
    ).toEqual([]);
  });

  it("still pairs a schema and a query inside one service", () => {
    const provider = {
      ...makeProvider({ container: "users", fields: [{ name: "id" }] }),
      location: {
        file: "billing/schema.prisma",
        range: { start: 1, end: 10 },
        exportName: null,
        workspace: "billing",
      },
    };
    const access = {
      ...makeAccessSummary({
        name: "readProfile",
        file: "billing/src/handler.ts",
        accesses: [{ container: "users", kind: "read", fields: ["email"] }],
      }),
      location: {
        file: "billing/src/handler.ts",
        range: { start: 1, end: 20 },
        exportName: "readProfile",
        workspace: "billing",
      },
    };
    const findings = checkStorage([provider, access]).filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toContain("email");
  });

  it("pairs nothing when the access states no table", () => {
    // A drizzle query whose table declaration the reader could not
    // settle. Pairing it by source text would check it against a
    // schema table that merely spells the same way.
    const provider = makeProvider({
      container: "users",
      fields: [{ name: "id" }, { name: "email" }],
    });
    const consumer = makeAccessSummary({
      name: "readMystery",
      file: "src/handler.ts",
      accesses: [{ container: null, kind: "read", fields: ["nonsense"] }],
    });
    const findings = checkStorage([provider, consumer]);
    expect(findings.filter((f) => f.kind === "boundaryFieldUnknown")).toEqual(
      [],
    );
  });

  it("claims no access when the provider states no table", () => {
    const provider = makeProvider({
      container: null,
      fields: [{ name: "id" }],
    });
    const consumer = makeAccessSummary({
      name: "readUsers",
      file: "src/handler.ts",
      accesses: [{ container: "users", kind: "read", fields: ["nonsense"] }],
    });
    expect(checkStorage([provider, consumer])).toEqual([]);
  });

  it("emits storageReadFieldUnknown when code reads an undeclared field", () => {
    const findings = checkStorage([
      makeProvider({
        container: "User",
        fields: [{ name: "id" }, { name: "email" }],
      }),
      makeAccessSummary({
        name: "getUser",
        file: "src/getUser.ts",
        accesses: [
          { container: "User", kind: "read", fields: ["email", "deltedAt"] },
        ],
      }),
    ]);
    const unknown = findings.filter(
      (f) => f.kind === "boundaryFieldUnknown" && f.aspect === "read",
    );
    expect(unknown).toHaveLength(1);
    expect(unknown[0].severity).toBe("error");
    expect(unknown[0].description).toContain("deltedAt");
    expect(unknown[0].description).toContain("User");
  });

  it("says nothing about an undeclared field when the contract declares only some of them", () => {
    const findings = checkStorage([
      makeProvider({
        container: "Orders",
        storageSystem: "aws.dynamodb",
        fieldSet: "partial",
        fields: [{ name: "pk" }, { name: "sk" }],
      }),
      makeAccessSummary({
        name: "getOrder",
        file: "src/getOrder.ts",
        accesses: [
          {
            container: "Orders",
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["pk", "shippedAt"],
          },
        ],
      }),
    ]);
    expect(findings.filter((f) => f.kind === "boundaryFieldUnknown")).toEqual(
      [],
    );
  });

  it("leaves a query against the table alone when only an index declares the field", () => {
    const findings = checkStorage([
      makeProvider({
        container: "Orders",
        storageSystem: "aws.dynamodb",
        accessPath: "byCustomer",
        fields: [{ name: "customerId" }],
      }),
      makeAccessSummary({
        name: "listOrders",
        file: "src/listOrders.ts",
        accesses: [
          {
            container: "Orders",
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["customerId", "orderId"],
          },
        ],
      }),
    ]);
    expect(findings.filter((f) => f.kind === "boundaryFieldUnknown")).toEqual(
      [],
    );
  });

  it("checks a query through an index against that index's own fields", () => {
    const findings = checkStorage([
      makeProvider({
        container: "Orders",
        storageSystem: "aws.dynamodb",
        accessPath: "byCustomer",
        fields: [{ name: "customerId" }],
      }),
      makeAccessSummary({
        name: "listByCustomer",
        file: "src/listByCustomer.ts",
        accesses: [
          {
            container: "Orders",
            storageSystem: "aws.dynamodb",
            accessPath: "byCustomer",
            kind: "read",
            fields: ["customerId", "orderId"],
          },
        ],
      }),
    ]);
    const unknown = findings.filter((f) => f.kind === "boundaryFieldUnknown");
    expect(unknown).toHaveLength(1);
    expect(unknown[0].description).toContain("orderId");
    expect(unknown[0].description).toContain("Orders#byCustomer");
  });

  it("pairs an access that spells a name the template builds at deploy time", () => {
    // Nothing reports the read field, since a table's contract is
    // partial. The two sides meeting shows in the declared key being
    // read rather than sitting unused.
    const findings = checkStorage([
      makeProvider({
        container: "OrdersTable",
        storageSystem: "aws.dynamodb",
        fieldSet: "partial",
        physicalTable: "{StageName}-orders-v1",
        fields: [{ name: "orderId" }],
      }),
      makeAccessSummary({
        name: "getOrder",
        file: "src/getOrder.ts",
        accesses: [
          {
            container: "prod-orders-v1",
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["orderId", "shippedAt"],
          },
        ],
      }),
    ]);

    expect(findings).toEqual([]);
  });

  it("leaves an access alone whose name the template's pattern does not fit", () => {
    const findings = checkStorage([
      makeProvider({
        container: "OrdersTable",
        storageSystem: "aws.dynamodb",
        fieldSet: "partial",
        physicalTable: "{StageName}-orders-v1",
        fields: [{ name: "orderId" }],
      }),
      makeAccessSummary({
        name: "getInvoice",
        file: "src/getInvoice.ts",
        accesses: [
          {
            container: "prod-invoices-v1",
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["invoiceId"],
          },
        ],
      }),
    ]);

    // The point is that the access is not attributed to this table.
    // Nothing reaches the table in this run, so it says nothing about
    // its fields either.
    expect(findings).toEqual([]);
  });

  it("reports a query that picks items by something the container does not key on", () => {
    const findings = checkStorage([
      makeProvider({
        container: "Orders",
        storageSystem: "aws.dynamodb",
        fieldSet: "partial",
        keyFields: ["orderId"],
        fields: [{ name: "orderId" }],
      }),
      makeAccessSummary({
        name: "byCustomer",
        file: "src/byCustomer.ts",
        accesses: [
          {
            container: "Orders",
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["*"],
            selector: ["customerId"],
          },
        ],
      }),
    ]);

    const mismatch = findings.filter(
      (f) => f.kind === "boundarySelectorMismatch",
    );
    expect(mismatch).toHaveLength(1);
    expect(mismatch[0].severity).toBe("error");
    expect(mismatch[0].description).toContain("customerId");
  });

  it("says nothing about a query that keys on what the container keys on", () => {
    const findings = checkStorage([
      makeProvider({
        container: "Orders",
        storageSystem: "aws.dynamodb",
        fieldSet: "partial",
        keyFields: ["orderId", "placedAt"],
        fields: [{ name: "orderId" }, { name: "placedAt" }],
      }),
      makeAccessSummary({
        name: "recent",
        file: "src/recent.ts",
        accesses: [
          {
            container: "Orders",
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["*"],
            selector: ["orderId", "placedAt"],
          },
        ],
      }),
    ]);

    expect(
      findings.filter((f) => f.kind === "boundarySelectorMismatch"),
    ).toEqual([]);
  });

  it("claims nothing about a selector when the contract does not say what identifies an item", () => {
    const findings = checkStorage([
      makeProvider({
        container: "users",
        fields: [{ name: "id" }, { name: "email" }],
      }),
      makeAccessSummary({
        name: "readUser",
        file: "src/readUser.ts",
        accesses: [
          {
            container: "users",
            kind: "read",
            fields: ["email"],
            selector: ["email"],
          },
        ],
      }),
    ]);

    expect(
      findings.filter((f) => f.kind === "boundarySelectorMismatch"),
    ).toEqual([]);
  });

  it("emits storageWriteFieldUnknown when code writes an undeclared field", () => {
    const findings = checkStorage([
      makeProvider({
        container: "User",
        fields: [{ name: "id" }, { name: "email" }],
      }),
      makeAccessSummary({
        name: "createUser",
        file: "src/createUser.ts",
        accesses: [
          { container: "User", kind: "write", fields: ["email", "role"] },
        ],
      }),
    ]);
    const unknown = findings.filter(
      (f) => f.kind === "boundaryFieldUnknown" && f.aspect === "write",
    );
    expect(unknown).toHaveLength(1);
    expect(unknown[0].description).toContain("role");
  });

  it("emits storageFieldUnused for fields no caller touches", () => {
    const findings = checkStorage([
      makeProvider({
        container: "User",
        fields: [{ name: "id" }, { name: "email" }, { name: "deletedAt" }],
      }),
      makeAccessSummary({
        name: "h",
        file: "src/h.ts",
        accesses: [
          { container: "User", kind: "read", fields: ["id", "email"] },
        ],
      }),
    ]);
    const unused = findings.filter(
      (f) => f.kind === "boundaryFieldUnused" && f.aspect === undefined,
    );
    expect(unused).toHaveLength(1);
    expect(unused[0].description).toContain("deletedAt");
    expect(unused[0].description).toContain(
      "suss counts a column as read only when a query selects it",
    );
    expect(unused[0].severity).toBe("warning");
  });

  it("leaves a field the store serves without keeping it out of both checks", () => {
    const findings = checkStorage([
      makeProvider({
        container: "User",
        fields: [
          { name: "id" },
          { name: "email" },
          { name: "posts", derived: true },
        ],
      }),
      makeAccessSummary({
        name: "h",
        file: "src/h.ts",
        accesses: [
          { container: "User", kind: "read", fields: ["id", "email"] },
        ],
      }),
    ]);

    expect(
      findings.filter((f) => f.description.includes("posts")),
    ).toHaveLength(0);
  });

  it("emits storageWriteOnlyField when a field is written but never read", () => {
    const findings = checkStorage([
      makeProvider({
        container: "User",
        fields: [{ name: "id" }, { name: "lastLoginAt" }],
      }),
      makeAccessSummary({
        name: "recordLogin",
        file: "src/recordLogin.ts",
        accesses: [
          { container: "User", kind: "write", fields: ["lastLoginAt"] },
        ],
      }),
      makeAccessSummary({
        name: "getUser",
        file: "src/getUser.ts",
        accesses: [{ container: "User", kind: "read", fields: ["id"] }],
      }),
    ]);
    const writeOnly = findings.filter(
      (f) => f.kind === "boundaryFieldUnused" && f.aspect === "read",
    );
    expect(writeOnly).toHaveLength(1);
    expect(writeOnly[0].description).toContain("lastLoginAt");
    expect(writeOnly[0].description).toContain("the queries don't read it");
    expect(writeOnly[0].description).toContain(
      "before you treat the write as pointless",
    );
  });

  it("gives the fields of one store that no query reads one cause, so they print as one group", () => {
    const findings = checkStorage([
      makeProvider({
        container: "LinkedAccount",
        fields: [
          { name: "id" },
          { name: "accessToken" },
          { name: "refreshToken" },
        ],
      }),
      makeAccessSummary({
        name: "saveTokens",
        file: "src/saveTokens.ts",
        accesses: [
          {
            container: "LinkedAccount",
            kind: "write",
            fields: ["accessToken", "refreshToken"],
          },
        ],
      }),
    ]);
    const unused = findings.filter((f) => f.kind === "boundaryFieldUnused");

    expect(unused).toHaveLength(3);
    expect(new Set(unused.map((f) => f.causes?.[0]?.key))).toEqual(
      new Set(["store postgresql:LinkedAccount"]),
    );
    expect(unused[0]?.causes?.[0]?.description).toBe(
      "the queries here don't read 3 of the fields LinkedAccount declares. A library that reads the table where suss cannot see it, such as an auth adapter, would explain all of them",
    );
  });

  it("gives one unused field of a store no cause of its own", () => {
    const findings = checkStorage([
      makeProvider({
        container: "User",
        fields: [{ name: "id" }, { name: "lastLoginAt" }],
      }),
      makeAccessSummary({
        name: "recordLogin",
        file: "src/recordLogin.ts",
        accesses: [
          { container: "User", kind: "write", fields: ["lastLoginAt"] },
        ],
      }),
      makeAccessSummary({
        name: "getUser",
        file: "src/getUser.ts",
        accesses: [{ container: "User", kind: "read", fields: ["id"] }],
      }),
    ]);

    expect(
      findings.filter((f) => f.kind === "boundaryFieldUnused")[0]?.causes,
    ).toBeUndefined();
  });

  it("counts a column a query filters on as read, on a write as well as a read", () => {
    const findings = checkStorage([
      makeProvider({
        container: "ResetToken",
        fields: [
          { name: "token" },
          { name: "expires" },
          { name: "issuedBy" },
          { name: "note" },
        ],
      }),
      makeAccessSummary({
        name: "issueToken",
        file: "src/issueToken.ts",
        accesses: [
          {
            container: "ResetToken",
            kind: "write",
            fields: ["token", "expires", "issuedBy", "note"],
          },
        ],
      }),
      makeAccessSummary({
        name: "redeemToken",
        file: "src/redeemToken.ts",
        accesses: [
          {
            container: "ResetToken",
            kind: "read",
            fields: ["token"],
            selector: ["token", "expires"],
          },
        ],
      }),
      makeAccessSummary({
        name: "revokeTokens",
        file: "src/revokeTokens.ts",
        // deleteMany({ where: { issuedBy } }) picks rows by issuedBy
        accesses: [
          {
            container: "ResetToken",
            kind: "write",
            fields: ["*"],
            selector: ["issuedBy"],
          },
        ],
      }),
    ]);
    const writeOnly = findings.filter(
      (f) => f.kind === "boundaryFieldUnused" && f.aspect === "read",
    );
    expect(writeOnly.map((f) => f.description)).toEqual([
      expect.stringContaining('ResetToken declares "note"'),
    ]);
    expect(writeOnly[0].description).toContain(
      "only when a query selects it or filters on it",
    );
  });

  it("suppresses unused-column checks when ANY caller uses default-shape reads", () => {
    const findings = checkStorage([
      makeProvider({
        container: "User",
        fields: [{ name: "id" }, { name: "email" }, { name: "deletedAt" }],
      }),
      makeAccessSummary({
        name: "getUserAll",
        file: "src/getUserAll.ts",
        // findUnique({ where: { id } }): no select → reads ALL fields
        accesses: [{ container: "User", kind: "read", fields: ["*"] }],
      }),
    ]);
    expect(
      findings.filter(
        (f) => f.kind === "boundaryFieldUnused" && f.aspect === undefined,
      ),
    ).toEqual([]);
  });

  it("default-shape reads do NOT fire field-unknown findings", () => {
    const findings = checkStorage([
      makeProvider({ container: "User", fields: [{ name: "id" }] }),
      makeAccessSummary({
        name: "h",
        file: "src/h.ts",
        accesses: [{ container: "User", kind: "read", fields: ["*"] }],
      }),
    ]);
    expect(
      findings.filter(
        (f) => f.kind === "boundaryFieldUnknown" && f.aspect === "read",
      ),
    ).toEqual([]);
  });

  it("pairs SQL-name accesses against a model with a physicalTable alias", () => {
    // A Prisma model `User` mapped to the SQL table "users"
    // (@@map). A Drizzle-style consumer speaks the SQL name. The
    // alias makes them the same boundary: the undeclared-column
    // read fires, and `email` counts as read (not unused).
    const findings = checkStorage([
      makeProvider({
        container: "User",
        physicalTable: "users",
        fields: [{ name: "id" }, { name: "email" }],
      }),
      makeAccessSummary({
        name: "listUsers",
        file: "src/list.ts",
        accesses: [
          {
            container: "users",
            kind: "read",
            fields: ["email", "nonExistent"],
          },
          { container: "User", kind: "read", fields: ["id"] },
        ],
      }),
    ]);
    const unknownReads = findings.filter(
      (f) => f.kind === "boundaryFieldUnknown" && f.aspect === "read",
    );
    expect(unknownReads).toHaveLength(1);
    expect(unknownReads[0].description).toContain("nonExistent");
    // Both channels' reads count toward usage. Nothing is unused.
    expect(findings.filter((f) => f.kind === "boundaryFieldUnused")).toEqual(
      [],
    );
  });

  it("scopes accesses by (storageSystem, scope, table)", () => {
    const findings = checkStorage([
      makeProvider({
        container: "User",
        scope: "auth",
        fields: [{ name: "id" }],
      }),
      // Same table name, different scope, should NOT pair as a
      // read-field-unknown finding even though "nonExistent" isn't
      // declared on the auth-scope provider.
      makeAccessSummary({
        name: "h",
        file: "src/h.ts",
        accesses: [
          {
            container: "User",
            scope: "billing",
            kind: "read",
            fields: ["nonExistent"],
          },
        ],
      }),
    ]);
    // The auth-scope provider's "id" column WILL show up as
    // storageFieldUnused (no in-scope reader), which is the right
    // behaviour. Just assert the cross-scope read didn't produce a
    // field-unknown finding.
    expect(
      findings.filter(
        (f) => f.kind === "boundaryFieldUnknown" && f.aspect === "read",
      ),
    ).toEqual([]);
  });

  it("pairs an access with a declared store whose engine nobody settled", () => {
    const compared: ComparedPair[] = [];
    checkStorage(
      [
        makeProvider({
          container: "accounts",
          storageSystem: null,
          fields: [{ name: "id" }],
        }),
        makeAccessSummary({
          name: "listAccounts",
          file: "src/accounts.ts",
          accesses: [{ container: "accounts", kind: "read", fields: ["id"] }],
        }),
      ],
      undefined,
      compared,
    );

    expect(compared.map((pair) => pair.key)).toEqual([
      "<unknown engine>:accounts",
    ]);
  });

  it("gives the access to the store that states the engine it speaks", () => {
    const compared: ComparedPair[] = [];
    checkStorage(
      [
        makeProvider({
          container: "accounts",
          storageSystem: null,
          fields: [{ name: "id" }],
        }),
        makeProvider({
          container: "accounts",
          storageSystem: "postgresql",
          fields: [{ name: "id" }],
        }),
        makeAccessSummary({
          name: "listAccounts",
          file: "src/accounts.ts",
          accesses: [{ container: "accounts", kind: "read", fields: ["id"] }],
        }),
      ],
      undefined,
      compared,
    );

    expect(compared.map((pair) => pair.key)).toEqual(["postgresql:accounts"]);
  });

  it("leaves out a store declared on another engine than the access speaks", () => {
    const compared: ComparedPair[] = [];
    checkStorage(
      [
        makeProvider({
          container: "accounts",
          storageSystem: null,
          fields: [{ name: "id" }],
        }),
        makeProvider({
          container: "accounts",
          storageSystem: "mysql",
          fields: [{ name: "id" }],
        }),
        makeAccessSummary({
          name: "listAccounts",
          file: "src/accounts.ts",
          accesses: [{ container: "accounts", kind: "read", fields: ["id"] }],
        }),
      ],
      undefined,
      compared,
    );

    expect(compared.map((pair) => pair.key)).toEqual([
      "<unknown engine>:accounts",
    ]);
  });

  it("reports two stores with no engine and one name as an even contest", () => {
    const compared: ComparedPair[] = [];
    const findings = checkStorage(
      [
        makeProvider({
          container: "accounts",
          storageSystem: null,
          fields: [{ name: "id" }],
          physicalTable: "{Env}-accounts-blue",
        }),
        makeProvider({
          container: "accounts",
          storageSystem: null,
          fields: [{ name: "id" }],
          physicalTable: "prod-accounts-{Colour}",
        }),
        makeAccessSummary({
          name: "listAccounts",
          file: "src/accounts.ts",
          accesses: [
            { container: "prod-accounts-blue", kind: "read", fields: ["id"] },
          ],
        }),
      ],
      undefined,
      compared,
    );

    expect(compared).toEqual([]);
    expect(findings.filter((f) => f.kind === "ambiguousProvider")).toHaveLength(
      1,
    );
  });

  describe("two libraries declaring one table", () => {
    const declarations = [
      makeProvider({
        container: "accounts",
        recognition: "prisma",
        fields: [{ name: "id" }],
      }),
      makeProvider({
        container: "accounts",
        recognition: "@suss/framework-drizzle",
        fields: [{ name: "id" }, { name: "nickname" }],
      }),
    ];

    it("gives the access to the declaration its own library read", () => {
      const findings = checkStorage([
        ...declarations,
        makeAccessSummary({
          name: "listAccounts",
          file: "src/accounts.ts",
          accesses: [
            {
              container: "accounts",
              recognition: "@suss/framework-drizzle",
              kind: "read",
              fields: ["id", "nickname"],
            },
          ],
        }),
      ]);

      expect(findings).toEqual([]);
    });

    it("checks an access no declaration's library recorded against both", () => {
      const findings = checkStorage([
        ...declarations,
        makeAccessSummary({
          name: "listAccounts",
          file: "src/accounts.ts",
          accesses: [
            { container: "accounts", kind: "read", fields: ["id", "nickname"] },
          ],
        }),
      ]);

      expect(findings.map((f) => f.kind)).toEqual(["boundaryFieldUnknown"]);
    });
  });

  it("multi-table accesses (joins) emit per-table findings", () => {
    const findings = checkStorage([
      makeProvider({ container: "User", fields: [{ name: "email" }] }),
      makeProvider({ container: "Order", fields: [{ name: "id" }] }),
      makeAccessSummary({
        name: "h",
        file: "src/h.ts",
        accesses: [
          { container: "User", kind: "read", fields: ["email", "deltedAt"] },
          { container: "Order", kind: "read", fields: ["id", "total"] },
        ],
      }),
    ]);
    const unknown = findings.filter(
      (f) => f.kind === "boundaryFieldUnknown" && f.aspect === "read",
    );
    expect(unknown).toHaveLength(2);
    const descriptions = unknown.map((f) => f.description).join("\n");
    expect(descriptions).toContain("deltedAt");
    expect(descriptions).toContain("total");
  });

  it("emits no findings when reads + writes match the schema exactly", () => {
    const findings = checkStorage([
      makeProvider({
        container: "User",
        fields: [{ name: "id" }, { name: "email" }],
      }),
      makeAccessSummary({
        name: "create",
        file: "src/create.ts",
        accesses: [
          { container: "User", kind: "write", fields: ["id", "email"] },
        ],
      }),
      makeAccessSummary({
        name: "read",
        file: "src/read.ts",
        accesses: [
          { container: "User", kind: "read", fields: ["id", "email"] },
        ],
      }),
    ]);
    expect(findings).toEqual([]);
  });
});

describe("an access whose unit was told which store to reach", () => {
  /** A wrapper that takes the table as an argument and reads from it. */
  function wrapper(): BehavioralSummary {
    const summary = makeAccessSummary({
      name: "readRow",
      file: "src/storage.ts",
      accesses: [
        { container: "{location.table}", kind: "read", fields: ["email"] },
      ],
    });
    return {
      ...summary,
      identity: { ...summary.identity, id: "repo::src/storage.ts::readRow" },
      inputs: [
        {
          type: "parameter",
          name: "location",
          position: 0,
          role: null,
          shape: null,
        },
      ],
    };
  }

  /** A unit that calls the wrapper and says which table. */
  function caller(table: unknown): BehavioralSummary {
    const summary = makeAccessSummary({
      name: "listUsers",
      file: "src/handler.ts",
      accesses: [],
    });
    return {
      ...summary,
      transitions: [
        {
          id: "t0",
          conditions: [],
          output: { type: "return", value: null },
          effects: [
            {
              type: "invocation",
              callee: "readRow",
              summary: "repo::src/storage.ts::readRow",
              args: [{ kind: "object", fields: { table } }],
              async: true,
            },
          ],
          location: { start: 5, end: 10 },
          isDefault: true,
        },
      ],
    };
  }

  it("pairs the wrapper against the table its caller passed", () => {
    const provider = makeProvider({
      container: "users",
      fields: [{ name: "id" }],
    });
    const findings = checkStorage([
      provider,
      wrapper(),
      caller({ kind: "string", value: "users" }),
    ]).filter((f) => f.kind === "boundaryFieldUnknown");

    expect(findings).toHaveLength(1);
    expect(findings[0]?.description).toContain("email");
  });

  it("reads a table a caller builds at deploy time as the same pattern", () => {
    const provider = makeProvider({
      container: "{stage}-users",
      fields: [{ name: "id" }],
    });
    const findings = checkStorage([
      provider,
      wrapper(),
      caller({ kind: "template", sourceText: "`${stage}-users`" }),
    ]).filter((f) => f.kind === "boundaryFieldUnknown");

    expect(findings).toHaveLength(1);
  });

  it("pairs with nothing when the caller passes a table nobody can settle", () => {
    const provider = makeProvider({
      container: "users",
      fields: [{ name: "id" }],
    });

    expect(
      checkStorage([
        provider,
        wrapper(),
        caller({ kind: "identifier", name: "whicheverTable" }),
      ]).filter((f) => f.kind === "boundaryFieldUnknown"),
    ).toEqual([]);
  });

  it("lists the read as unchecked until every caller passes a table suss can read", () => {
    const users = makeProvider({
      container: "users",
      fields: [{ name: "id" }],
    });
    const literal = caller({ kind: "string", value: "users" });
    const unread = caller({ kind: "identifier", name: "whicheverTable" });
    const uncheckedWith = (...callers: BehavioralSummary[]): string[] => {
      const unchecked: UncheckedStore[] = [];
      checkStorage(
        [users, wrapper(), ...callers],
        undefined,
        undefined,
        unchecked,
      );
      return unchecked.map(({ store }) => store);
    };

    expect(uncheckedWith(literal)).toEqual([]);
    expect(uncheckedWith()).toEqual(["postgresql:{location.table}"]);
    expect(uncheckedWith(unread)).toEqual(["postgresql:{location.table}"]);
    expect(uncheckedWith(literal, unread)).toEqual([
      "postgresql:{location.table}",
    ]);
  });

  it("pairs with nothing when nobody calls the wrapper", () => {
    const provider = makeProvider({
      container: "users",
      fields: [{ name: "id" }],
    });

    expect(
      checkStorage([provider, wrapper()]).filter(
        (f) => f.kind === "boundaryFieldUnknown",
      ),
    ).toEqual([]);
  });

  it("reports the grounded pair with the caller that supplied the name", () => {
    const provider = makeProvider({
      container: "users",
      fields: [{ name: "id" }],
    });
    const grounded = groundStorageAccesses([
      provider,
      wrapper(),
      caller({ kind: "string", value: "users" }),
    ]);
    const access = grounded.accesses.find(
      (record) => record.container === "{location.table}",
    );

    expect(access?.reached).toHaveLength(1);
    expect(access?.reached[0]?.name).toBe("users");
    expect(access?.reached[0]?.groundedBy?.role).toBe("caller");
    expect(access?.reached[0]?.groundedBy?.summary.identity.name).toBe(
      "listUsers",
    );
    expect(access?.providers.map((p) => p.identity.name)).toEqual(["users"]);
  });

  it("says a caller's argument would ground a reference nobody settles", () => {
    const grounded = groundStorageAccesses([wrapper()]).accesses;

    expect(grounded).toHaveLength(1);
    expect(grounded[0]?.reached).toEqual([]);
    expect(grounded[0]?.ungrounded).toEqual({ variable: null });
  });

  it("reaches one name when two callers pass the same table", () => {
    const second = caller({ kind: "string", value: "users" });
    second.identity = { ...second.identity, name: "countUsers" };
    second.location = { ...second.location, file: "src/report.ts" };
    const grounded = groundStorageAccesses([
      wrapper(),
      caller({ kind: "string", value: "users" }),
      second,
    ]).accesses;

    expect(grounded[0]?.reached.map((r) => r.name)).toEqual(["users"]);
  });

  it("skips an access whose container nobody could read", () => {
    const grounded = groundStorageAccesses([
      makeAccessSummary({
        name: "readSomething",
        file: "src/somewhere.ts",
        accesses: [{ container: null, kind: "read", fields: [] }],
      }),
    ]);

    expect(grounded.accesses).toEqual([]);
  });

  it("grounds nothing for a null reference, and no variable either", () => {
    const unit = wrapper();
    const grounding = groundReferences([unit]);

    expect(grounding.groundedNamesFor(unit, null)).toEqual([]);
    expect(grounding.namesFor(unit, null)).toEqual([]);
    expect(grounding.variableFor(unit, null)).toBeNull();
  });

  it("keeps namesFor unique when one caller says the table twice", () => {
    const unit = wrapper();
    const once = caller({ kind: "string", value: "users" });
    const twice = {
      ...once,
      transitions: [once.transitions[0], { ...once.transitions[0], id: "t1" }],
    };
    const grounding = groundReferences([unit, twice]);
    const reference = { root: "location", fields: ["table"] };

    expect(grounding.groundedNamesFor(unit, reference)).toHaveLength(1);
    expect(grounding.namesFor(unit, reference)).toEqual(["users"]);
  });

  it("leaves a reference alone whose root is no parameter of the unit", () => {
    const unit = wrapper();
    const grounding = groundReferences([
      unit,
      caller({ kind: "string", value: "users" }),
    ]);

    expect(
      grounding.namesFor(unit, { root: "settings", fields: ["table"] }),
    ).toEqual([]);
  });

  it("gets nothing from a caller that passes one string for the location", () => {
    const unit = wrapper();
    const flat = caller({ kind: "string", value: "users" });
    flat.transitions = [
      {
        ...flat.transitions[0],
        effects: [
          {
            type: "invocation",
            callee: "readRow",
            summary: "repo::src/storage.ts::readRow",
            args: [{ kind: "string", value: "users" }],
            async: true,
          },
        ],
      },
    ];
    const grounding = groundReferences([unit, flat]);

    expect(
      grounding.namesFor(unit, { root: "location", fields: ["table"] }),
    ).toEqual([]);
  });

  it("reads a location a Python or Ruby caller passes as a keyword argument", () => {
    const unit = wrapper();
    const keyword = caller({ kind: "string", value: "users" });
    keyword.transitions = [
      {
        ...keyword.transitions[0],
        effects: [
          {
            type: "invocation",
            callee: "read_row",
            summary: "repo::src/storage.ts::readRow",
            args: [
              { kind: "identifier", name: "*extra" },
              {
                kind: "keywords",
                fields: { location: { kind: "string", value: "users" } },
              },
            ],
            async: false,
          },
        ],
      },
    ];
    const grounding = groundReferences([unit, keyword]);

    expect(grounding.namesFor(unit, { root: "location", fields: [] })).toEqual([
      "users",
    ]);
  });
});

describe("an index that copies part of an item", () => {
  /** What terraform says an INCLUDE index can serve. */
  function narrowIndex(): BehavioralSummary {
    return makeProvider({
      container: "ledger-v2",
      storageSystem: "aws.dynamodb",
      accessPath: "by-tenant-v2",
      fieldSet: "exhaustive",
      keyFields: ["tenant_id", "created_at"],
      fields: [
        { name: "tenant_id" },
        { name: "created_at" },
        { name: "entry_id" },
        { name: "status" },
        { name: "headline" },
      ],
    });
  }

  it("reports a query that reads a field the index does not copy", () => {
    const feed = makeAccessSummary({
      name: "recentForTenant",
      file: "src/feed.ts",
      accesses: [
        {
          container: "ledger-v2",
          storageSystem: "aws.dynamodb",
          accessPath: "by-tenant-v2",
          kind: "read",
          fields: ["status", "headline", "receipt_id"],
          selector: ["tenant_id"],
        },
      ],
    });
    const findings = checkStorage([narrowIndex(), feed]).filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );

    expect(findings).toHaveLength(1);
    expect(findings[0]?.description).toContain("receipt_id");
  });

  it("says nothing when the query reads only what the index copies", () => {
    const feed = makeAccessSummary({
      name: "recentForTenant",
      file: "src/feed.ts",
      accesses: [
        {
          container: "ledger-v2",
          storageSystem: "aws.dynamodb",
          accessPath: "by-tenant-v2",
          kind: "read",
          fields: ["status", "headline"],
          selector: ["tenant_id"],
        },
      ],
    });

    expect(
      checkStorage([narrowIndex(), feed]).filter(
        (f) => f.kind === "boundaryFieldUnknown",
      ),
    ).toEqual([]);
  });

  it("leaves a read of the table itself alone, since any attribute may be there", () => {
    const table = makeProvider({
      container: "ledger-v2",
      storageSystem: "aws.dynamodb",
      fieldSet: "partial",
      keyFields: ["entry_id", "created_at"],
      fields: [{ name: "entry_id" }, { name: "created_at" }],
    });
    const byId = makeAccessSummary({
      name: "readEdition",
      file: "src/edition.ts",
      accesses: [
        {
          container: "ledger-v2",
          storageSystem: "aws.dynamodb",
          kind: "read",
          fields: ["receipt_id"],
          selector: ["entry_id"],
        },
      ],
    });

    expect(
      checkStorage([table, byId]).filter(
        (f) => f.kind === "boundaryFieldUnknown",
      ),
    ).toEqual([]);
  });
});

describe("a read of whole items through an index that copies part of one", () => {
  it("reports it, since the store sends what it has and says nothing", () => {
    const index = makeProvider({
      container: "ledger-v2",
      storageSystem: "aws.dynamodb",
      accessPath: "by-tenant-v2",
      fieldSet: "exhaustive",
      keyFields: ["tenant_id"],
      fields: [{ name: "tenant_id" }, { name: "status" }],
    });
    const feed = makeAccessSummary({
      name: "recentForTenant",
      file: "src/feed.ts",
      accesses: [
        {
          container: "ledger-v2",
          storageSystem: "aws.dynamodb",
          accessPath: "by-tenant-v2",
          kind: "read",
          fields: ["*"],
          selector: ["tenant_id"],
        },
      ],
    });
    const findings = checkStorage([index, feed]).filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );

    expect(findings).toHaveLength(1);
    expect(findings[0]?.description).toContain("whole items");
  });

  it("leaves a whole-item read of a table alone", () => {
    const table = makeProvider({
      container: "users",
      fields: [{ name: "id" }, { name: "email" }],
    });
    const all = makeAccessSummary({
      name: "listUsers",
      file: "src/users.ts",
      accesses: [{ container: "users", kind: "read", fields: ["*"] }],
    });

    expect(
      checkStorage([table, all]).filter(
        (f) => f.kind === "boundaryFieldUnknown",
      ),
    ).toEqual([]);
  });
});

describe("a run with a contract and no code against it", () => {
  it("says nothing about which fields go unused, since it saw no code", () => {
    const table = makeProvider({
      container: "users",
      fields: [{ name: "id" }, { name: "email" }],
    });

    expect(checkStorage([table])).toEqual([]);
  });

  it("says nothing about a store this run has no code for", () => {
    const untouched = makeProvider({
      container: "audit_log",
      fields: [{ name: "id" }],
    });
    const users = makeProvider({
      container: "users",
      fields: [{ name: "id" }],
    });
    const reader = makeAccessSummary({
      name: "readUser",
      file: "src/users.ts",
      accesses: [{ container: "users", kind: "read", fields: ["id"] }],
    });

    expect(
      checkStorage([untouched, users, reader]).filter((f) =>
        f.description.includes("audit_log"),
      ),
    ).toEqual([]);
  });

  it("still says a field goes unused when code reaches the store", () => {
    const table = makeProvider({
      container: "users",
      fields: [{ name: "id" }, { name: "email" }],
    });
    const reader = makeAccessSummary({
      name: "readUser",
      file: "src/users.ts",
      accesses: [{ container: "users", kind: "read", fields: ["id"] }],
    });
    const unused = checkStorage([table, reader]).filter(
      (f) => f.kind === "boundaryFieldUnused",
    );

    expect(unused).toHaveLength(1);
    expect(unused[0]?.description).toContain("email");
  });
});

describe("a read written under another table's query", () => {
  /** An article, with the relation a comment query is written under. */
  function article(): BehavioralSummary {
    return makeProvider({
      container: "Article",
      fields: [
        { name: "id" },
        { name: "slug" },
        { name: "comments", type: "Comment[]", derived: true },
      ],
    });
  }

  function comment(): BehavioralSummary {
    return makeProvider({
      container: "Comment",
      fields: [
        { name: "id" },
        { name: "body" },
        { name: "authorId" },
        { name: "author", type: "User", derived: true },
      ],
    });
  }

  function unusedOf(summaries: BehavioralSummary[]): string[] {
    return checkStorage(summaries)
      .filter((f) => f.kind === "boundaryFieldUnused")
      .map((f) => f.description);
  }

  it("counts the fields against the table the relation reaches", () => {
    const reader = makeAccessSummary({
      name: "getComments",
      file: "src/article.service.ts",
      accesses: [
        { container: "Article", kind: "read", fields: ["*"] },
        {
          container: "Article",
          kind: "read",
          fields: ["id", "body"],
          relationPath: ["comments"],
        },
      ],
    });
    const unused = unusedOf([article(), comment(), reader]);

    expect(unused).toHaveLength(1);
    expect(unused[0]).toContain("authorId");
    expect(unused[0]).not.toContain('"body"');
  });

  it("says nothing is unknown about the table the query was written on", () => {
    const reader = makeAccessSummary({
      name: "getComments",
      file: "src/article.service.ts",
      accesses: [
        {
          container: "Article",
          kind: "read",
          fields: ["body"],
          relationPath: ["comments"],
        },
      ],
    });

    expect(
      checkStorage([article(), comment(), reader]).filter(
        (f) => f.kind === "boundaryFieldUnknown",
      ),
    ).toEqual([]);
  });

  it("follows a relation asked for through another relation", () => {
    const user = makeProvider({
      container: "User",
      fields: [{ name: "id" }, { name: "username" }],
    });
    const reader = makeAccessSummary({
      name: "getComments",
      file: "src/article.service.ts",
      accesses: [
        {
          container: "Article",
          kind: "read",
          fields: ["username"],
          relationPath: ["comments", "author"],
        },
      ],
    });
    const unused = unusedOf([article(), comment(), user, reader]);

    expect(unused).toHaveLength(1);
    expect(unused[0]).toContain('"id"');
    expect(unused[0]).toContain("User");
  });

  it("reads every field of the related record when the query asks for no field", () => {
    const reader = makeAccessSummary({
      name: "getArticle",
      file: "src/article.service.ts",
      accesses: [
        {
          container: "Article",
          kind: "read",
          fields: ["*"],
          relationPath: ["comments"],
        },
      ],
    });

    expect(unusedOf([article(), comment(), reader])).toEqual([]);
  });

  it("leaves the read out when the contract declares no such relation", () => {
    // `_count` is a Prisma aggregate rather than a column, and putting
    // its fields on the table the query addressed would call them read
    // there.
    const reader = makeAccessSummary({
      name: "getArticle",
      file: "src/article.service.ts",
      accesses: [
        { container: "Article", kind: "read", fields: ["id"] },
        {
          container: "Article",
          kind: "read",
          fields: ["comments"],
          relationPath: ["_count"],
        },
      ],
    });
    const findings = checkStorage([article(), reader]);

    expect(findings.filter((f) => f.kind === "boundaryFieldUnknown")).toEqual(
      [],
    );
    expect(
      findings
        .filter((f) => f.kind === "boundaryFieldUnused")
        .map((f) => f.description)
        .join(" "),
    ).toContain("slug");
  });

  it("leaves the read out when the run has no contract for the table", () => {
    const reader = makeAccessSummary({
      name: "getComments",
      file: "src/article.service.ts",
      accesses: [
        {
          container: "Article",
          kind: "read",
          fields: ["id", "body"],
          relationPath: ["comments"],
        },
      ],
    });

    expect(checkStorage([comment(), reader])).toEqual([]);
  });
});

describe("a write written under another table's data", () => {
  /** An article, with the relation a nested tag write is written under. */
  function article(): BehavioralSummary {
    return makeProvider({
      container: "Article",
      fields: [
        { name: "id" },
        { name: "title" },
        { name: "tagList", type: "Tag[]", derived: true },
      ],
    });
  }

  function tag(): BehavioralSummary {
    return makeProvider({
      container: "Tag",
      fields: [{ name: "id" }, { name: "name" }],
    });
  }

  function writer(fields: string[], relationPath: string[]): BehavioralSummary {
    return makeAccessSummary({
      name: "createArticle",
      file: "src/article.service.ts",
      accesses: [
        { container: "Article", kind: "write", fields: ["title"] },
        {
          container: "Article",
          kind: "write",
          fields,
          relationPath,
          operation: "connectOrCreate",
        },
      ],
    });
  }

  it("counts the fields against the table the relation reaches", () => {
    const findings = checkStorage([
      article(),
      tag(),
      writer(["name"], ["tagList"]),
    ]);
    const descriptions = findings.map((f) => f.description);

    expect(findings.filter((f) => f.kind === "boundaryFieldUnknown")).toEqual(
      [],
    );
    expect(descriptions.join(" ")).toContain('Tag declares "name" and code');
    expect(descriptions.join(" ")).not.toContain('Article declares "name"');
  });

  it("makes no per-column claim when the payload was built elsewhere", () => {
    const descriptions = checkStorage([
      article(),
      tag(),
      writer(["*"], ["tagList"]),
    ]).map((f) => f.description);

    expect(descriptions.join(" ")).not.toContain("Tag declares");
  });

  it("still reports a column another access writes by name", () => {
    const descriptions = checkStorage([
      article(),
      tag(),
      writer(["*"], ["tagList"]),
      makeAccessSummary({
        name: "renameTag",
        file: "src/tag.service.ts",
        accesses: [{ container: "Tag", kind: "write", fields: ["name"] }],
      }),
    ]).map((f) => f.description);

    expect(descriptions.join(" ")).toContain('Tag declares "name" and code');
    expect(descriptions.join(" ")).not.toContain('Tag declares "id"');
  });

  it("drops a write to a relation without saying anything about it", () => {
    // The pack records the path and the contract says which paths are
    // relations, so a contract in the run has already settled this. It
    // used to report the resolution, once per relation field, which on
    // a schema of any size buried the findings somebody can act on.
    const findings = checkStorage([
      article(),
      tag(),
      makeAccessSummary({
        name: "createArticle",
        file: "src/article.service.ts",
        accesses: [
          // What a pack emits when it reads a relation as a column.
          { container: "Article", kind: "write", fields: ["title", "tagList"] },
        ],
      }),
    ]);

    expect(findings.map((f) => f.description).join(" ")).not.toContain(
      "tagList",
    );
    expect(findings.filter((f) => f.severity === "info")).toEqual([]);
    expect(findings.filter((f) => f.severity === "error")).toEqual([]);
  });

  it("stays quiet when a write names only columns the store keeps", () => {
    const findings = checkStorage([
      article(),
      tag(),
      makeAccessSummary({
        name: "createArticle",
        file: "src/article.service.ts",
        accesses: [{ container: "Article", kind: "write", fields: ["title"] }],
      }),
    ]);

    expect(findings.filter((f) => f.severity === "info")).toEqual([]);
  });

  it("leaves the write out when the contract declares no such relation", () => {
    const findings = checkStorage([
      article(),
      tag(),
      writer(["name"], ["meta"]),
    ]);

    expect(findings.filter((f) => f.kind === "boundaryFieldUnknown")).toEqual(
      [],
    );
    expect(
      findings.map((f) => f.description).filter((d) => d.includes("Tag")),
    ).toEqual([]);
  });

  it("puts a grounded access on the table the relation reaches", () => {
    const { accesses } = groundStorageAccesses([
      article(),
      tag(),
      writer(["name"], ["tagList"]),
    ]);

    expect(
      accesses
        .filter((a) => a.kind === "write")
        .map((a) => a.container)
        .sort(),
    ).toEqual(["Article", "Tag"]);
  });
});

describe("a write that moves which row a relation joins", () => {
  /** A comment, which declares the foreign keys of both its relations. */
  function comment(): BehavioralSummary {
    return makeProvider({
      container: "Comment",
      fields: [
        { name: "id" },
        { name: "body" },
        { name: "articleId" },
        {
          name: "article",
          type: "Article",
          derived: true,
          relationKey: ["articleId"],
        },
      ],
    });
  }

  /** An article, whose side of the same relation declares no key. */
  function article(): BehavioralSummary {
    return makeProvider({
      container: "Article",
      fields: [
        { name: "id" },
        { name: "title" },
        { name: "comments", type: "Comment[]", derived: true },
        { name: "favoritedBy", type: "User[]", derived: true },
      ],
    });
  }

  function user(): BehavioralSummary {
    return makeProvider({
      container: "User",
      fields: [{ name: "id" }],
    });
  }

  function connects(
    container: string,
    relationPath: string[],
  ): BehavioralSummary {
    return makeAccessSummary({
      name: "addComment",
      file: "src/article.service.ts",
      accesses: [
        // A payload stating a relation and nothing else writes no
        // column the call itself could name.
        { container, kind: "write", fields: [] },
        {
          container,
          kind: "write",
          fields: [],
          relationPath,
          relationKey: true,
          operation: "connect",
        },
      ],
    });
  }

  function writtenOn(summaries: BehavioralSummary[], container: string) {
    return groundStorageAccesses(summaries)
      .accesses.filter(
        (access) => access.kind === "write" && access.container === container,
      )
      .flatMap((access) => access.binding.semantics);
  }

  it("writes the foreign key on the model that declares the relation", () => {
    const findings = checkStorage([
      article(),
      comment(),
      connects("Comment", ["article"]),
    ]);
    const descriptions = findings.map((f) => f.description).join(" ");

    expect(findings.filter((f) => f.kind === "boundaryFieldUnknown")).toEqual(
      [],
    );
    expect(descriptions).toContain('Comment declares "articleId" and code');
    expect(descriptions).not.toContain('Article declares "articleId"');
  });

  it("counts nothing when the key of that relation lives elsewhere", () => {
    const findings = checkStorage([
      article(),
      user(),
      connects("Article", ["favoritedBy"]),
    ]);

    const descriptions = findings.map((f) => f.description).join(" ");

    expect(findings.filter((f) => f.kind === "boundaryFieldUnknown")).toEqual(
      [],
    );
    expect(descriptions).not.toContain("code here writes to it");
    expect(descriptions).toContain(
      'Article declares "id". The queries here don\'t read it',
    );
  });

  it("reads the key off the model the rest of the path arrives at", () => {
    const writer = makeAccessSummary({
      name: "createArticle",
      file: "src/article.service.ts",
      accesses: [
        { container: "Article", kind: "write", fields: ["title"] },
        {
          container: "Article",
          kind: "write",
          fields: [],
          relationPath: ["comments", "article"],
          relationKey: true,
          operation: "connect",
        },
      ],
    });
    const descriptions = checkStorage([article(), comment(), writer])
      .map((f) => f.description)
      .join(" ");

    expect(descriptions).toContain('Comment declares "articleId" and code');
  });

  it("takes a name the contract does not call a relation as a column", () => {
    const findings = checkStorage([
      article(),
      comment(),
      connects("Comment", ["nickname"]),
    ]);

    expect(
      findings
        .filter((f) => f.kind === "boundaryFieldUnknown")
        .map((f) => f.description)
        .join(" "),
    ).toContain("nickname");
  });

  it("takes a declared column written the long way as that column", () => {
    // Prisma spells a plain column update `{ body: { set: "x" } }`, and
    // only the contract tells that from a relation.
    const descriptions = checkStorage([
      article(),
      comment(),
      connects("Comment", ["body"]),
    ])
      .map((f) => f.description)
      .join(" ");

    expect(descriptions).toContain('Comment declares "body" and code');
  });

  it("leaves the write on the model the call addressed", () => {
    expect(
      writtenOn(
        [article(), comment(), connects("Comment", ["article"])],
        "Comment",
      ),
    ).toHaveLength(2);
    expect(
      writtenOn(
        [article(), comment(), connects("Comment", ["article"])],
        "Article",
      ),
    ).toEqual([]);
  });

  describe("an implicit many-to-many, where the schema names the join table", () => {
    /** An article whose favoritedBy field points at the join table. */
    function articleWithJoinTable(): BehavioralSummary {
      return makeProvider({
        container: "Article",
        fields: [
          { name: "id" },
          { name: "title" },
          {
            name: "favoritedBy",
            type: "User[]",
            derived: true,
            joinContainer: "_ArticleToUser",
          },
        ],
      });
    }

    /** The join table Prisma manages for Article's favoritedBy relation. */
    function articleToUserJoinTable(): BehavioralSummary {
      return makeProvider({
        container: "_ArticleToUser",
        fields: [
          { name: "A", type: "Article" },
          { name: "B", type: "User" },
        ],
      });
    }

    it("writes the join table's own columns instead of dropping the write", () => {
      const written = writtenOn(
        [
          articleWithJoinTable(),
          articleToUserJoinTable(),
          connects("Article", ["favoritedBy"]),
        ],
        "_ArticleToUser",
      );
      expect(written).toHaveLength(1);
    });

    it("reports the columns as write-only, since nothing here reads the join table", () => {
      const descriptions = checkStorage([
        articleWithJoinTable(),
        articleToUserJoinTable(),
        connects("Article", ["favoritedBy"]),
      ])
        .map((f) => f.description)
        .join(" ");

      expect(descriptions).toContain('_ArticleToUser declares "A"');
      expect(descriptions).toContain('_ArticleToUser declares "B"');
    });

    it("drops the write when nothing in the run declares that join table", () => {
      const findings = checkStorage([
        articleWithJoinTable(),
        connects("Article", ["favoritedBy"]),
      ]);

      expect(findings.filter((f) => f.kind === "boundaryFieldUnknown")).toEqual(
        [],
      );
      expect(
        writtenOn(
          [articleWithJoinTable(), connects("Article", ["favoritedBy"])],
          "_ArticleToUser",
        ),
      ).toEqual([]);
    });
  });

  it("writes the key across the relation when only the far side declares it", () => {
    const descriptions = checkStorage([
      article(),
      comment(),
      connects("Article", ["comments"]),
    ])
      .map((f) => f.description)
      .join(" ");

    expect(descriptions).toContain('Comment declares "articleId" and code');
  });
});

describe("a read of the rows across a relation", () => {
  function comment(): BehavioralSummary {
    return makeProvider({
      container: "Comment",
      fields: [
        { name: "id" },
        { name: "body" },
        { name: "articleId" },
        {
          name: "article",
          type: "Article",
          derived: true,
          relationKey: ["articleId"],
        },
      ],
    });
  }

  function article(): BehavioralSummary {
    return makeProvider({
      container: "Article",
      fields: [
        { name: "id" },
        { name: "title" },
        { name: "comments", type: "Comment[]", derived: true },
        {
          name: "tags",
          type: "Tag[]",
          derived: true,
          joinContainer: "_ArticleToTag",
        },
      ],
    });
  }

  function tag(): BehavioralSummary {
    return makeProvider({
      container: "Tag",
      fields: [{ name: "id" }, { name: "name" }],
    });
  }

  function articleToTag(): BehavioralSummary {
    return makeProvider({
      container: "_ArticleToTag",
      fields: [
        { name: "A", type: "Article" },
        { name: "B", type: "Tag" },
      ],
    });
  }

  /** Every column of every model, written once, so an unread one reports as write-only. */
  function writesEverything(): BehavioralSummary {
    return makeAccessSummary({
      name: "seed",
      file: "src/seed.ts",
      accesses: [
        {
          container: "Comment",
          kind: "write",
          fields: ["id", "body", "articleId"],
        },
        { container: "Article", kind: "write", fields: ["id", "title"] },
        { container: "Tag", kind: "write", fields: ["id", "name"] },
        { container: "_ArticleToTag", kind: "write", fields: ["A", "B"] },
      ],
    });
  }

  function readerThrough(
    container: string,
    relationPath: string[],
    fields: string[],
  ): BehavioralSummary {
    return makeAccessSummary({
      name: "list",
      file: "src/list.ts",
      accesses: [
        { container, kind: "read", fields: ["*"] },
        { container, kind: "read", fields, relationPath },
      ],
    });
  }

  function writeOnly(summaries: BehavioralSummary[]): string[] {
    return checkStorage(summaries)
      .filter((f) => f.kind === "boundaryFieldUnused" && f.aspect === "read")
      .map((f) => f.description.split(" and code")[0] ?? "");
  }

  const models = () => [comment(), article(), tag(), articleToTag()];

  it("reads the key the far side declares, for a list relation", () => {
    const left = writeOnly([
      ...models(),
      writesEverything(),
      readerThrough("Article", ["comments"], ["body"]),
    ]);

    expect(left).not.toContain('Comment declares "articleId"');
    expect(left).toContain('Comment declares "id"');
  });

  it("reads the key the near side declares, for a single relation", () => {
    const left = writeOnly([
      ...models(),
      writesEverything(),
      readerThrough("Comment", ["article"], ["title"]),
    ]);

    expect(left).not.toContain('Comment declares "articleId"');
  });

  it("reads both columns of an implicit many-to-many's join table", () => {
    const left = writeOnly([
      ...models(),
      writesEverything(),
      readerThrough("Article", ["tags"], ["name"]),
    ]);

    expect(left).not.toContain('_ArticleToTag declares "A"');
    expect(left).not.toContain('_ArticleToTag declares "B"');
  });

  it("leaves the key unread for a lookup that reads no column", () => {
    const left = writeOnly([
      ...models(),
      writesEverything(),
      readerThrough("Article", ["tags"], []),
    ]);

    expect(left).toContain('_ArticleToTag declares "A"');
  });
});

describe("an access whose store the deployment sets a variable to", () => {
  /** A Worker's runtime, with the variable its code addresses a store through. */
  function runtime(opts: {
    instanceName: string;
    codeScope: string;
    values: Record<string, string>;
  }): BehavioralSummary {
    const deployableUnit = {
      deploymentTarget: "worker" as const,
      instanceName: opts.instanceName,
    };
    return {
      kind: "library",
      location: {
        file: "wrangler.toml",
        range: { start: 1, end: 1 },
        exportName: null,
      },
      identity: {
        name: opts.instanceName,
        exportPath: null,
        boundaryBinding: runtimeConfigBinding({
          recognition: "wrangler",
          ...deployableUnit,
        }),
        deployableUnit,
      },
      inputs: [],
      transitions: [],
      gaps: [],
      confidence: { source: "declared", level: "high" },
      metadata: withRuntimeContractMetadata(
        { codeScope: { kind: "codeUri", path: opts.codeScope } },
        {
          envVars: Object.keys(opts.values).sort(),
          envVarValues: opts.values,
        },
      ),
    };
  }

  it("pairs an access against the store its variable is set to", () => {
    const findings = checkStorage([
      makeProvider({
        container: "prod-orders-v2",
        storageSystem: "aws.dynamodb",
        fields: [{ name: "id" }],
        fieldSet: "partial",
        keyFields: ["id"],
      }),
      runtime({
        instanceName: "order-router",
        codeScope: "services/orders",
        values: { ORDER_TABLE: "prod-orders-v2" },
      }),
      makeAccessSummary({
        name: "listOrders",
        file: "services/orders/src/dao.ts",
        accesses: [
          {
            container: "{ORDER_TABLE}",
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["id", "total"],
            selector: ["customerId"],
          },
        ],
      }),
    ]);

    const mismatch = findings.filter(
      (f) => f.kind === "boundarySelectorMismatch",
    );
    expect(mismatch).toHaveLength(1);
    expect(mismatch[0]?.description).toContain("customerId");
  });

  it("leaves an access outside the runtime's code alone", () => {
    const findings = checkStorage([
      makeProvider({
        container: "prod-orders-v2",
        storageSystem: "aws.dynamodb",
        fields: [{ name: "id" }],
        fieldSet: "partial",
        keyFields: ["id"],
      }),
      runtime({
        instanceName: "order-router",
        codeScope: "services/orders",
        values: { ORDER_TABLE: "prod-orders-v2" },
      }),
      makeAccessSummary({
        name: "listOrders",
        file: "services/billing/src/dao.ts",
        accesses: [
          {
            container: "{ORDER_TABLE}",
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["id"],
            selector: ["customerId"],
          },
        ],
      }),
    ]);
    expect(findings).toEqual([]);
  });

  it("reaches both stores when the same code is deployed twice", () => {
    const summaries = [
      makeProvider({
        container: "prod-orders-v2",
        storageSystem: "aws.dynamodb",
        fields: [{ name: "id" }],
        fieldSet: "partial",
        keyFields: ["id"],
      }),
      makeProvider({
        container: "staging-orders-v2",
        storageSystem: "aws.dynamodb",
        fields: [{ name: "id" }],
        fieldSet: "partial",
        keyFields: ["id"],
      }),
      runtime({
        instanceName: "order-router",
        codeScope: "services/orders",
        values: { ORDER_TABLE: "prod-orders-v2" },
      }),
      runtime({
        instanceName: "order-router-staging",
        codeScope: "services/orders",
        values: { ORDER_TABLE: "staging-orders-v2" },
      }),
      makeAccessSummary({
        name: "listOrders",
        file: "services/orders/src/dao.ts",
        accesses: [
          {
            container: "{ORDER_TABLE}",
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["id"],
            selector: ["customerId"],
          },
        ],
      }),
    ];

    const containers = checkStorage(summaries)
      .filter((f) => f.kind === "boundarySelectorMismatch")
      .map((f) => f.description);
    expect(containers.join("\n")).toContain("prod-orders-v2");
    expect(containers.join("\n")).toContain("staging-orders-v2");
  });

  describe("when only a part of the name is a variable", () => {
    const table = (container: string): BehavioralSummary =>
      makeProvider({
        container,
        storageSystem: "aws.dynamodb",
        fields: [{ name: "id" }],
        fieldSet: "partial",
        keyFields: ["id"],
      });
    const deployed = (
      instanceName: string,
      values: Record<string, string>,
    ): BehavioralSummary =>
      runtime({ instanceName, codeScope: "services/orders", values });
    const reading = (container: string): BehavioralSummary =>
      makeAccessSummary({
        name: "listOrders",
        file: "services/orders/src/dao.ts",
        accesses: [
          {
            container,
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["id"],
            selector: ["customerId"],
          },
        ],
      });

    /** The tables a check compares the read with, one per finding about its key. */
    const comparedWith = (...summaries: BehavioralSummary[]): string[] =>
      checkStorage(summaries).map(({ kind, provider }) =>
        kind === "boundarySelectorMismatch" ? provider.summary : kind,
      );
    const reached = (...summaries: BehavioralSummary[]): string[] =>
      groundStorageAccesses(summaries).accesses.flatMap((access) =>
        access.reached.map(({ name }) => name),
      );

    it("pairs with the table the variable's value gives, and not with a longer name that fits too", () => {
      expect(
        comparedWith(
          table("orders-dev"),
          table("orders-prod"),
          deployed("order-router", { STAGE: "dev" }),
          reading("orders-{STAGE}"),
        ),
      ).toEqual([expect.stringContaining("orders-dev")]);
    });

    it("doesn't pair with the only table that fits the name as written, since the function's stage gives another table", () => {
      const compared: ComparedPair[] = [];
      const findings = checkStorage(
        [
          table("orders-prod"),
          deployed("order-router", { STAGE: "dev" }),
          reading("orders-{STAGE}"),
        ],
        undefined,
        compared,
      );

      expect(findings).toEqual([]);
      expect(compared).toEqual([]);
    });

    it("reaches a table per deployment, with every part from the same one", () => {
      expect(
        reached(
          deployed("us", { REGION: "us", STAGE: "prod" }),
          deployed("eu", { REGION: "eu", STAGE: "dev" }),
          reading("{REGION}-orders-{STAGE}"),
        ),
      ).toEqual(["us-orders-prod", "eu-orders-dev"]);
    });

    it("keeps the gap for a part no deployment sets, or sets to a reference", () => {
      expect(
        reached(
          deployed("order-router", { STAGE: "{opt:stage}" }),
          reading("{REGION}-orders-{STAGE}"),
        ),
      ).toEqual(["{REGION}-orders-{opt:stage}"]);
      expect(reached(reading("orders-{STAGE}"))).toEqual(["orders-{STAGE}"]);
    });

    it("is certain when one deployment gives the whole name and another a part of it", () => {
      const levels = (...summaries: BehavioralSummary[]) =>
        checkStorage([
          table("orders-dev"),
          reading("orders-{STAGE}"),
          ...summaries,
        ]).map(({ confidence }) => confidence?.level ?? "high");
      const preview = deployed("preview", { STAGE: "{opt:stage}" });
      const dev = deployed("dev", { STAGE: "dev" });

      expect(levels(preview)).toEqual(["low"]);
      expect(levels(preview, dev)).toEqual(["high"]);
      expect(levels(dev, preview)).toEqual(["high"]);
    });

    it("says which deployment the name comes from", () => {
      const [access] = groundStorageAccesses([
        deployed("order-router", { STAGE: "prod" }),
        reading("orders-{STAGE}"),
      ]).accesses;

      expect(access?.reached[0]?.groundedBy?.summary.identity.name).toBe(
        "order-router",
      );
    });
  });

  it("pairs a table and a variable set to one reference that nothing here settles", () => {
    const summaries = (value: string): BehavioralSummary[] => [
      makeProvider({
        container: "opt:table",
        storageSystem: "aws.dynamodb",
        fields: [{ name: "id" }],
        fieldSet: "partial",
        keyFields: ["id"],
      }),
      runtime({
        instanceName: "order-router",
        codeScope: "services/orders",
        values: { ORDER_TABLE: value },
      }),
      makeAccessSummary({
        name: "listOrders",
        file: "services/orders/src/dao.ts",
        accesses: [
          {
            container: "{ORDER_TABLE}",
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["id"],
            selector: ["customerId"],
          },
        ],
      }),
    ];

    expect(checkStorage(summaries("{opt:table}"))).toHaveLength(1);
    expect(checkStorage(summaries("{opt:other}"))).toEqual([]);
  });

  it("reports the runtime that supplied the variable's value", () => {
    const grounded = groundStorageAccesses([
      runtime({
        instanceName: "order-router",
        codeScope: "services/orders",
        values: { ORDER_TABLE: "prod-orders-v2" },
      }),
      makeAccessSummary({
        name: "listOrders",
        file: "services/orders/src/dao.ts",
        accesses: [
          {
            container: "{ORDER_TABLE}",
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["id"],
          },
        ],
      }),
    ]).accesses;

    expect(grounded).toHaveLength(1);
    expect(grounded[0]?.reached[0]?.name).toBe("prod-orders-v2");
    expect(grounded[0]?.reached[0]?.groundedBy?.role).toBe("runtime");
    expect(grounded[0]?.reached[0]?.groundedBy?.summary.identity.name).toBe(
      "order-router",
    );
  });

  it("says which variable would ground an access nothing sets", () => {
    const grounded = groundStorageAccesses([
      makeAccessSummary({
        name: "listOrders",
        file: "services/orders/src/dao.ts",
        accesses: [
          {
            container: "{ORDER_TABLE}",
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["id"],
          },
        ],
      }),
    ]).accesses;

    expect(grounded[0]?.ungrounded).toEqual({ variable: "ORDER_TABLE" });
  });

  it("pairs an access that reads the variable off its config argument", () => {
    const handler = makeAccessSummary({
      name: "fetch",
      file: "services/orders/src/worker.ts",
      accesses: [
        {
          container: "{env.ORDER_TABLE}",
          storageSystem: "aws.dynamodb",
          kind: "read",
          fields: ["id"],
          selector: ["customerId"],
        },
      ],
    });
    const findings = checkStorage([
      makeProvider({
        container: "prod-orders-v2",
        storageSystem: "aws.dynamodb",
        fields: [{ name: "id" }],
        fieldSet: "partial",
        keyFields: ["id"],
      }),
      runtime({
        instanceName: "order-router",
        codeScope: "services/orders",
        values: { ORDER_TABLE: "prod-orders-v2" },
      }),
      {
        ...handler,
        inputs: [
          {
            type: "parameter",
            name: "env",
            position: 1,
            role: "config",
            shape: null,
          },
        ],
      },
    ]);

    const mismatch = findings.filter(
      (f) => f.kind === "boundarySelectorMismatch",
    );
    expect(mismatch).toHaveLength(1);
  });

  it("leaves a field of an ordinary argument to the callers", () => {
    const findings = checkStorage([
      makeProvider({
        container: "prod-orders-v2",
        storageSystem: "aws.dynamodb",
        fields: [{ name: "id" }],
        fieldSet: "partial",
        keyFields: ["id"],
      }),
      runtime({
        instanceName: "order-router",
        codeScope: "services/orders",
        values: { ORDER_TABLE: "prod-orders-v2" },
      }),
      makeAccessSummary({
        name: "readRow",
        file: "services/orders/src/dao.ts",
        accesses: [
          {
            container: "{location.ORDER_TABLE}",
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["id"],
            selector: ["customerId"],
          },
        ],
      }),
    ]);
    expect(findings).toEqual([]);
  });

  it("says nothing about a variable no deployment sets", () => {
    const findings = checkStorage([
      makeProvider({
        container: "prod-orders-v2",
        storageSystem: "aws.dynamodb",
        fields: [{ name: "id" }],
        fieldSet: "partial",
        keyFields: ["id"],
      }),
      runtime({
        instanceName: "order-router",
        codeScope: "services/orders",
        values: { SOMETHING_ELSE: "prod-orders-v2" },
      }),
      makeAccessSummary({
        name: "listOrders",
        file: "services/orders/src/dao.ts",
        accesses: [
          {
            container: "{ORDER_TABLE}",
            storageSystem: "aws.dynamodb",
            kind: "read",
            fields: ["id"],
            selector: ["customerId"],
          },
        ],
      }),
    ]);
    expect(findings).toEqual([]);
  });
});

describe("an access whose variable points at a template or module resource", () => {
  function templateTable(opts: {
    logicalId: string;
    file: string;
    keyFields: string[];
    recognition?: string;
    physicalTable?: string;
    accessPath?: string | null;
    identityName?: string;
    workspace?: string;
  }): BehavioralSummary {
    const recognition = opts.recognition ?? "cloudformation";
    const base = makeProvider({
      container: opts.logicalId,
      storageSystem: "aws.dynamodb",
      accessPath: opts.accessPath ?? null,
      fields: opts.keyFields.map((name) => ({ name })),
      fieldSet: "partial",
      keyFields: opts.keyFields,
      recognition,
      ...(opts.physicalTable === undefined
        ? {}
        : { physicalTable: opts.physicalTable }),
    });
    return {
      ...base,
      location: {
        ...base.location,
        file: opts.file,
        ...(opts.workspace === undefined ? {} : { workspace: opts.workspace }),
      },
      identity: {
        ...base.identity,
        name:
          opts.identityName ??
          (opts.accessPath != null
            ? `${opts.logicalId}#${opts.accessPath}`
            : opts.logicalId),
      },
    };
  }

  function templateRuntime(opts: {
    instanceName: string;
    file: string;
    codeScope: string;
    recognition?: string;
    targets?: Record<string, { kind: "ref"; logicalId: string }>;
    values?: Record<string, string>;
    workspace?: string;
  }): BehavioralSummary {
    const deployableUnit = {
      deploymentTarget: "lambda" as const,
      instanceName: opts.instanceName,
    };
    const envVars = [
      ...new Set([
        ...Object.keys(opts.targets ?? {}),
        ...Object.keys(opts.values ?? {}),
      ]),
    ].sort();
    return {
      kind: "library",
      location: {
        file: opts.file,
        range: { start: 1, end: 1 },
        exportName: null,
        ...(opts.workspace === undefined ? {} : { workspace: opts.workspace }),
      },
      identity: {
        name: opts.instanceName,
        exportPath: null,
        boundaryBinding: runtimeConfigBinding({
          recognition: opts.recognition ?? "cloudformation",
          ...deployableUnit,
        }),
        deployableUnit,
      },
      inputs: [],
      transitions: [],
      gaps: [],
      confidence: { source: "declared", level: "high" },
      metadata: withRuntimeContractMetadata(
        { codeScope: { kind: "codeUri", path: opts.codeScope } },
        {
          envVars,
          ...(opts.targets === undefined
            ? {}
            : { envVarTargets: opts.targets }),
          ...(opts.values === undefined ? {} : { envVarValues: opts.values }),
        },
      ),
    };
  }

  function tableRead(opts: {
    name: string;
    file: string;
    container: string;
    selector: string[];
    accessPath?: string | null;
    workspace?: string;
  }): BehavioralSummary {
    const summary = makeAccessSummary({
      name: opts.name,
      file: opts.file,
      accesses: [
        {
          container: opts.container,
          storageSystem: "aws.dynamodb",
          accessPath: opts.accessPath ?? null,
          kind: "read",
          fields: ["*"],
          selector: opts.selector,
        },
      ],
    });
    return opts.workspace === undefined
      ? summary
      : {
          ...summary,
          location: { ...summary.location, workspace: opts.workspace },
        };
  }

  it("pairs a CloudFormation !Ref table without a physical TableName the same way as a named table", () => {
    const refFindings = checkStorage([
      templateTable({
        logicalId: "OrdersTable",
        file: "cloudformation:template.yaml",
        keyFields: ["pk"],
      }),
      templateRuntime({
        instanceName: "WriterFn",
        file: "cloudformation:template.yaml",
        codeScope: ".",
        targets: { TABLE_NAME: { kind: "ref", logicalId: "OrdersTable" } },
      }),
      tableRead({
        name: "handler",
        file: "src/writer.ts",
        container: "{TABLE_NAME}",
        selector: ["wrongKey"],
      }),
    ]);

    const namedFindings = checkStorage([
      templateTable({
        logicalId: "OrdersTable",
        file: "cloudformation:template.yaml",
        keyFields: ["pk"],
        physicalTable: "orders-prod",
      }),
      templateRuntime({
        instanceName: "WriterFn",
        file: "cloudformation:template.yaml",
        codeScope: ".",
        values: { TABLE_NAME: "orders-prod" },
      }),
      tableRead({
        name: "handler",
        file: "src/writer.ts",
        container: "{TABLE_NAME}",
        selector: ["wrongKey"],
      }),
    ]);

    expect(refFindings.map((f) => f.kind)).toEqual([
      "boundarySelectorMismatch",
    ]);
    expect(refFindings[0]?.description).toContain("wrongKey");
    expect(namedFindings.map((f) => f.kind)).toEqual([
      "boundarySelectorMismatch",
    ]);
  });

  it("pairs two services setting the same variable name to different tables", () => {
    const compared: ComparedPair[] = [];
    const findings = checkStorage(
      [
        templateTable({
          logicalId: "OrdersTable",
          file: "cloudformation:services/orders/template.yaml",
          keyFields: ["orderId"],
        }),
        templateTable({
          logicalId: "BillingTable",
          file: "cloudformation:services/billing/template.yaml",
          keyFields: ["invoiceId"],
        }),
        templateRuntime({
          instanceName: "OrdersFn",
          file: "cloudformation:services/orders/template.yaml",
          codeScope: "services/orders",
          targets: { TABLE_NAME: { kind: "ref", logicalId: "OrdersTable" } },
        }),
        templateRuntime({
          instanceName: "BillingFn",
          file: "cloudformation:services/billing/template.yaml",
          codeScope: "services/billing",
          targets: { TABLE_NAME: { kind: "ref", logicalId: "BillingTable" } },
        }),
        tableRead({
          name: "getOrder",
          file: "services/orders/src/handler.ts",
          container: "{TABLE_NAME}",
          selector: ["orderId"],
        }),
        tableRead({
          name: "getInvoice",
          file: "services/billing/src/handler.ts",
          container: "{TABLE_NAME}",
          selector: ["wrongBillingKey"],
        }),
      ],
      undefined,
      compared,
    );

    expect(compared).toHaveLength(2);
    expect(findings.map((f) => f.kind)).toEqual(["boundarySelectorMismatch"]);
    expect(findings[0]?.description).toContain("BillingTable");
    expect(findings[0]?.description).toContain("wrongBillingKey");
  });

  it("keeps two templates with the same logical id separate, and reaches both for shared code", () => {
    const compared: ComparedPair[] = [];
    const findings = checkStorage(
      [
        templateTable({
          logicalId: "OrdersTable",
          file: "cloudformation:services/a/template.yaml",
          keyFields: ["orderId"],
        }),
        templateTable({
          logicalId: "OrdersTable",
          file: "cloudformation:services/b/template.yaml",
          keyFields: ["accountId"],
        }),
        templateRuntime({
          instanceName: "ServiceAFn",
          file: "cloudformation:services/a/template.yaml",
          codeScope: "shared",
          targets: { TABLE_NAME: { kind: "ref", logicalId: "OrdersTable" } },
        }),
        templateRuntime({
          instanceName: "ServiceBFn",
          file: "cloudformation:services/b/template.yaml",
          codeScope: "shared",
          targets: { TABLE_NAME: { kind: "ref", logicalId: "OrdersTable" } },
        }),
        tableRead({
          name: "sharedRead",
          file: "shared/src/dao.ts",
          container: "{TABLE_NAME}",
          selector: ["orderId"],
        }),
      ],
      undefined,
      compared,
    );

    expect(compared).toHaveLength(2);
    expect(findings.map((f) => f.kind)).toEqual(["boundarySelectorMismatch"]);
    expect(findings[0]?.provider.summary).toBe(
      "cloudformation:services/b/template.yaml::OrdersTable",
    );
  });

  it("does not pair a resource ref with a table in another template, nested stack, or unrelated schema", () => {
    const compared: ComparedPair[] = [];
    const unchecked: UncheckedStore[] = [];
    const findings = checkStorage(
      [
        templateTable({
          logicalId: "OrdersTable",
          file: "cloudformation:services/b/template.yaml",
          keyFields: ["pk"],
        }),
        templateTable({
          logicalId: "OrdersTable",
          file: "cloudformation:services/a/template.yaml#NestedStack",
          keyFields: ["pk"],
        }),
        makeProvider({
          container: "OrdersTable",
          storageSystem: "aws.dynamodb",
          fields: [{ name: "pk" }],
          fieldSet: "partial",
          keyFields: ["pk"],
          recognition: "prisma",
        }),
        templateRuntime({
          instanceName: "ServiceAFn",
          file: "cloudformation:services/a/template.yaml",
          codeScope: "services/a",
          targets: { TABLE_NAME: { kind: "ref", logicalId: "OrdersTable" } },
        }),
        tableRead({
          name: "handler",
          file: "services/a/src/handler.ts",
          container: "{TABLE_NAME}",
          selector: ["wrongKey"],
        }),
      ],
      undefined,
      compared,
      unchecked,
    );

    expect(compared).toEqual([]);
    expect(findings).toEqual([]);
    expect(unchecked).toHaveLength(1);
  });

  it("keeps an unresolved CloudFormation parameter ref in doubt instead of dropping it", () => {
    const compared: ComparedPair[] = [];
    const unchecked: UncheckedStore[] = [];
    const findings = checkStorage(
      [
        templateTable({
          logicalId: "RawEventsStore",
          file: "cloudformation:template.yaml",
          keyFields: ["pk"],
        }),
        templateRuntime({
          instanceName: "SaveEventsFn",
          file: "cloudformation:template.yaml",
          codeScope: "src",
          targets: {
            TABLE_NAME: { kind: "ref", logicalId: "RawEventsStoreTableName" },
          },
        }),
        tableRead({
          name: "saveEvent",
          file: "src/handler.ts",
          container: "{TABLE_NAME}",
          selector: ["wrongKey"],
        }),
      ],
      undefined,
      compared,
      unchecked,
    );

    expect(compared).toEqual([]);
    expect(findings).toEqual([]);
    expect(unchecked).toHaveLength(1);
    expect(unchecked[0]?.store).toBe("aws.dynamodb:{TABLE_NAME}");
  });

  it("does not cross-pair templates that share a relative filename across workspaces", () => {
    const compared: ComparedPair[] = [];
    const findings = checkStorage(
      [
        templateTable({
          logicalId: "OrdersTable",
          file: "cloudformation:template.yaml",
          keyFields: ["pk"],
          workspace: "service-b",
        }),
        templateRuntime({
          instanceName: "FnA",
          file: "cloudformation:template.yaml",
          codeScope: "src",
          targets: { TABLE_NAME: { kind: "ref", logicalId: "OrdersTable" } },
          workspace: "service-a",
        }),
        tableRead({
          name: "handler",
          file: "src/handler.ts",
          container: "{TABLE_NAME}",
          selector: ["wrongKey"],
        }),
      ],
      undefined,
      compared,
    );

    expect(compared).toEqual([]);
    expect(findings).toEqual([]);
  });

  it("pairs a secondary index query reached through !Ref against the index contract", () => {
    const findings = checkStorage([
      templateTable({
        logicalId: "OrdersTable",
        file: "cloudformation:template.yaml",
        keyFields: ["pk"],
      }),
      templateTable({
        logicalId: "OrdersTable",
        file: "cloudformation:template.yaml",
        keyFields: ["email"],
        accessPath: "by-email",
      }),
      templateRuntime({
        instanceName: "ReaderFn",
        file: "cloudformation:template.yaml",
        codeScope: "src",
        targets: { TABLE_NAME: { kind: "ref", logicalId: "OrdersTable" } },
      }),
      tableRead({
        name: "findByEmail",
        file: "src/reader.ts",
        container: "{TABLE_NAME}",
        accessPath: "by-email",
        selector: ["pk"],
      }),
    ]);

    expect(findings.map((f) => f.kind)).toEqual(["boundarySelectorMismatch"]);
    expect(findings[0]?.description).toContain("OrdersTable#by-email");
  });

  it("pairs Serverless Framework function refs with resources in the same service file only", () => {
    const compared: ComparedPair[] = [];
    const findings = checkStorage(
      [
        templateTable({
          logicalId: "OrdersTable",
          file: "serverless:services/orders/serverless.yml#resources",
          keyFields: ["orderId"],
          recognition: "serverless",
        }),
        templateTable({
          logicalId: "OrdersTable",
          file: "serverless:services/other/serverless.yml#resources",
          keyFields: ["otherKey"],
          recognition: "serverless",
        }),
        templateRuntime({
          instanceName: "getOrder",
          file: "serverless:services/orders/serverless.yml",
          codeScope: "services/orders",
          recognition: "serverless",
          targets: { TABLE_NAME: { kind: "ref", logicalId: "OrdersTable" } },
        }),
        tableRead({
          name: "getOrder",
          file: "services/orders/handler.ts",
          container: "{TABLE_NAME}",
          selector: ["wrongKey"],
        }),
      ],
      undefined,
      compared,
    );

    expect(compared).toHaveLength(1);
    expect(compared[0]?.provider).toBe(
      "serverless:services/orders/serverless.yml#resources::OrdersTable",
    );
    expect(findings.map((f) => f.kind)).toEqual(["boundarySelectorMismatch"]);
  });

  it("pairs Terraform resource targets within the same module directory without leaking via physical name", () => {
    const compared: ComparedPair[] = [];
    const summaries = [
      templateTable({
        logicalId: "orders",
        identityName: "aws_dynamodb_table.orders",
        file: "infra/orders/tables.tf",
        keyFields: ["orderId"],
        physicalTable: "shared-orders",
        recognition: "terraform",
      }),
      templateTable({
        logicalId: "orders",
        identityName: "aws_dynamodb_table.orders",
        file: "infra/other/tables.tf",
        keyFields: ["otherKey"],
        physicalTable: "shared-orders",
        recognition: "terraform",
      }),
      templateRuntime({
        instanceName: "confirm",
        file: "infra/orders/lambda.tf",
        codeScope: "services/orders",
        recognition: "terraform",
        targets: { ORDERS_TABLE: { kind: "ref", logicalId: "orders" } },
        values: { ORDERS_TABLE: "shared-orders" },
      }),
      tableRead({
        name: "confirm",
        file: "services/orders/confirm.ts",
        container: "{ORDERS_TABLE}",
        selector: ["orderId"],
      }),
    ];

    const findings = checkStorage(summaries, undefined, compared);
    expect(findings).toEqual([]);
    expect(compared).toHaveLength(1);
    expect(compared[0]?.provider).toBe(
      "infra/orders/tables.tf::aws_dynamodb_table.orders",
    );

    const [access] = groundStorageAccesses(summaries).accesses;
    expect(access?.reached).toHaveLength(1);
    expect(access?.reached[0]?.name).toBe("orders");
  });

  it("keeps Terraform child module calls separate when they share a source file", () => {
    const compared: ComparedPair[] = [];
    const findings = checkStorage(
      [
        templateTable({
          logicalId: "items",
          identityName: "module.orders.aws_dynamodb_table.items",
          file: "modules/service/tables.tf",
          keyFields: ["orderId"],
          recognition: "terraform",
        }),
        templateTable({
          logicalId: "items",
          identityName: "module.invoices.aws_dynamodb_table.items",
          file: "modules/service/tables.tf",
          keyFields: ["invoiceId"],
          recognition: "terraform",
        }),
        templateRuntime({
          instanceName: "module.orders.worker",
          file: "modules/service/lambda.tf",
          codeScope: "services/orders",
          recognition: "terraform",
          targets: {
            ITEMS_TABLE: { kind: "ref", logicalId: "module.orders.items" },
          },
        }),
        tableRead({
          name: "readOrder",
          file: "services/orders/index.ts",
          container: "{ITEMS_TABLE}",
          selector: ["orderId"],
        }),
      ],
      undefined,
      compared,
    );

    expect(findings).toEqual([]);
    expect(compared).toHaveLength(1);
    expect(compared[0]?.provider).toBe(
      "modules/service/tables.tf::module.orders.aws_dynamodb_table.items",
    );
  });

  it("falls back to the resolved value when a Terraform target points at a non-storage resource or module output", () => {
    const compared: ComparedPair[] = [];
    const summaries = [
      templateTable({
        logicalId: "main",
        identityName: "module.orders.aws_dynamodb_table.main",
        file: "modules/orders/main.tf",
        keyFields: ["orderId"],
        physicalTable: "prod-orders",
        recognition: "terraform",
      }),
      templateRuntime({
        instanceName: "api",
        file: "main.tf",
        codeScope: "services/api",
        recognition: "terraform",
        targets: { ORDERS_TABLE: { kind: "ref", logicalId: "orders" } },
        values: { ORDERS_TABLE: "prod-orders" },
      }),
      tableRead({
        name: "getOrder",
        file: "services/api/handler.ts",
        container: "{ORDERS_TABLE}",
        selector: ["wrongKey"],
      }),
    ];

    const findings = checkStorage(summaries, undefined, compared);
    expect(compared).toHaveLength(1);
    expect(findings.map((f) => f.kind)).toEqual(["boundarySelectorMismatch"]);
    const [access] = groundStorageAccesses(summaries).accesses;
    expect(access?.reached.map((r) => r.name)).toEqual(["prod-orders"]);
  });

  it("does not splice a resource logical id into a string table-name pattern", () => {
    const grounded = groundStorageAccesses([
      templateRuntime({
        instanceName: "WriterFn",
        file: "cloudformation:template.yaml",
        codeScope: "src",
        targets: { TABLE_NAME: { kind: "ref", logicalId: "OrdersTable" } },
      }),
      tableRead({
        name: "archive",
        file: "src/archive.ts",
        container: "{TABLE_NAME}-archive",
        selector: ["pk"],
      }),
    ]).accesses;

    expect(grounded[0]?.reached.map((r) => r.name)).toEqual([
      "{TABLE_NAME}-archive",
    ]);
  });
});

describe("a name two declared tables could both be", () => {
  /** A table a module declares under a name the deployment finishes. */
  function table(container: string, physical: string, key: string) {
    return makeProvider({
      container,
      storageSystem: "aws.dynamodb",
      fieldSet: "partial",
      physicalTable: physical,
      keyFields: [key],
      fields: [{ name: key }],
    });
  }

  function listing(container: string, selector: string) {
    return makeAccessSummary({
      name: "listEditions",
      file: "src/editions.ts",
      accesses: [
        {
          container,
          storageSystem: "aws.dynamodb",
          kind: "read",
          fields: ["*"],
          selector: [selector],
        },
      ],
    });
  }

  it("pairs with the table whose name states more of what the access reached", () => {
    const compared: ComparedPair[] = [];
    const findings = checkStorage(
      [
        table("PublicationsTable", "{Env}-publications-v1", "pk"),
        table(
          "CreatorPublicationsTable",
          "{Env}-creator-publications-v1",
          "creatorId",
        ),
        listing("prod-creator-publications-v1", "creatorId"),
      ],
      undefined,
      compared,
    );

    expect(findings).toEqual([]);
    expect(compared.map((pair) => pair.key)).toEqual([
      "aws.dynamodb:CreatorPublicationsTable",
    ]);
  });

  it("pairs with neither when the two state as much as each other, and says so", () => {
    const compared: ComparedPair[] = [];
    const findings = checkStorage(
      [
        table("OrdersBlue", "{StageName}-orders-blue", "orderId"),
        table("OrdersProd", "prod-orders-{Colour}", "orderId"),
        listing("prod-orders-blue", "customerId"),
      ],
      undefined,
      compared,
    );

    expect(compared).toEqual([]);
    expect(findings.map((f) => f.kind)).toEqual(["ambiguousProvider"]);
    const [ambiguous] = findings;
    expect(ambiguous?.severity).toBe("warning");
    expect(ambiguous?.description).toContain("prod-orders-blue");
    expect(ambiguous?.description).toContain("{StageName}-orders-blue");
    expect(ambiguous?.description).toContain("prod-orders-{Colour}");
  });

  it("still pairs with both when the two are one table spelled two ways", () => {
    const compared: ComparedPair[] = [];
    checkStorage(
      [
        table("OrdersBlue", "{StageName}-orders-blue", "orderId"),
        table("OrdersToo", "{Env}-orders-blue", "orderId"),
        listing("prod-orders-blue", "orderId"),
      ],
      undefined,
      compared,
    );

    expect(compared.map((pair) => pair.key).sort()).toEqual([
      "aws.dynamodb:OrdersBlue",
      "aws.dynamodb:OrdersToo",
    ]);
  });
});

describe("an access whose table suss read in part", () => {
  const columns = [{ name: "id" }, { name: "total" }];

  function reading(container: string, fields: string[]) {
    return makeAccessSummary({
      name: "archived",
      file: "src/archive.ts",
      accesses: [{ container, kind: "read", fields, selector: ["id"] }],
    });
  }

  it("doesn't check the columns of a table the name might be", () => {
    const compared: ComparedPair[] = [];
    const findings = checkStorage(
      [
        makeProvider({ container: "archive_orders", fields: columns }),
        makeProvider({ container: "archive_users", fields: [{ name: "id" }] }),
        reading("archive_{table}", ["amount"]),
      ],
      undefined,
      compared,
    );

    expect(findings).toEqual([]);
    expect(compared).toEqual([]);
  });

  function levelsOf(findings: Finding[]) {
    return findings.map(({ kind, confidence }) => [
      kind,
      confidence?.level ?? "high",
    ]);
  }

  it("checks the columns of the one table the name fits, at low confidence", () => {
    const compared: ComparedPair[] = [];
    const findings = checkStorage(
      [
        makeProvider({ container: "archive_orders", fields: columns }),
        makeProvider({ container: "users", fields: columns }),
        reading("archive_{table}", ["amount"]),
      ],
      undefined,
      compared,
    );

    expect(compared.map((pair) => pair.key)).toEqual([
      "postgresql:archive_orders",
    ]);
    expect(levelsOf(findings)).toEqual([
      ["boundaryFieldUnknown", "low"],
      ["boundaryFieldUnused", "low"],
    ]);
    expect(findings[0]?.confidence?.reasons).toEqual([
      'suss read only part of the name, "archive_{table}", and no other declared postgresql name fits it',
    ]);
  });

  it("counts a column that the one table's query reads as used", () => {
    expect(
      checkStorage([
        makeProvider({ container: "archive_orders", fields: columns }),
        reading("archive_{table}", ["id", "total"]),
      ]),
    ).toEqual([]);
  });

  it("is certain about a column when another query is surely on that table", () => {
    const findings = checkStorage([
      makeProvider({ container: "archive_orders", fields: columns }),
      reading("archive_{table}", ["id"]),
      reading("archive_orders", ["id"]),
    ]);

    expect(levelsOf(findings)).toEqual([["boundaryFieldUnused", "high"]]);
  });

  it("isn't certain that a column is written when only such a query writes it", () => {
    const findings = checkStorage([
      makeProvider({ container: "archive_orders", fields: columns }),
      reading("archive_orders", ["id"]),
      makeAccessSummary({
        name: "archive",
        file: "src/archive.ts",
        accesses: [
          { container: "archive_{table}", kind: "write", fields: ["total"] },
        ],
      }),
    ]);

    expect(levelsOf(findings)).toEqual([["boundaryFieldUnused", "low"]]);
  });

  it("counts a table declared twice as one", () => {
    const compared: ComparedPair[] = [];
    checkStorage(
      [
        makeProvider({ container: "archive_orders", fields: columns }),
        makeProvider({
          container: "ArchivedOrder",
          physicalTable: "archive_orders",
          fields: columns,
        }),
        reading("archive_{table}", ["id", "total"]),
      ],
      undefined,
      compared,
    );

    expect(compared).toHaveLength(2);
  });

  it.each([
    ["a name that is all gap", "{schema}{table}", "orders"],
    ["a declared name suss read nothing of", "archive_{table}", "{Orders}"],
  ])("doesn't check %s", (_case, read, declared) => {
    const compared: ComparedPair[] = [];
    const findings = checkStorage(
      [
        makeProvider({ container: declared, fields: columns }),
        reading(read, ["amount"]),
      ],
      undefined,
      compared,
    );

    expect(findings).toEqual([]);
    expect(compared).toEqual([]);
  });

  it("pairs with a declared name that has the same gap", () => {
    const compared: ComparedPair[] = [];
    const findings = checkStorage(
      [
        makeProvider({ container: "{StageName}-orders", fields: columns }),
        makeProvider({ container: "prod-orders", fields: columns }),
        reading("{stage}-orders", ["amount"]),
      ],
      undefined,
      compared,
    );

    expect(compared.map((pair) => pair.key)).toEqual([
      "postgresql:{StageName}-orders",
    ]);
    expect(levelsOf(findings)).toContainEqual(["boundaryFieldUnknown", "high"]);
  });

  it("pairs by the name with the same gap when the store is declared under two", () => {
    const compared: ComparedPair[] = [];
    checkStorage(
      [
        makeProvider({
          container: "the-prod-orders",
          physicalTable: "{Stage}-orders",
          fields: columns,
        }),
        reading("{stage}-orders", ["id", "total"]),
      ],
      undefined,
      compared,
    );

    expect(compared).toHaveLength(1);
  });

  it("says which stores it might be, for a question about one of them", () => {
    const { accesses } = groundStorageAccesses([
      makeProvider({ container: "archive_orders", fields: columns }),
      makeProvider({ container: "users", fields: columns }),
      makeProvider({
        container: "archive_orders",
        storageSystem: "mysql",
        fields: columns,
      }),
      reading("archive_{table}", ["id"]),
      reading("users{where}", ["id"]),
    ]);

    expect(accesses.map(({ providers }) => providers)).toEqual([[], []]);
    expect(
      accesses.map(({ mayReach }) =>
        mayReach.map(({ identity }) => identity.boundaryBinding?.semantics),
      ),
    ).toMatchObject([
      [{ container: "archive_orders", storageSystem: "postgresql" }],
      [{ container: "users" }],
    ]);
  });
});

describe("a column that only a query on an unread table uses", () => {
  interface Query {
    container: string | null;
    kind?: "read" | "write";
    fields: string[];
    selector?: string[];
    storageSystem?: string;
    scope?: string;
    accessPath?: string;
  }

  const orders = makeProvider({
    container: "orders",
    fields: [{ name: "id" }, { name: "total" }, { name: "note" }],
  });
  const lookup = makeAccessSummary({
    name: "lookup",
    file: "src/orders.ts",
    accesses: [{ container: "orders", kind: "read", fields: ["id"] }],
  });

  function querying(query: Query): BehavioralSummary {
    return makeAccessSummary({
      name: "export",
      file: "src/export.ts",
      accesses: [{ kind: "read", ...query }],
    });
  }

  /** The unused columns of `orders`, each as `column level`, and what went unchecked. */
  function checked(...summaries: BehavioralSummary[]): {
    unused: string[];
    reasons: string[];
    unchecked: UncheckedStore[];
  } {
    const unchecked: UncheckedStore[] = [];
    const unused = checkStorage(
      [orders, lookup, ...summaries],
      undefined,
      undefined,
      unchecked,
    ).filter(({ kind }) => kind === "boundaryFieldUnused");
    return {
      unused: unused.map(
        ({ description, confidence }) =>
          `${/declares "(\w+)"/.exec(description)?.[1]} ${confidence?.level ?? "high"}`,
      ),
      reasons: unused.flatMap(({ confidence }) => confidence?.reasons ?? []),
      unchecked,
    };
  }

  it("is reported with low confidence and the query as the reason", () => {
    const { unused, reasons, unchecked } = checked(
      querying({ container: "{table}", fields: ["total"] }),
    );

    expect(unused).toEqual(["total low", "note high"]);
    expect(reasons).toEqual([
      'src/export.ts::export (line 1) reads "total" from postgresql:{table}, and suss couldn\'t tell which one that is',
    ]);
    expect(unchecked).toEqual([
      {
        consumer: "src/export.ts::export",
        name: "export",
        store: "postgresql:{table}",
        kind: "read",
        file: "src/export.ts",
        line: 1,
        reason: "suss couldn't read the name, and it may be orders",
      },
    ]);
  });

  it.each<[string, Query, string[]]>([
    [
      "a table suss read nothing of",
      { container: null, fields: ["total"] },
      ["total low", "note high"],
    ],
    [
      "a column the query only filters on",
      { container: null, fields: ["id"], selector: ["note"] },
      ["total high", "note low"],
    ],
    [
      "a query that reads every column",
      { container: null, fields: ["*"] },
      ["total low", "note low"],
    ],
    [
      "a write",
      { container: null, kind: "write", fields: ["note"] },
      ["total high", "note low"],
    ],
  ])("is in doubt for %s", (_what, query, unused) => {
    expect(checked(querying(query)).unused).toEqual(unused);
  });

  it("is in doubt for a part of the name when several tables fit it", () => {
    const { unused, unchecked } = checked(
      makeProvider({ container: "ordinals", fields: [{ name: "id" }] }),
      querying({ container: "ord{rest}", fields: ["total"] }),
    );

    expect(unused).toEqual(["total low", "note high"]);
    expect(unchecked.map(({ reason }) => reason)).toEqual([
      "suss read only part of the name, and it may be orders or ordinals",
    ]);
  });

  it("counts as used when the query's name fits one table only, and that query was compared", () => {
    const { unused, unchecked } = checked(
      querying({ container: "ord{rest}", fields: ["total"] }),
    );

    expect(unused).toEqual(["note high"]);
    expect(unchecked).toEqual([]);
  });

  it.each<[string, Query]>([
    [
      "a part of the name that doesn't fit",
      { container: "archive_{table}", fields: ["total"] },
    ],
    [
      "another engine",
      { container: null, storageSystem: "mysql", fields: ["total"] },
    ],
    [
      "another database",
      { container: null, scope: "reporting", fields: ["total"] },
    ],
    ["an index", { container: null, accessPath: "by-day", fields: ["total"] }],
    ["a write without columns", { container: null, kind: "write", fields: [] }],
  ])("stays certain for %s, which isn't listed either", (_what, query) => {
    const { unused, unchecked } = checked(querying(query));

    expect(unused).toEqual(["total high", "note high"]);
    expect(unchecked).toEqual([]);
  });

  it("stays certain when another service runs the query", () => {
    const inWorkspace = (
      summary: BehavioralSummary,
      workspace: string,
    ): BehavioralSummary => ({
      ...summary,
      location: { ...summary.location, workspace },
    });
    const unchecked: UncheckedStore[] = [];
    const findings = checkStorage(
      [
        inWorkspace(orders, "shop"),
        inWorkspace(lookup, "shop"),
        inWorkspace(querying({ container: null, fields: ["*"] }), "billing"),
      ],
      undefined,
      undefined,
      unchecked,
    );

    expect(findings.map(({ confidence }) => confidence)).toEqual([
      undefined,
      undefined,
    ]);
    expect(unchecked).toEqual([]);
  });

  it("is in doubt for a column that code writes only when the query reads it", () => {
    const writes = makeAccessSummary({
      name: "create",
      file: "src/create.ts",
      accesses: [
        { container: "orders", kind: "write", fields: ["total", "note"] },
      ],
    });

    expect(
      checked(
        writes,
        querying({ container: null, kind: "write", fields: ["note"] }),
        querying({ container: null, fields: ["total"] }),
      ).unused,
    ).toEqual(["total low", "note high"]);
  });

  it("lists a query once when several paths make it, and counts a long list of tables", () => {
    const query = querying({ container: null, fields: ["total"] });
    const [path] = query.transitions;
    const { unchecked } = checked(
      ...["users", "carts", "items"].map((container) =>
        makeProvider({ container, fields: [{ name: "id" }] }),
      ),
      {
        ...query,
        transitions: path === undefined ? [] : [path, { ...path, id: "t1" }],
      },
    );

    expect(unchecked.map(({ store, reason }) => [store, reason])).toEqual([
      [
        "postgresql:<unnamed container>",
        "suss couldn't read the name, and it may be any of 4 declared here",
      ],
    ]);
  });
});

describe("what storage pairing takes for granted", () => {
  it("reads a summary that states no workspace as a single-project run", () => {
    const declaring = {
      ...makeProvider({ container: "users", fields: [{ name: "id" }] }),
      location: {
        file: "billing/schema.prisma",
        range: { start: 1, end: 10 },
        exportName: null,
        workspace: "billing",
      },
    };
    const querying = makeAccessSummary({
      name: "readProfile",
      file: "shared/src/handler.ts",
      accesses: [{ container: "users", kind: "read", fields: ["email"] }],
    });

    const unknown = checkStorage([declaring, querying]).filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );
    expect(unknown).toHaveLength(1);
    expect(unknown[0]?.description).toContain("email");
  });

  it("compares the name a query selects against the name the schema declares, letter for letter", () => {
    const unknown = checkStorage([
      makeProvider({ container: "users", fields: [{ name: "created_at" }] }),
      makeAccessSummary({
        name: "listUsers",
        file: "src/listUsers.ts",
        accesses: [{ container: "users", kind: "read", fields: ["createdAt"] }],
      }),
    ]).filter((f) => f.kind === "boundaryFieldUnknown");

    expect(unknown).toHaveLength(1);
    expect(unknown[0]?.severity).toBe("error");
    expect(unknown[0]?.description).toContain("createdAt");
  });

  it("reads any secondary access path as one that copies part of an item", () => {
    const unknown = checkStorage([
      makeProvider({
        container: "users",
        storageSystem: "postgresql",
        accessPath: "users_by_email_idx",
        fields: [{ name: "email" }],
      }),
      makeAccessSummary({
        name: "findByEmail",
        file: "src/findByEmail.ts",
        accesses: [
          {
            container: "users",
            storageSystem: "postgresql",
            accessPath: "users_by_email_idx",
            kind: "read",
            fields: ["*"],
          },
        ],
      }),
    ]).filter((f) => f.kind === "boundaryFieldUnknown");

    expect(unknown).toHaveLength(1);
    expect(unknown[0]?.severity).toBe("error");
  });

  it("says a store refuses a selector that is not a key, whichever store it is", () => {
    const mismatch = checkStorage([
      makeProvider({
        container: "users",
        storageSystem: "postgresql",
        keyFields: ["id"],
        fields: [{ name: "id" }, { name: "email" }],
      }),
      makeAccessSummary({
        name: "findByEmail",
        file: "src/findByEmail.ts",
        accesses: [
          {
            container: "users",
            storageSystem: "postgresql",
            kind: "read",
            fields: ["id"],
            selector: ["email"],
          },
        ],
      }),
    ]).filter((f) => f.kind === "boundarySelectorMismatch");

    expect(mismatch).toHaveLength(1);
    expect(mismatch[0]?.severity).toBe("error");
    expect(mismatch[0]?.description).toContain("postgresql");
  });
});
