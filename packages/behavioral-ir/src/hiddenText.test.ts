import { describe, expect, it } from "vitest";

import { hideSecretsInText, hideSecretValue } from "./hiddenText.js";

const MADE_UP = "Example-Value-1";

describe("hideSecretsInText", () => {
  it.each([
    ["an object", `{ password: "${MADE_UP}" }`, '{ password: "<hidden>" }'],
    ["a hash", `{ :token => '${MADE_UP}' }`, "{ :token => '<hidden>' }"],
    [
      "a keyword",
      `connect(api_key="${MADE_UP}")`,
      'connect(api_key="<hidden>")',
    ],
    [
      "a comparison",
      `headers["x-token"] == "${MADE_UP}"`,
      'headers["x-token"] == "<hidden>"',
    ],
    [
      "a comparison the other way round",
      `"${MADE_UP}" === user.password`,
      '"<hidden>" === user.password',
    ],
    [
      "a default",
      `process.env.API_KEY ?? "${MADE_UP}"`,
      'process.env.API_KEY ?? "<hidden>"',
    ],
    [
      "a default given to a call",
      `ENV.fetch("API_KEY", "${MADE_UP}")`,
      'ENV.fetch("API_KEY", "<hidden>")',
    ],
    [
      "a URL in a template",
      `\`https://u:${MADE_UP}@h.example/\${id}?token=${MADE_UP}\``,
      "`https://u:<hidden>@h.example/${id}?token=<hidden>`",
    ],
    ["a header in a template", `\`Bearer ${MADE_UP}\``, "`Bearer <hidden>`"],
    [
      "a dictionary, after a value without quotes",
      `{"ok": True, "token": "${MADE_UP}"}`,
      '{"ok": True, "token": "<hidden>"}',
    ],
    [
      "a hash with symbols, after a value without quotes",
      `{ :ok => true, :token => "${MADE_UP}" }`,
      '{ :ok => true, :token => "<hidden>" }',
    ],
    [
      "a hash with labels, after a value without quotes",
      `{ ok: true, token: "${MADE_UP}" }`,
      '{ ok: true, token: "<hidden>" }',
    ],
    [
      "an object inside another one",
      `{ ok: true, auth: { retry: 3, token: "${MADE_UP}" } }`,
      '{ ok: true, auth: { retry: 3, token: "<hidden>" } }',
    ],
    [
      "an object with its key in quotes",
      `{ ok: true, "api-key": "${MADE_UP}" }`,
      '{ ok: true, "api-key": "<hidden>" }',
    ],
    [
      "a hash after a text",
      `login("app", "token" => "${MADE_UP}", "next" => "/")`,
      'login("app", "token" => "<hidden>", "next" => "/")',
    ],
  ])("hides the value in %s", (_what, source, hidden) => {
    expect(hideSecretsInText(source)).toBe(hidden);
  });

  it.each([
    "`Bearer ${token}`",
    'f"Bearer {token}"',
    '"Bearer #{token}"',
    'user.password == other["password"]',
    'raise Error("Password is required")',
    'params.require("token", "string")',
    '{ type: "password", tokenType: "Bearer" }',
    "Basic information about the project",
    "A secret is required if you are using basic authentication.",
    'Bearer error="insufficient_scope", resource_metadata="/docs"',
    "a||o&&u.tokens==null?u.base:u.tokens",
    "a||o&&u.tokens=n?u.base:u.tokens",
    '["SMTP_PASSWORD", "OAUTH2_TOKEN"]',
    'crypto.timingSafeEqual(Buffer.from(token, "hex"), other)',
    '{"password", "organization", "role"}',
    'params.permit("website_token", "locale")',
    "check(name, passed ? 'PASS' : 'FAIL')",
    '{"loc": ["password"], "type": "value_error"}',
    'fetch("https://api.example/oauth/access_token", "post")',
    "/api/items/{id}?page=2&sort=name",
    "/users/:token/confirm",
    "SELECT * FROM tokens WHERE token = $1",
  ])("keeps %s", (source) => {
    expect(hideSecretsInText(source)).toBe(source);
  });
});

