import { describe, expect, it } from "vitest";

import { boundaryKey, restBinding } from "@suss/ir-core";

import {
  alreadyHidden,
  beforeHiding,
  hideSecrets,
  hideSecretsInRecord,
  markCopy,
  recordFromCache,
} from "./hiddenSummaries.js";
import { secretsUnder, withSecrets } from "./secretsRead.js";

const MADE_UP = "Example-Value-1";
const HIDDEN_ARGUMENT = { kind: "identifier", name: "<hidden>" };
const HIDDEN_VALUE_REF = { type: "unresolved", sourceText: "<hidden>" };

const text = (value: string) => ({ kind: "string", value });
const literal = (value: string) => ({ type: "literal", value });
const dependency = (name: string, ...accessChain: string[]) => ({
  type: "dependency",
  name,
  accessChain,
});

function call(callee: string, ...args: unknown[]) {
  return { type: "invocation", callee, args, async: false };
}

function hiddenArgs(callee: string, ...args: unknown[]): unknown[] {
  return hideSecrets(call(callee, ...args)).args;
}

function summaryWith(parts: {
  conditions?: unknown[];
  effects?: unknown[];
  output?: unknown;
  metadata?: unknown;
}) {
  return {
    kind: "handler",
    identity: { name: "handler", exportPath: ["handler"] },
    inputs: [],
    transitions: [
      {
        id: "one",
        conditions: parts.conditions ?? [],
        effects: parts.effects ?? [],
        output: parts.output ?? { type: "void" },
      },
    ],
    ...(parts.metadata === undefined ? {} : { metadata: parts.metadata }),
  };
}

describe("a summary's id", () => {
  function idAt(path: string, recognition = "fetch") {
    const boundaryBinding = restBinding({
      transport: "http",
      method: "POST",
      path,
      recognition,
    });
    const id = `src/notify.ts::notify#${boundaryKey(boundaryBinding)}`;
    const summary = {
      ...summaryWith({}),
      identity: { name: "notify", exportPath: null, boundaryBinding, id },
    };
    return { id, hidden: hideSecrets(summary).identity.id };
  }

  it.each([
    [
      "/services/T0EXAMPLE/B0EXAMPLE/Example-Value-1",
      "/services/t0example/b0example/<hidden>",
    ],
    [
      "/bot123456789:Example_Value_1/sendMessage",
      "/bot123456789:<hidden>/sendmessage",
    ],
    ["/keys/AKIAEXAMPLE000000001/rotate", "/keys/<hidden>/rotate"],
  ])("has the key of the boundary with %s hidden", (path, key) => {
    const { id, hidden } = idAt(path);
    expect(id).toMatch(/example.value.1|akiaexample/i);
    expect(hidden).toBe(`src/notify.ts::notify#POST ${key}`);
  });

  it("stays when nothing in the boundary is hidden", () => {
    const { id, hidden } = idAt("/services/:team/orders");
    expect(hidden).toBe(id);
  });
});

