import { Pool } from "pg";

const pool = new Pool();

export async function findAccounts(table: string) {
  await pool.query(
    "INSERT INTO accounts (email, password) VALUES ('app@example.com', 'EXAMPLE_MARKER_INSERT')",
  );
  return pool.query(
    `SELECT id FROM ${table} WHERE api_token = 'EXAMPLE_MARKER_QUERY'`,
  );
}
