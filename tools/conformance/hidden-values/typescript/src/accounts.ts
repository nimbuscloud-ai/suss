import { Pool } from "pg";

const QUERY_TOKEN = "EXAMPLE_MARKER_IN_QUERY";

const pool = new Pool();

export async function findAccounts(table: string) {
  await pool.query(`SELECT id FROM ${table} WHERE handle = '${QUERY_TOKEN}'`);
  await pool.query(
    "INSERT INTO accounts (email, password) VALUES ('app@example.com', 'EXAMPLE_MARKER_INSERT')",
  );
  return pool.query(
    `SELECT id FROM ${table} WHERE api_token = 'EXAMPLE_MARKER_QUERY'`,
  );
}