describe("arguments", () => {
  it("hides a field with the name of a secret", () => {
    expect(
      hiddenArgs("db.connect", {
        kind: "object",
        fields: { user: text("app"), password: text(MADE_UP) },
      }),
    ).toEqual([
      {
        kind: "object",
        fields: { user: text("app"), password: HIDDEN_ARGUMENT },
      },
    ]);
  });

  it("hides a keyword argument with the name of a secret", () => {
    expect(
      hiddenArgs("Client", {
        kind: "keywords",
        fields: {
          api_key: text(MADE_UP),
          timeout: { kind: "number", value: 5 },
        },
      }),
    ).toEqual([
      {
        kind: "keywords",
        fields: {
          api_key: HIDDEN_ARGUMENT,
          timeout: { kind: "number", value: 5 },
        },
      },
    ]);
  });

  it("hides what a key is set to when the key is the argument before it", () => {
    expect(hiddenArgs("headers.set", text("x-api-key"), text(MADE_UP))).toEqual(
      [text("x-api-key"), HIDDEN_ARGUMENT],
    );
  });

  const inside = (callee: string, ...args: unknown[]) => ({
    kind: "call",
    callee,
    args,
  });
  const list = (...items: unknown[]) => ({ kind: "array", items });

  it.each<[string, unknown[], unknown[]]>([
    ["request.bearer_auth", [text(MADE_UP)], [HIDDEN_ARGUMENT]],
    [
      "request.basic_auth",
      [text("app-1"), inside("Some", text(MADE_UP))],
      [text("app-1"), inside("Some", HIDDEN_ARGUMENT)],
    ],
    [
      "r.SetBasicAuth",
      [text("app-1"), text(MADE_UP)],
      [text("app-1"), HIDDEN_ARGUMENT],
    ],
    [
      "api.setToken",
      [text(MADE_UP), { kind: "object", fields: {} }],
      [HIDDEN_ARGUMENT, { kind: "object", fields: {} }],
    ],
    [
      "request.query",
      [list(list(text("api_key"), text(MADE_UP)))],
      [list(list(text("api_key"), HIDDEN_ARGUMENT))],
    ],
    [
      "headers.set",
      [text("x-api-key"), inside("new String", text(MADE_UP))],
      [text("x-api-key"), inside("new String", HIDDEN_ARGUMENT)],
    ],
  ])("hides only the secret that %s is made with", (callee, args, hidden) => {
    expect(hiddenArgs(callee, ...args)).toEqual(hidden);
  });

  it("keeps a user's name", () => {
    const user = [text("app-1"), { kind: "identifier", name: "None" }];
    expect(hiddenArgs("request.basic_auth", ...user)).toEqual(user);
  });

  it.each([
    ["password1", "password2"],
    ["/token", "/update-user"],
  ])("keeps a list of two names or paths, %s and %s", (first, second) => {
    const names = [list(text(first), text(second))];
    expect(hiddenArgs("form.fields", ...names)).toEqual(names);
  });

  it("hides the first text of a pair too when it's a secret itself", () => {
    const value = text("Other-Value-1");
    const first = withSecrets(text("api_token-1"), ["api_token-1"]);
    const hidden = [list(HIDDEN_ARGUMENT, HIDDEN_ARGUMENT)];
    expect(hiddenArgs("sign", list(first, value))).toEqual(hidden);
    const tokens = list(text("api_token-1"), value);
    expect(hiddenArgs("sign", { kind: "object", fields: { tokens } })).toEqual([
      { kind: "object", fields: { tokens: hidden[0] } },
    ]);
  });

  it("hides it in a call that's written as source text", () => {
    const from = { type: "dependency", name: "client", accessChain: [] };
    const signed = (...args: string[]) => ({
      type: "derived",
      from,
      derivation: { type: "methodCall", method: "basic_auth", args },
    });
    expect(hideSecrets(signed('"app-1"', `Some("${MADE_UP}")`))).toEqual(
      signed('"app-1"', 'Some("<hidden>")'),
    );
  });

  it.each(["body", "args", "matches"])(
    "hides it in the call that a field called %s is made with",
    (field) => {
      const signed = (value: unknown) => ({
        kind: "object",
        fields: {
          [field]: {
            kind: "call",
            callee: "headers.set",
            args: [text("x-api-key"), value],
          },
        },
      });
      expect(hiddenArgs("fetch", signed(text(MADE_UP)))).toEqual([
        signed(HIDDEN_ARGUMENT),
      ]);
    },
  );

  it("hides what was read under the name of a secret, and never writes the list of it", () => {
    const read = (value: string, name: string, ...secrets: string[]) =>
      withSecrets(text(value), secretsUnder(name, secrets));
    expect(
      hiddenArgs(
        "login",
        read(MADE_UP, "API_TOKEN", MADE_UP),
        read(`v1:${MADE_UP}`, "API_TOKEN", MADE_UP),
        read("user:admin", "PASSWORD", "admin"),
        read("two words", "API_TOKEN", "two words"),
        read("bearer", "TOKEN_TYPE", "bearer"),
        read("x-api-key", "API_KEY_HEADER", "x-api-key"),
      ),
    ).toEqual([
      HIDDEN_ARGUMENT,
      text("v1:<hidden>"),
      HIDDEN_ARGUMENT,
      text("two words"),
      text("bearer"),
      text("x-api-key"),
    ]);
  });

  it("hides such a text in a condition and in a body too", () => {
    const literal = { type: "literal", value: MADE_UP };
    const secret = withSecrets(literal, [MADE_UP]);
    const caller = { type: "dependency", name: "headers", accessChain: ["x"] };
    const comparison = (right: object) => ({
      type: "comparison",
      left: caller,
      op: "eq",
      right,
    });
    const body = (current: object) => ({
      type: "record",
      properties: { current },
    });
    expect(
      hideSecrets([{ conditions: [comparison(secret)], body: body(secret) }]),
    ).toEqual([
      {
        conditions: [
          comparison({ type: "unresolved", sourceText: "<hidden>" }),
        ],
        body: body({ type: "text" }),
      },
    ]);
  });

  it("keeps a route and a value that only have the same text as a short secret", () => {
    const read = { binding: { path: "/admin" }, role: text("admin") };
    const login = withSecrets(text("admin"), ["admin"]);
    expect(hideSecrets([{ ...read, login }])).toEqual([
      { ...read, login: HIDDEN_ARGUMENT },
    ]);
  });

  it("hides the argument a comparing call puts beside a secret", () => {
    expect(
      hiddenArgs(
        "crypto.timingSafeEqual",
        { kind: "identifier", name: "req.token" },
        text(MADE_UP),
      ),
    ).toEqual([{ kind: "identifier", name: "req.token" }, HIDDEN_ARGUMENT]);
  });

  it("hides only the secret parts of a URL", () => {
    expect(
      hiddenArgs(
        "fetch",
        text(`https://u:${MADE_UP}@h.example/a?api_key=${MADE_UP}&page=2`),
      ),
    ).toEqual([text("https://u:<hidden>@h.example/a?api_key=<hidden>&page=2")]);
  });

  it("hides a literal in the source text of an argument", () => {
    const name = `{ "Authorization": "Bearer ${MADE_UP}", "page": "2" }`;
    expect(hiddenArgs("get", { kind: "identifier", name })).toEqual([
      {
        kind: "identifier",
        name: '{ "Authorization": "Bearer <hidden>", "page": "2" }',
      },
    ]);
  });
});

