/**
 * Hides the passwords, tokens and keys that are written into an SQL
 * statement away from their names. `INSERT INTO accounts (email, password)
 * VALUES ('a@example.com', '...')` says in its list of columns what each
 * value is. A role's password comes after a word without an operator.
 */

import { HIDDEN_VALUE, hasHole, looksLikeSecret } from "./hiddenValues.js";

const INSERT =
  /\binsert\s+(?:ignore\s+)?into\s[^()]{0,200}\(([^()]*)\)[^()]{0,40}\bvalues\s*(?=\()/gi;

/** A quoted literal, a character that ends a value, or anything between two of these. */
const NEXT_IN_ROWS = /(["'])((?:\\.|\1\1|(?!\1)[^\\])*)\1|[(),]|[^(),"']+/y;

const ROLE_PASSWORD =
  /\b((?:create|alter)\s+(?:role|user)\s[^;]{0,200}?\b(?:password|identified\s+(?:with\s+\S+\s+)?by)\s+)'((?:''|[^'])+)'/gi;

const DEPTH_AFTER: Readonly<Record<string, number>> = { "(": 1, ")": -1 };

interface InsertedLiteral {
  quote: string;
  literal: string;
  /** The place of its column in the statement's list. */
  column: number;
  start: number;
  end: number;
}

/** The literals of `(...), (...)`, up to what comes after the last row. */
function* literalsInRows(rows: string): Generator<InsertedLiteral> {
  const next = new RegExp(NEXT_IN_ROWS);
  let depth = 0;
  let column = 0;
  for (let found = next.exec(rows); found; found = next.exec(rows)) {
    const [token, quote, literal] = found;
    if (quote !== undefined && literal !== undefined) {
      if (depth === 1) {
        const { index: start } = found;
        yield { quote, literal, column, start, end: next.lastIndex };
      }
      continue;
    }

    if (depth === 0 && token !== "(" && token !== "," && token.trim() !== "") {
      return;
    }

    depth += DEPTH_AFTER[token] ?? 0;
    if (token === "(" && depth === 1) {
      column = 0;
    }

    if (token === "," && depth === 1) {
      column += 1;
    }
  }
}

/** The text with each secret that an `INSERT` in it writes replaced. */
export function hideInsertedLiterals(text: string): string {
  let done = "";
  let at = 0;
  const inserts = [...text.matchAll(INSERT)];
  for (const [nth, insert] of inserts.entries()) {
    const columns = (insert[1] ?? "")
      .split(",")
      .map((column) => column.replace(/[^\w$-]+/g, ""));
    // The next statement ends the rows, also when a bracket is still open.
    const from = insert.index + insert[0].length;
    const rows = literalsInRows(text.slice(from, inserts[nth + 1]?.index));
    for (const { quote, literal, column, start, end } of rows) {
      if (!hasHole(literal) && looksLikeSecret(literal, columns[column])) {
        done += `${text.slice(at, from + start)}${quote}${HIDDEN_VALUE}${quote}`;
        at = from + end;
      }
    }
  }
  return `${done}${text.slice(at)}`;
}

/** The text with the password that a `CREATE ROLE` or an `ALTER USER` in it sets replaced. */
export const hideRolePasswords = (text: string): string =>
  text.replace(ROLE_PASSWORD, (written, before, password) =>
    hasHole(password) || !looksLikeSecret(password, "password")
      ? written
      : `${before}'${HIDDEN_VALUE}'`,
  );