describe("a whole source file", () => {
  it("keeps every line at its number", () => {
    const source = [
      "const key = `-----BEGIN PRIVATE KEY-----",
      "made-up",
      "-----END PRIVATE KEY-----`;",
      `const password = "${MADE_UP}";`,
      "start();",
    ].join("\n");
    expect(hideSecretsInText(source).split("\n")).toEqual([
      "const key = `<hidden>",
      "",
      "`;",
      'const password = "<hidden>";',
      "start();",
    ]);
  });

  const MEGABYTE = 1_000_000;
  const repeated = (piece: string) =>
    piece.repeat(Math.ceil(MEGABYTE / piece.length));

  // Reading one of these with a cost that grows with the square of its length takes minutes.
  it.each([
    ["an open quote after a name", repeated('password="')],
    ["single quotes", repeated("'")],
    ["single quotes after a name", `password=${repeated("'")}`],
    ["INSERTs that never end", repeated("insert into t (a) values (")],
    ["INSERTs with an open quote", repeated("insert into t (token) values ('")],
    ["roles with an open quote", repeated("create role a password '")],
    ["URLs without a space", repeated("a://b:c@")],
    ["an open password in a URL", `a://b:c/${repeated("@b.c")}`],
    ["a minified line", repeated('a.b=function(t){return t.token==="x"};')],
    ["a word", repeated("a")],
    ["a name in capitals", `password${repeated("A")}="b"`],
    ["a comparison with a long word", `"b"===${repeated("a")}.b`],
    ["a setting with spaces", `a=1;token=b${repeated(" ")}c;`],
    ["a key with spaces", `a=1;token${repeated(" ")}b;`],
    ["a key that never ends", repeated("-----BEGIN PRIVATE KEY-----")],
    ["webhooks", repeated("hooks.slack.com/services/T0/B0/")],
  ])("reads a megabyte of %s in a moment", (_what, source) => {
    const started = performance.now();
    const hidden = hideSecretsInText(`const password = "${MADE_UP}";${source}`);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(hidden).not.toContain(MADE_UP);
    hideSecretsInText(source);
    expect(performance.now() - started).toBeLessThan(4_000);
  });
});

describe("a webhook's URL", () => {
  // Put together here, so that no scanner takes this file for one with a webhook in it.
  const slack = ["hooks.slack.com/serv", "ices/T0EXAMPLE/B0EXAMPLE/made-up"];
  const discord = ["discord.com/api/web", "hooks/123456789012345678/made-up"];

  const workflow = ["hooks.slack.com/work", "flows/T0/A0/123456/made-up"];
  const telegram = ["api.telegram.org/bo", "t123456789:made-up-token"];

  it.each([
    [
      `https://${slack.join("")}`,
      "https://hooks.slack.com/services/T0EXAMPLE/B0EXAMPLE/<hidden>",
    ],
    [
      `fetch("https://${slack.join("")}/", { method: "POST" })`,
      'fetch("https://hooks.slack.com/services/T0EXAMPLE/B0EXAMPLE/<hidden>/", { method: "POST" })',
    ],
    [
      `https://${workflow.join("")}?a=b`,
      "https://hooks.slack.com/workflows/T0/A0/123456/<hidden>?a=b",
    ],
    [
      "/services/T0EXAMPLE/B0EXAMPLE/made-up",
      "/services/T0EXAMPLE/B0EXAMPLE/<hidden>",
    ],
    [
      "/workflows/T0EXAMPLE/A0EXAMPLE/123456/made-up",
      "/workflows/T0EXAMPLE/A0EXAMPLE/123456/<hidden>",
    ],
    [
      "/triggers/T0EXAMPLE/123456/made-up",
      "/triggers/T0EXAMPLE/123456/<hidden>",
    ],
    [
      `https://${telegram.join("")}/sendMessage?chat_id=1`,
      "https://api.telegram.org/bot123456789:<hidden>/sendMessage?chat_id=1",
    ],
    [
      "/file/bot123456789:made-up-token/a.png",
      "/file/bot123456789:<hidden>/a.png",
    ],
    [
      `https://${discord.join("")}/slack?wait=true`,
      "https://discord.com/api/webhooks/123456789012345678/<hidden>/slack?wait=true",
    ],
    [
      "/api/v10/webhooks/123456789012345678/made-up",
      "/api/v10/webhooks/123456789012345678/<hidden>",
    ],
  ])("hides the token in %s and keeps the ids", (url, hidden) => {
    expect(hideSecretsInText(url)).toBe(hidden);
    expect(hideSecretsInText(hidden)).toBe(hidden);
  });

  it.each([
    "/services/{team}/{channel}/{token}",
    "https://hooks.slack.com/services/${process.env.SLACK_PATH}",
    "https://hooks.slack.com/services/:team/:channel/:token",
    "/services/billing/invoices",
    "/services/TV/shows/latest",
    "/workflows/TEST/runs/42",
    "/triggers/EMAIL/daily",
    "/api/webhooks/{id}/{token}",
    "/api/webhooks/42/events",
    "/bot{token}/sendMessage",
    "https://api.telegram.org/bot${process.env.BOT}/sendMessage",
    "/bot42/messages",
  ])("leaves %s", (url) => {
    expect(hideSecretsInText(url)).toBe(url);
  });
});

describe("hideSecretValue", () => {
  it("hides a whole value by its name or its form", () => {
    expect(hideSecretValue(MADE_UP, "password")).toBe("<hidden>");
    expect(hideSecretValue(MADE_UP, null)).toBe(MADE_UP);
    expect(hideSecretValue(`Bearer ${MADE_UP}`, null)).toBe("<hidden>");
  });

  it("keeps the readable part of a URL that has a secret's name", () => {
    expect(
      hideSecretValue(
        `postgres://app:${MADE_UP}@db.example/app`,
        "DATABASE_URL",
      ),
    ).toBe("postgres://app:<hidden>@db.example/app");
  });
});