describe("conditions", () => {
  const compared = (left: unknown, right: unknown) =>
    hideSecrets({ type: "comparison", left, op: "eq", right });

  it("hides what a secret is compared with, on either side", () => {
    const password = dependency("settings", "adminPassword");
    expect(compared(password, literal(MADE_UP)).right).toEqual(
      HIDDEN_VALUE_REF,
    );
    expect(compared(literal(MADE_UP), password).left).toEqual(HIDDEN_VALUE_REF);
  });

  it("takes the name from the header a value is read from", () => {
    const header = {
      type: "derived",
      from: dependency("request", "headers"),
      derivation: { type: "methodCall", method: "get", args: ['"x-token"'] },
    };
    expect(compared(header, literal(MADE_UP)).right).toEqual(HIDDEN_VALUE_REF);
    expect(
      compared(
        { type: "unresolved", sourceText: 'request.headers["x-token"]' },
        literal(MADE_UP),
      ).right,
    ).toEqual(HIDDEN_VALUE_REF);
  });

  it("keeps a comparison with anything else", () => {
    const status = compared(
      dependency("order", "status"),
      literal("Shipped-1"),
    );
    expect(status.right).toEqual(literal("Shipped-1"));
    const kind = compared(
      { type: "unresolved", sourceText: "typeof token" },
      literal("string"),
    );
    expect(kind.right).toEqual(literal("string"));
  });
});

describe("bodies, defaults and settings", () => {
  it("turns a hidden field of a body into a text of which nothing else is known", () => {
    const body = {
      type: "record",
      properties: { token: literal(MADE_UP), kind: literal("bearer") },
    };
    expect(hideSecrets({ type: "response", body }).body).toEqual({
      type: "record",
      properties: { token: { type: "text" }, kind: literal("bearer") },
    });
  });

  it("hides it in a field of a body called like a part of a summary", () => {
    const record = (properties: object) => ({ type: "record", properties });
    const hidden = record({ token: { type: "text" } });
    const own = record({ token: literal(MADE_UP) });
    expect(
      hideSecrets({ body: record({ metadata: own, args: own }) }).body,
    ).toEqual(record({ metadata: hidden, args: hidden }));
  });

  it("hides what a client compares a field with, by the last name in its path", () => {
    const tested = (path: string[], ...equals: string[]) => ({ path, equals });
    const expectedInput = {
      type: "record",
      properties: {},
      readsTested: [
        tested(["code"], "LIMIT"),
        tested(["session", "token"], MADE_UP),
        { path: ["error"], unread: "isReady(data.error)" },
      ],
    };
    expect(hideSecrets({ expectedInput }).expectedInput.readsTested).toEqual([
      tested(["code"], "LIMIT"),
      tested(["session", "token"], "<hidden>"),
      { path: ["error"], unread: "isReady(data.error)" },
    ]);
  });

  it("hides the default of a setting and the value a deployment gives one", () => {
    expect(
      hideSecrets({ class: "config-read", name: "API_KEY", default: MADE_UP }),
    ).toEqual({ class: "config-read", name: "API_KEY", default: "<hidden>" });
    expect(
      hideSecrets({ envVarValues: { DB_PASSWORD: MADE_UP, STAGE: MADE_UP } }),
    ).toEqual({ envVarValues: { DB_PASSWORD: "<hidden>", STAGE: MADE_UP } });
  });

  it("keeps the name of a table, a queue or a secret in a store", () => {
    const envVarValues = {
      TOKENS_TABLE: "prod-tokens-v1",
      PASSWORD_RESET_QUEUE: "resets-v1",
      DB_PASSWORD: "arn:aws:secretsmanager:us-east-1:000000000000:secret:db",
    };
    expect(hideSecrets({ envVarValues })).toEqual({ envVarValues });
  });
});

