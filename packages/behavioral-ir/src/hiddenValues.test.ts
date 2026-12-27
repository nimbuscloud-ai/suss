import { describe, expect, it } from "vitest";

import { makeRng, pick } from "./__fixtures__/seeded.js";
import {
  HIDDEN_VALUE,
  hideConnectionSecrets,
  hideUrlSecrets,
  isSecretName,
  looksLikeSecret,
} from "./hiddenValues.js";

function pathOfUrl(input: string): string {
  const schemeMatch = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.exec(input);
  let rest = input;
  if (schemeMatch !== null) {
    const schemeEnd = schemeMatch[0].length;
    let firstDelim = input.length;
    for (const ch of ["/", "?", "#"]) {
      const idx = input.indexOf(ch, schemeEnd);
      if (idx !== -1 && idx < firstDelim) {
        firstDelim = idx;
      }
    }
    const normalAuthority = input.slice(schemeEnd, firstDelim);
    let authorityEnd = firstDelim;
    if (!normalAuthority.includes("@")) {
      const colon = normalAuthority.indexOf(":");
      const afterColon = colon === -1 ? "" : normalAuthority.slice(colon + 1);
      const isPort = /^\d{1,5}$/.test(afterColon) && input[firstDelim] === "/";
      if (colon !== -1 && firstDelim < input.length && !isPort) {
        let searchFrom = firstDelim;
        while (searchFrom < input.length) {
          const at = input.indexOf("@", searchFrom);
          if (at === -1) {
            break;
          }
          if (
            /^(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|\[[0-9a-fA-F:]+\])(?::\d{1,5})?(?:[/?#]|$)/.test(
              input.slice(at + 1),
            )
          ) {
            authorityEnd = input.length;
            for (const ch of ["/", "?", "#"]) {
              const idx = input.indexOf(ch, at + 1);
              if (idx !== -1 && idx < authorityEnd) {
                authorityEnd = idx;
              }
            }
            break;
          }
          searchFrom = at + 1;
        }
      }
    }
    rest = input.slice(authorityEnd);
  }

  const hashIndex = rest.indexOf("#");
  const beforeHash = hashIndex === -1 ? rest : rest.slice(0, hashIndex);
  const queryIndex = beforeHash.indexOf("?");
  return queryIndex === -1 ? beforeHash : beforeHash.slice(0, queryIndex);
}

const FAKE_JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJleGFtcGxlIn0.EXAMPLE_SIGNATURE";

const FAKE_PEM_PRIVATE = [
  "-----BEGIN RSA PRIVATE KEY-----",
  "EXAMPLE_PEM_BODY_NOT_A_WORKING_KEY",
  "-----END RSA PRIVATE KEY-----",
].join("\n");

const FAKE_PEM_CERT = [
  "-----BEGIN CERTIFICATE-----",
  "EXAMPLE_PUBLIC_CERT_BODY",
  "-----END CERTIFICATE-----",
].join("\n");

// [name, text, expected]
const SECRET_CASES: ReadonlyArray<readonly [string | null, string, boolean]> = [
  // By name: spelling variants and newly added secret names
  ["password", "EXAMPLE_PASS_1", true],
  ["DB_PASSWORD", "EXAMPLE_PASS_2", true],
  ["db-password", "EXAMPLE_PASS_3", true],
  ["dbpassword", "EXAMPLE_PASS_4", true],
  ["db_password_prod", "EXAMPLE_PASS_5", true],
  ["passwordHash", "EXAMPLE_HASH_1", true],
  ["passwd", "EXAMPLE_PASS_6", true],
  ["passphrase", "EXAMPLE_PHRASE", true],
  ["sshPassphrase", "EXAMPLE_PHRASE", true],
  ["pwd", "EXAMPLE_PWD_1", true],
  ["DB_PWD", "EXAMPLE_PWD_2", true],
  ["dbpwd", "EXAMPLE_PWD_3", true],
  ["DB_PASS", "EXAMPLE_PASS_7", true],
  ["smtpPass", "EXAMPLE_PASS_8", true],
  ["secret", "EXAMPLE_SECRET", true],
  ["SECRET_KEY", "access_token", true],
  ["x-admin-token", "EXAMPLE_TOK_1", true],
  ["authtoken", "EXAMPLE_TOK_2", true],
  ["apiKey", "EXAMPLE_KEY_1", true],
  ["api_key", "EXAMPLE_KEY_2", true],
  ["X-Api-Key", "EXAMPLE_KEY_3", true],
  ["xapikey", "EXAMPLE_KEY_4", true],
  ["privateKey", "EXAMPLE_KEY_5", true],
  ["private_key", "EXAMPLE_KEY_6", true],
  ["accessKey", "EXAMPLE_KEY_7", true],
  ["access_key", "EXAMPLE_KEY_8", true],
  ["signingKey", "EXAMPLE_KEY_9", true],
  ["signing_key", "EXAMPLE_KEY_10", true],
  ["encryptionKey", "EXAMPLE_KEY_11", true],
  ["encryption_key", "EXAMPLE_KEY_12", true],
  ["credential", "EXAMPLE_CRED_1", true],
  ["aws_credentials", "EXAMPLE_CRED_2", true],
  ["Authorization", "EXAMPLE_AUTH_1", true],
  ["Authorization", "Bearer EXAMPLE_BEARER_TOKEN", true],
  ["Authorization", "Basic RVhBTVBMRTpwYXNz", true],
  ["Authorization", "Token EXAMPLE_TOK_3", true],
  ["authorization", 'Token token="EXAMPLE"', true],
  ["Authorization", "ApiKey EXAMPLE_KEY_13", true],
  ["Authorization", "Bot EXAMPLE_BOT_1", true],
  ["config.pepper", "EXAMPLE_PEPPER", true],
  ["licenseKey", "EXAMPLE_KEY_14", true],
  ["NEW_RELIC_LICENSE_KEY", "EXAMPLE_KEY_15", true],
  ["privateKey", FAKE_PEM_PRIVATE, true],
  ["TOKEN_KEY", "EXAMPLE_ACTUAL_VALUE_001", true],
  ["password", "password", true],
  ["passwd", "passwd", true],
  ["pwd", "pwd", true],
  ["pass", "pass", true],
  ["accessKeyId", "AKIAEXAMPLE000000001", true],

  // By form (with no name)
  [null, "sk_live_EXAMPLE_00000001", true],
  [null, "sk_test_EXAMPLE_00000002", true],
  [null, "sk-EXAMPLE0000000000000001", true],
  [null, "sk-ant-EXAMPLE0000000000001", true],
  [null, "ghp_EXAMPLE00000000001", true],
  [null, "github_pat_EXAMPLE_00000001", true],
  [null, "glpat-EXAMPLE00000000001", true],
  [null, "npm_EXAMPLE0000000000000001", true],
  [null, "AKIAEXAMPLE000000001", true],
  [null, "AIzaEXAMPLE0000000000000000000000001", true],
  [null, "SG.EXAMPLE00000000001.EXAMPLE00000000002", true],
  [null, "whsec_EXAMPLE00000000001", true],
  [null, "hf_EXAMPLE0000000000000001", true],
  [null, "xoxb-EXAMPLE-00000001", true],
  [null, FAKE_JWT, true],
  [null, FAKE_PEM_PRIVATE, true],
  [null, "Bearer EXAMPLE_BEARER_TOKEN", true],
  [null, "Basic RVhBTVBMRTpwYXNz", true],
  [null, "https://app:EXAMPLE_URL_PASS@example.com/items", true],
  [null, "postgres://app:p#ss/1@db/orders", true],
  [null, "Server=db;User Id=app;Password=EXAMPLE_PASS;", true],
  [null, "host=db password=EXAMPLE_PASS", true],

  // Passwords of several words
  ["password", "correct horse battery staple", true],
  ["DB_PASSWORD", "Violet-Lantern orbit 42", true],
  ["passphrase", "violet lantern orbit", true],
  ["password", "violet lantern", false],
  ["password", "must contain a number", false],
  ["password", "Mot de passe oublié", false],
  ["password", "violet <b>lantern</b> orbit", false],
  ["password", "violet lantern #{word}", false],
  ["token", "violet lantern orbit", false],

  // Which page comes next, and how many tokens there are
  ["page_token", "page-2", false],
  ["pageToken", "page-2", false],
  ["next_page_token", "page-3", false],
  ["NextToken", "page-3", false],
  ["continuation-token", "page-3", false],
  ["FB_PAGE_TOKEN", "EXAMPLE_LONG_VALUE_".repeat(3), true],
  ["home_page_password", "page-2", true],
  ["max_tokens", "4096", false],
  ["maxOutputTokens", "4096", false],
  ["tokens_per_minute", "60000", false],
  ["TOKEN_LIMIT", "4096", false],
  ["TOKEN_TTL", "3600", false],
  ["tokens", "EXAMPLE_TOK_4", true],
  ["token", "4096", true],
  ["password", "4096", true],

  // Keys that aren't for a lock
  ["routing_key", "orders.created", false],
  ["partition_key", "customer_id", false],
  ["sort_key", "created_at", false],
  ["cache_key", "orders:v2", false],
  ["idempotency_key", "order-1234", false],

  // Readable exceptions and non-secret names
  ["password", "Password is required", false],
  ["password", "Reset password", false],
  ["token", "Token expired", false],
  ["Authorization", "Token ", false],
  ["Authorization", "Token ${token}", false],
  ["description", "Token EXAMPLE_TOK_3", false],
  ["peppercorn", "black", false],
  ["license", "MIT", false],
  ["type", "password", false],
  ["tokenType", "Bearer", false],
  ["token_type", "Bearer", false],
  ["TOKEN-TYPE", "Bearer", false],
  ["tokentype", "Bearer", false],
  ["passwordField", "user_pass", false],
  ["password_field", "user_pass", false],
  ["passwordfield", "user_pass", false],
  ["tokenCount", "3", false],
  ["token_count", "3", false],
  ["tokencount", "3", false],
  ["password", "", false],
  ["password", "   ", false],
  ["password", "{password}", false],
  ["password", HIDDEN_VALUE, false],
  ["grant_type", "refresh_token", false],
  ["credentials", "include", false],
  ["credentials", "same-origin", false],
  ["credentials", "omit", false],
  ["TOKEN_KEY", "access_token", false],
  ["passwordKey", "db_password", false],
  ["credential_key", "auth_token", false],
  ["secret", "secret", false],
  ["client_secret", "client_secret", false],
  ["refresh_token", "refresh_token", false],
  ["access_token", "access_token", false],
  ["API_KEY", "api-key", false],
  ["IncorrectEmailPassword", "incorrect-email-password", false],
  ["credentialId", "cred_123", false],
  ["delegationCredentialId", "delegationCredentialId", false],
  ["private_key_id", "key_123", false],
  ["accessKeyId", "custom_key_id", false],
  ["secretary", "ada", false],
  ["tokenizer", "cl100k", false],
  ["tokenize", "words", false],
  ["bypass", "true", false],
  ["passport", "local", false],
  ["compass", "north", false],
  ["apiKeyHeader", "x-api-key", false],
  ["secretName", "db-secret", false],
  ["passwordHint", "pet", false],
  ["passwordMinLength", "12", false],
  ["tokenUrl", "https://auth.example.com/token", false],
  ["tokenExpiry", "3600", false],
  [null, "npm_config_cache", false],
  [null, "sk-short", false],
  [null, "https://host:8080/@name", false],
  [null, "cls(access_token=token, token_type=token_type)", false],
  [null, "<FormattedMessage id='auth.password' password='hint' />", false],
  [null, FAKE_PEM_CERT, false],
];

describe("looksLikeSecret table", () => {
  it.each(SECRET_CASES)("name=%j text=%j -> %s", (name, text, expected) => {
    expect(looksLikeSecret(text, name)).toBe(expected);
  });
});

describe("isSecretName", () => {
  it("matches case, underscore and hyphen variants identically", () => {
    expect(isSecretName("DB_PASS")).toBe(true);
    expect(isSecretName("smtpPass")).toBe(true);
    expect(isSecretName("access_key")).toBe(true);
    expect(isSecretName("signingKey")).toBe(true);
    expect(isSecretName("encryption-key")).toBe(true);
    expect(isSecretName("secretary")).toBe(false);
    expect(isSecretName("tokenizer")).toBe(false);
    expect(isSecretName("tokenize")).toBe(false);
    expect(isSecretName("bypass")).toBe(false);
    expect(isSecretName("passport")).toBe(false);
  });

  it.each([
    ["Authorization", true],
    ["PROXY_AUTHORIZATION", true],
    ["authorizationValue", true],
    ["authorization_code", true],
    ["authorizationToken", true],
    ["AuthorizationError", false],
    ["getAuthorizationSurface", false],
    ["reauthorization_reason", false],
    ["EMAIL_CHANGE_TOKEN_PURPOSE", false],
    ["TOKEN_PURPOSES", false],
  ])("says of %s that it's a secret: %s", (name, expected) => {
    expect(isSecretName(name)).toBe(expected);
  });

  it.each(["access", "api", "encryption", "license", "private", "signing"])(
    "finds a key after %s, with anything but a letter between the two",
    (first) => {
      for (const between of ["", "_", "-", " ", ".", "2_", "__", " : "]) {
        expect(isSecretName(`${first}${between}key`)).toBe(true);
        expect(isSecretName(`${first}${between}Keys`.toUpperCase())).toBe(true);
      }
      expect(isSecretName(`${first}_public_key`)).toBe(false);
    },
  );
});

describe("hideConnectionSecrets", () => {
  it("replaces only secret values in semicolon- and space-delimited connection strings", () => {
    expect(
      hideConnectionSecrets("Server=db;User Id=app;Password=EXAMPLE_PASS;"),
    ).toBe(`Server=db;User Id=app;Password=${HIDDEN_VALUE};`);

    expect(
      hideConnectionSecrets("host=db user=app password=EXAMPLE_PASS"),
    ).toBe(`host=db user=app password=${HIDDEN_VALUE}`);

    expect(
      hideConnectionSecrets(
        "host=db password='EXAMPLE PASS WITH SPACE' sslmode=require",
      ),
    ).toBe(`host=db password='${HIDDEN_VALUE}' sslmode=require`);

    expect(
      hideConnectionSecrets(
        "host=db password='EXAMPLE \\' PASS' sslmode=require",
      ),
    ).toBe(`host=db password='${HIDDEN_VALUE}' sslmode=require`);

    expect(hideConnectionSecrets("host=db user=app dbname=orders")).toBe(
      "host=db user=app dbname=orders",
    );
  });
});

describe("hideUrlSecrets", () => {
  it("replaces userinfo password and secret query values while leaving the path and non-secret parts intact", () => {
    expect(
      hideUrlSecrets(
        "https://user:EXAMPLE_PASS@example.com/api/v1/orders?api_key=EXAMPLE_KEY&page=2#top",
      ),
    ).toBe(
      `https://user:${HIDDEN_VALUE}@example.com/api/v1/orders?api_key=${HIDDEN_VALUE}&page=2#top`,
    );
  });

  it("handles unencoded /, # or ? in passwords without breaking host:port/@name", () => {
    expect(hideUrlSecrets("postgres://app:p#ss/1@db/orders")).toBe(
      `postgres://app:${HIDDEN_VALUE}@db/orders`,
    );

    expect(
      hideUrlSecrets(
        "postgres://app:p?x=1@db:5432/orders?sslmode=require&password=EXAMPLE_PASS",
      ),
    ).toBe(
      `postgres://app:${HIDDEN_VALUE}@db:5432/orders?sslmode=require&password=${HIDDEN_VALUE}`,
    );

    expect(hideUrlSecrets("https://host:8080/@name")).toBe(
      "https://host:8080/@name",
    );

    expect(hideUrlSecrets("https://host:8080/@user/profile")).toBe(
      "https://host:8080/@user/profile",
    );
  });

  it("hides query values that match a secret form even under a plain parameter name", () => {
    expect(
      hideUrlSecrets(
        "https://example.com/items?q=sk_live_EXAMPLE_00000001&page=1",
      ),
    ).toBe(`https://example.com/items?q=${HIDDEN_VALUE}&page=1`);
  });

  it("leaves non-secret query parameters and readable exceptions alone", () => {
    expect(
      hideUrlSecrets(
        "https://example.com/auth?token_type=Bearer&password=Password%20is%20required&grant_type=refresh_token&token=",
      ),
    ).toBe(
      "https://example.com/auth?token_type=Bearer&password=Password%20is%20required&grant_type=refresh_token&token=",
    );
  });

  it("preserves template paths and relative URLs without percent-encoding them", () => {
    expect(
      hideUrlSecrets(
        "https://user:EXAMPLE_PASS@example.com/orders/{id}/items?api_key=EXAMPLE_KEY",
      ),
    ).toBe(
      `https://user:${HIDDEN_VALUE}@example.com/orders/{id}/items?api_key=${HIDDEN_VALUE}`,
    );

    expect(hideUrlSecrets("/orders/{id}?token=EXAMPLE_TOK&status=open")).toBe(
      `/orders/{id}?token=${HIDDEN_VALUE}&status=open`,
    );
  });

  it("keeps the path identical across random URLs and arbitrary strings", () => {
    const rng = makeRng(20_261_224);
    const schemes = ["http://", "https://", "postgres://", "redis://", ""];
    const users = [
      "",
      "app@",
      "app:EXAMPLE_PASS@",
      "app:p#ss/1@",
      "app:p?k=v@",
      "u:p:w@",
      "u:@",
    ];
    const hosts = [
      "example.com",
      "db.internal:5432",
      "127.0.0.1:8080",
      "[::1]:9000",
    ];
    const pathSegments = [
      "",
      "orders",
      "{id}",
      ":slug",
      "@name",
      "a%20b",
      "user:pass@not-userinfo",
      "v1",
      "..",
      "items",
    ];
    const queryKeys = [
      "api_key",
      "token",
      "password",
      "tokenType",
      "page",
      "grant_type",
      "q",
    ];
    const queryVals = [
      "EXAMPLE_VAL",
      "sk_live_EXAMPLE_00000001",
      "Password%20is%20required",
      "Bearer",
      "123",
      "",
      "{key}",
    ];
    const fragments = ["", "#top", "#a:b@c?token=1"];

    for (let i = 0; i < 250; i += 1) {
      const scheme = pick(rng, schemes);
      const authority =
        scheme === "" ? "" : `${pick(rng, users)}${pick(rng, hosts)}`;
      const segCount = Math.floor(rng() * 5);
      const segments: string[] = [];
      for (let s = 0; s < segCount; s += 1) {
        segments.push(pick(rng, pathSegments));
      }
      const pathPart = segments.length === 0 ? "" : `/${segments.join("/")}`;
      const paramCount = Math.floor(rng() * 4);
      const params: string[] = [];
      for (let p = 0; p < paramCount; p += 1) {
        if (rng() < 0.15) {
          params.push(pick(rng, queryKeys));
        } else {
          params.push(`${pick(rng, queryKeys)}=${pick(rng, queryVals)}`);
        }
      }
      const queryPart = params.length === 0 ? "" : `?${params.join("&")}`;
      const candidate = `${scheme}${authority}${pathPart}${queryPart}${pick(rng, fragments)}`;

      const hidden = hideUrlSecrets(candidate);
      expect(pathOfUrl(hidden), candidate).toBe(pathOfUrl(candidate));
      expect(hideUrlSecrets(hidden), candidate).toBe(hidden);
    }

    const alphabet = "abc:/?#@&=_{}%.-0123456789 ";
    for (let i = 0; i < 150; i += 1) {
      const length = Math.floor(rng() * 40);
      let candidate = "";
      for (let c = 0; c < length; c += 1) {
        candidate += alphabet[Math.floor(rng() * alphabet.length)];
      }

      const hidden = hideUrlSecrets(candidate);
      expect(pathOfUrl(hidden), candidate).toBe(pathOfUrl(candidate));
      expect(hideUrlSecrets(hidden), candidate).toBe(hidden);
    }
  });
});
