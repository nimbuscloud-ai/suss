import { describe, expect, it } from "vitest";

import { hideSecretsInText } from "./hiddenText.js";

const MADE_UP = "Example-Value-1";

describe("a password in an SQL statement", () => {
  it.each([
    [
      "a WHERE clause",
      `SELECT id FROM {table} WHERE api_token = '${MADE_UP}'`,
      "SELECT id FROM {table} WHERE api_token = '<hidden>'",
    ],
    [
      "an UPDATE",
      `UPDATE accounts SET password='${MADE_UP}' WHERE id = 1`,
      "UPDATE accounts SET password='<hidden>' WHERE id = 1",
    ],
    [
      "an INSERT",
      `INSERT INTO accounts (email, password) VALUES ('a@example.com', '${MADE_UP}')`,
      "INSERT INTO accounts (email, password) VALUES ('a@example.com', '<hidden>')",
    ],
    [
      "each row of an INSERT",
      `insert into app.accounts ("token", id)\nvalues ('${MADE_UP}', 1), ('it''s-${MADE_UP}', 2)\non conflict do nothing`,
      `insert into app.accounts ("token", id)\nvalues ('<hidden>', 1), ('<hidden>', 2)\non conflict do nothing`,
    ],
    [
      "an INSERT with a call before the value",
      `INSERT INTO accounts (created, name, api_key) VALUES (coalesce(now(), 'x'), $1, '${MADE_UP}')`,
      "INSERT INTO accounts (created, name, api_key) VALUES (coalesce(now(), 'x'), $1, '<hidden>')",
    ],
    [
      "a role's password",
      `CREATE ROLE app LOGIN PASSWORD '${MADE_UP}'`,
      "CREATE ROLE app LOGIN PASSWORD '<hidden>'",
    ],
    [
      "a MySQL user's password",
      `ALTER USER 'app'@'%' IDENTIFIED BY '${MADE_UP}'`,
      "ALTER USER 'app'@'%' IDENTIFIED BY '<hidden>'",
    ],
  ])("is hidden in %s", (_what, statement, hidden) => {
    expect(hideSecretsInText(statement)).toBe(hidden);
  });

  it.each([
    "INSERT INTO accounts (email, password) VALUES ('a@example.com', $1)",
    "INSERT INTO accounts (email, password) VALUES ('a@example.com', '${password}')",
    "INSERT INTO tokens (kind, expires) VALUES ('access', '2026-01-01')",
    "INSERT INTO tokens (token, kind) VALUES ($1, 'access') RETURNING 'token'",
    "CREATE USER app",
    "The user is identified by 'email'",
  ])("isn't seen in %s", (statement) => {
    expect(hideSecretsInText(statement)).toBe(statement);
  });
});