describe("one summary", () => {
  const asDefault = {
    type: "interaction",
    interaction: { class: "config-read", name: "API_KEY", default: MADE_UP },
  };

  it("hides a secret again where the summary has it under another name", () => {
    const [transition] = hideSecrets([
      summaryWith({
        effects: [asDefault, call("log", text(MADE_UP), text("Other-Value-1"))],
        output: {
          type: "return",
          value: { type: "record", properties: { fallback: literal(MADE_UP) } },
        },
      }),
    ])[0]?.transitions as Array<Record<string, any>>;
    expect(transition?.effects[1].args).toEqual([
      HIDDEN_ARGUMENT,
      text("Other-Value-1"),
    ]);
    expect(transition?.output.value.properties.fallback).toEqual({
      type: "text",
    });
  });

  it("keeps the same text in another summary, and a plain word everywhere", () => {
    const other = summaryWith({ effects: [call("log", text(MADE_UP))] });
    const [, kept] = hideSecrets([
      summaryWith({ effects: [asDefault] }),
      other,
    ]);
    expect(kept).toBe(other);

    const word = summaryWith({
      effects: [
        call("connect", {
          kind: "object",
          fields: { password: text("development") },
        }),
        call("log", text("development")),
      ],
    });
    expect(hideSecrets(word).transitions[0]?.effects[1]).toEqual(
      call("log", text("development")),
    );
  });

  it("hides the same in a summary and in a record that has it", () => {
    const one = summaryWith({ effects: [asDefault] });
    const other = summaryWith({ effects: [call("log", text(MADE_UP))] });
    const record = {
      walked: [{ summary: one }, { summary: other }],
      passedOn: [text(MADE_UP)],
    };
    expect(hideSecrets(record)).toEqual({
      walked: [{ summary: hideSecrets(one) }, { summary: other }],
      passedOn: [HIDDEN_ARGUMENT],
    });
  });

  it("says the same when it runs over its own output", () => {
    const summary = summaryWith({
      conditions: [
        {
          type: "comparison",
          left: dependency("body", "password"),
          op: "eq",
          right: literal(MADE_UP),
        },
      ],
      effects: [asDefault, call("log", text(MADE_UP))],
      metadata: { runtimeContract: { envVarValues: { TOKEN: MADE_UP } } },
    });
    const once = hideSecrets([summary]);
    expect(JSON.stringify(once)).not.toContain(MADE_UP);
    expect(hideSecrets(once)).toBe(once);
  });

  it("changes nothing it was given, and gives back what has nothing to hide", () => {
    const summary = summaryWith({ effects: [asDefault] });
    const before = JSON.stringify(summary);
    hideSecrets([summary]);
    expect(JSON.stringify(summary)).toBe(before);

    const plain = [summaryWith({ effects: [call("log", text("saved"))] })];
    expect(hideSecrets(plain)).toBe(plain);
  });

  it("keeps an effect that two transitions share one object", () => {
    const summary = summaryWith({ effects: [asDefault] });
    const twice = {
      ...summary,
      transitions: [...summary.transitions, ...summary.transitions],
    };
    const [first, second] = hideSecrets(twice).transitions;
    expect(first?.effects[0]).toBe(second?.effects[0]);
  });
});

