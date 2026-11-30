import { randomUUID } from "node:crypto";

import express from "express";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined) {
  throw new Error("DATABASE_URL is required");
}

const pool = new Pool({ connectionString: databaseUrl });

export const app = express();
app.use(express.json());

async function insertOrder(id: string, quantity: number): Promise<void> {
  await pool.query("INSERT INTO orders (id, quantity) VALUES ($1, $2)", [
    id,
    quantity,
  ]);
}

app.post("/orders", async (req, res) => {
  const quantity = req.body.quantity;
  if (quantity < 1) {
    return res.status(400).json({ error: "quantity must be at least 1" });
  }

  const id = randomUUID();
  await insertOrder(id, quantity);
  return res.status(201).json({ id, quantity });
});

app.post("/orders/express", async (req, res) => {
  const id = randomUUID();
  await insertOrder(id, req.body.quantity);
  return res.status(201).json({ id, quantity: req.body.quantity });
});

app.get("/orders/:id", async (req, res) => {
  const result = await pool.query(
    "SELECT id, quantity FROM orders WHERE id = $1",
    [req.params.id],
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: "not found" });
  }

  const order = result.rows[0];
  return res.status(200).json({ id: order.id, quantity: order.quantity });
});