describe("a second walk", () => {
  const password = (value: string) =>
    call("connect", { kind: "object", fields: { password: text(value) } });

  it("skips transitions that a walk gave back, so nobody may add to them in place", () => {
    const [summary] = hideSecrets([summaryWith({ effects: [] })]);
    summary?.transitions[0]?.effects.push(password(MADE_UP));
    expect(JSON.stringify(hideSecrets([summary]))).toContain(MADE_UP);
  });

  it("reads what a command sets on a summary after the first one", () => {
    const [summary] = hideSecrets([summaryWith({ metadata: { one: {} } })]);
    const changed = {
      ...summary,
      metadata: { one: {}, deployed: { envVarValues: { API_KEY: MADE_UP } } },
    };
    expect(JSON.stringify(hideSecrets([changed]))).not.toContain(MADE_UP);
  });

  it("reads new transitions made from old ones", () => {
    const [summary] = hideSecrets([summaryWith({ effects: [] })]);
    const changed = {
      ...summary,
      transitions: summary?.transitions.map((transition) => ({
        ...transition,
        effects: [password(MADE_UP)],
      })),
    };
    expect(JSON.stringify(hideSecrets([changed]))).not.toContain(MADE_UP);
  });

  it("reads marked transitions again when the summary has a secret beside them", () => {
    const [summary] = hideSecrets([
      summaryWith({ effects: [call("log", text(MADE_UP))] }),
    ]);
    const changed = {
      ...summary,
      metadata: { deployed: { envVarValues: { API_KEY: MADE_UP } } },
    };
    expect(JSON.stringify(hideSecrets([changed]))).not.toContain(MADE_UP);
  });

  it("skips what was read from a cache", () => {
    const stored = alreadyHidden([
      summaryWith({
        effects: [password(MADE_UP)],
        metadata: { deployed: { envVarValues: { API_KEY: MADE_UP } } },
      }),
    ]);
    expect(hideSecrets(stored)).toBe(stored);
  });

  it("looks at the new parts of a record only, unless one has something to hide", () => {
    const old = { units: [call("log", text(MADE_UP))], walked: { key: "one" } };
    recordFromCache(old);
    const same = { units: [...old.units], walked: old.walked, facts: "" };
    expect(hideSecretsInRecord(same)).toBe(same);

    const added = { ...same, facts: { API_KEY: MADE_UP } };
    expect(JSON.stringify(hideSecretsInRecord(added))).not.toContain(MADE_UP);
  });

  it("skips a copy of a summary that a record from the cache has", () => {
    const summary = summaryWith({ effects: [password(MADE_UP)] });
    recordFromCache({ units: [{ dedup: "one", summary }] });
    const copy = markCopy(
      { ...summary, transitions: [...summary.transitions] },
      summary,
    );
    expect(hideSecrets(copy)).toBe(copy);
  });

  it("hides the same as ever in a record without a part from the cache", () => {
    const record = { units: [password(MADE_UP)] };
    expect(hideSecretsInRecord(record)).toEqual(hideSecrets(record));
    expect(JSON.stringify(hideSecretsInRecord(record))).not.toContain(MADE_UP);
  });

  it("gives two summaries that share a type definition a hidden one, and leaves the shared one alone", () => {
    const shape = (token: unknown) => ({
      type: "record",
      properties: { token },
    });
    const shared = { Session: shape(literal(MADE_UP)) };
    const summaries = [1, 2].map(() => ({
      ...summaryWith({}),
      definitions: shared,
    }));
    const [first, second] = hideSecrets(summaries);
    expect(first?.definitions).toEqual({ Session: shape({ type: "text" }) });
    expect(second?.definitions).toBe(first?.definitions);
    expect(shared).toEqual({ Session: shape(literal(MADE_UP)) });
    expect(hideSecrets(structuredClone(summaries))).toEqual([first, second]);
  });

  it("hides the same for two summaries with one metadata object", () => {
    const deployed = { envVarValues: { API_KEY: MADE_UP } };
    const summaries = [1, 2].map(() =>
      summaryWith({
        effects: [call("log", text(MADE_UP))],
        metadata: { deployed },
      }),
    );
    const [first, second] = hideSecrets(summaries);
    expect(second).toEqual(first);
    expect(JSON.stringify(second)).not.toContain(MADE_UP);
  });
});

describe("beforeHiding", () => {
  it("gives back an effect as it was before the first of two walks", () => {
    const effect = call(
      "connect",
      { kind: "object", fields: { password: text(MADE_UP) } },
      text("Other-Value-1"),
    );
    const once = hideSecrets(summaryWith({ effects: [effect] }));
    const twice = hideSecrets({
      ...once,
      metadata: { deployed: { envVarValues: { API_KEY: "Other-Value-1" } } },
    });
    const hidden = twice.transitions[0]?.effects[0] as typeof effect;
    expect(JSON.stringify(hidden)).not.toContain("Value-1");
    expect(hidden).not.toEqual(once.transitions[0]?.effects[0]);
    expect(beforeHiding(hidden)).toBe(effect);
  });

  it("gives back the same object when nobody knows an earlier one", () => {
    const fromFile = call("connect", HIDDEN_ARGUMENT);
    expect(beforeHiding(fromFile)).toBe(fromFile);
  });
});

describe("a copy of a summary", () => {
  const copyOf = <T extends { transitions: unknown }>(original: T): T =>
    markCopy(structuredClone(original), original);
  const deployed = { envVarValues: { API_KEY: MADE_UP } };
  const password = call("connect", {
    kind: "object",
    fields: { password: text(MADE_UP) },
  });

  it("isn't searched when the original had nothing to hide", () => {
    const original = summaryWith({ effects: [] });
    const copy = copyOf(original);
    hideSecrets([original]);
    copy.transitions[0]?.effects.push(password);
    expect(hideSecrets(copy)).toBe(copy);
  });

  it("is searched when nothing has looked at the original yet", () => {
    const copy = copyOf(summaryWith({ effects: [password] }));
    expect(JSON.stringify(hideSecrets(copy))).not.toContain(MADE_UP);
  });

  it.each([
    ["in its effects", { effects: [password] }],
    ["in its metadata", { metadata: { deployed } }],
    [
      "in its metadata, and again in its effects",
      { effects: [call("log", text(MADE_UP))], metadata: { deployed } },
    ],
  ])("hides the same as the original with a secret %s", (_where, parts) => {
    const original = summaryWith(parts);
    const copy = copyOf(original);
    const hidden = hideSecrets(original);
    expect(JSON.stringify(hidden)).not.toContain(MADE_UP);
    expect(hideSecrets({ record: copy })).toEqual({ record: hidden });
  });
});

describe("text that stays", () => {
  it("keeps what a summary says about a parameter or a column named like a secret", () => {
    const named = {
      inputs: [
        { type: "parameter", name: "token", role: "header", from: "header" },
      ],
      interaction: { name: "session_token", fields: ["id", "expires_at"] },
    };
    expect(hideSecrets(named)).toBe(named);
  });

  it.each([
    ["params.permit", ["website_token", "locale"]],
    ["s.fetch", ["https://api.example/oauth/access_token", "post"]],
    ["OpenSSL::HMAC.hexdigest", ["SHA256", "body"]],
    ["log.warn", ["A secret is required for basic authentication."]],
    ["headers.set", ["WWW-Authenticate", 'Bearer realm="items-api"']],
    ["constantTimeEqual", ["hex"]],
  ])("keeps the names and kinds passed to %s", (callee, passed) => {
    const args = [
      ...passed.map(text),
      { kind: "identifier", name: "client_secret" },
    ];
    expect(hiddenArgs(callee, ...args)).toEqual(args);
  });

  it("keeps and hides the same after more texts than it remembers", () => {
    const written = `connect({ password: "${MADE_UP}" })`;
    const before = hideSecrets([written, "orders"]);
    hideSecrets(Array.from({ length: 100_001 }, (_, at) => `order ${at}`));
    expect(before).toEqual(['connect({ password: "<hidden>" })', "orders"]);
    expect(hideSecrets([written, "orders"])).toEqual(before);
  });

  it("keeps a limit, and the start that every key of a kind has", () => {
    const settings = {
      kind: "object",
      fields: {
        refreshToken: text("abcd_"),
        ACCESS_TOKEN_VALIDITY: text("86400000"),
      },
    };
    expect(hiddenArgs("configure", settings)).toEqual([settings]);
  });

  it("hides each value in a list and keeps the other fields of an object", () => {
    const user = { kind: "object", fields: { user: text("App-User-1") } };
    expect(
      hiddenArgs("connect", {
        kind: "object",
        fields: {
          tokens: { kind: "array", items: [text(MADE_UP)] },
          credentials: user,
        },
      }),
    ).toEqual([
      {
        kind: "object",
        fields: {
          tokens: { kind: "array", items: [HIDDEN_ARGUMENT] },
          credentials: user,
        },
      },
    ]);
  });

  it.each([
    ["a message", { password: literal("Password is required") }],
    ["the kind of a token", { tokenType: literal("Bearer") }],
    ["a grant", { grant_type: literal("refresh_token") }],
    ["a value from elsewhere", { password: literal("${DB_PASSWORD}") }],
  ])("keeps %s", (_what, properties) => {
    const body = { type: "record", properties };
    expect(hideSecrets({ body })).toEqual({ body });
  });
});
