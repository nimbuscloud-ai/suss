/**
 * A small shop to read while one of its files is half-written.
 *
 * `CUT` has the four files a test cuts off. They use as much of the
 * language as fits, because the parser makes a different tree out of each
 * construct that stops in the middle. `REST` is what they import, and
 * the two files that import none of them, whose summaries must not change.
 */

const APP = `import express, { type Request, type Response, type NextFunction } from "express";
import { findOrder, OrderMissing } from "./store";
import * as shared from "./barrel";

const app = express();

app.use(express.json());
app.use((req: Request, res: Response, next: NextFunction) => {
  if (!req.headers.authorization) {
    return res.status(401).json({ error: "no token" });
  }
  next();
});

app.get("/orders/:id", async (req, res) => {
  try {
    const order = await findOrder(req.params.id);
    if (order === null) {
      res.status(404).json({ error: \`no order \${req.params.id}\` });
      return;
    }
    const { id, total = 0, ...rest } = order;
    res.json({ id, total, rest: { ...rest }, label: shared.labelOf(id) });
  } catch (error) {
    if (error instanceof OrderMissing) {
      return res.status(410).end();
    }
    throw error;
  }
});

app.post("/orders", async (req, res) => {
  const made = await fetch(\`https://billing.example.com/invoices/\${req.body.id}\`, {
    method: "POST",
    body: JSON.stringify({ total: req.body.total ?? 0 }),
  });
  for (const line of req.body.lines) {
    if (line.count < 1) continue;
    await shared.reserve(line.sku, line.count);
  }
  switch (made.status) {
    case 200:
      res.status(201).json(await made.json());
      break;
    default:
      res.status(502).end();
  }
});

app.listen(process.env.PORT ? Number(process.env.PORT) : 3000);
`;

const COMPONENT = `import React, { useCallback, useEffect, useState } from "react";
import type { Order } from "./types";

interface Props {
  id: string;
  compact?: boolean;
  onPaid(order: Order): void;
}

export const OrderCard: React.FC<Props> = ({ id, compact = false, onPaid }) => {
  const [order, setOrder] = useState<Order | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    fetch(\`/orders/\${id}\`)
      .then((res) => (res.ok ? res.json() : Promise.reject(res.status)))
      .then((body) => setOrder(body))
      .catch(() => setFailed(true));
  }, [id]);
  const pay = useCallback(async () => {
    const res = await fetch("/payments", { method: "POST", body: JSON.stringify({ id }) });
    if (res.status === 402) {
      setFailed(true);
      return;
    }
    onPaid(await res.json());
  }, [id, onPaid]);
  if (failed) {
    return <p className="error">Could not load {id}</p>;
  }
  if (!order) return null;
  return (
    <section data-id={id}>
      {!compact && <h2>{order.name ?? "Order"}</h2>}
      <ul>
        {order.lines.map((line) => (
          <li key={line.sku}>{line.count} x {line.sku}</li>
        ))}
      </ul>
      <Total {...{ total: 0 }} total={order.total} />
      <button type="button" onClick={pay} disabled={order.total === 0}>Pay</button>
      <>{order.paid ? "paid" : "open"}</>
    </section>
  );
};

export function Total({ total }: { total: number }) {
  return total > 100 ? <strong>{total}</strong> : <span>{total}</span>;
}

export default class OrderPage extends React.Component<Props> {
  state = { open: true };
  render() {
    return this.state.open ? <OrderCard {...this.props} /> : <div />;
  }
}
`;

const BARREL = `export * from "./store";
export * as money from "./money";
export { labelOf, labelOf as nameOf } from "./labels";
export type { Order, Line } from "./types";
export { default as orders } from "./routes";
import { reserve } from "./stock";
import legacy = require("./legacy");
import data from "./data.json" with { type: "json" };
import "./setup";
const { charge, refund: giveBack } = require("./payments");
export { reserve, charge, giveBack };
export const { limit, nested: { depth } } = data;
export default legacy;
export async function later() {
  const { helper } = await import("./lazy");
  return helper();
}
`;

const TYPES = `export type Id = string & { readonly brand: unique symbol };
export interface Line {
  sku: string;
  count: number;
}
export interface Order extends Record<string, unknown> {
  id: string;
  name?: string;
  total: number;
  paid: boolean;
  lines: readonly Line[];
}
export type Keys<T> = { readonly [K in keyof T as \`get\${Capitalize<string & K>}\`]?: () => T[K] };
export type Unwrap<T> = T extends Promise<infer U> ? U : T extends readonly (infer E)[] ? E : never;
export enum State {
  Open = "open",
  Paid = 1 << 2,
}
export namespace Billing {
  export interface Invoice { order: Order }
}
declare module "express" {
  interface Request {
    user?: { id: string };
  }
}
declare global {
  var release: string;
}
export abstract class Repo<T extends { id: string }> {
  static #count = 0;
  protected readonly rows = new Map<string, T>();
  constructor(private readonly url: string, public retries: number = 3) {}
  abstract find(id: string): Promise<T | undefined>;
  get size(): number {
    return this.rows.size;
  }
  async load(this: Repo<T>, path: string): Promise<T[]> {
    const res = await fetch(\`\${this.url}/\${path}\`);
    if (!res.ok) throw new Error("no rows");
    return (await res.json()) satisfies T[];
  }
  private *each(): Generator<T> {
    yield* this.rows.values();
  }
}
export function isOrder(value: unknown): value is Order;
export function isOrder(value: any): boolean {
  return typeof value === "object" && value !== null && "id" in value;
}
`;

export const CUT: Readonly<Record<string, string>> = {
  "src/app.ts": APP,
  "src/OrderCard.tsx": COMPONENT,
  "src/barrel.ts": BARREL,
  "src/types.ts": TYPES,
};

/** The files in `REST` that import none of the ones in `CUT`. */
export const ALONE: readonly string[] = ["src/alone.ts", "src/Counter.tsx"];

export const REST: Readonly<Record<string, string>> = {
  "package.json": JSON.stringify({
    name: "shop",
    dependencies: { express: "^4.18.2", react: "^18.0.0" },
  }),
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      jsx: "react-jsx",
      strict: true,
      esModuleInterop: true,
      resolveJsonModule: true,
    },
    include: ["src"],
  }),
  "src/alone.ts": `import express from "express";
const health = express();
health.get("/health", async (req, res) => {
  const up = await fetch("https://status.example.com/up");
  res.status(up.ok ? 200 : 503).end();
});
`,
  "src/Counter.tsx": `import { useState } from "react";
export function Counter({ from }: { from: number }) {
  const [count, setCount] = useState(from);
  return <button type="button" onClick={() => setCount(count + 1)}>{count}</button>;
}
`,
  "src/uses.ts": `import { Router } from "express";
import { labelOf, money, orders, reserve } from "./barrel";
import { State, isOrder, type Order } from "./types";
export const uses = Router();
uses.use("/more", orders);
uses.get("/labels/:id", async (req, res) => {
  const order: Order = req.body;
  if (!isOrder(order) || order.state === State.Paid) {
    res.status(422).end();
    return;
  }
  await reserve(order.id, 1);
  res.json({ label: labelOf(order.id), total: money.format(order.total) });
});
`,
  "src/page.tsx": `import OrderPage, { OrderCard } from "./OrderCard";
export const Page = () => (
  <main>
    <OrderPage id="1" onPaid={() => undefined} />
    <OrderCard id="2" compact onPaid={() => undefined} />
  </main>
);
`,
  "src/store.ts": `import { Repo, type Order } from "./types";
export class OrderMissing extends Error {}
class Orders extends Repo<Order> {
  async find(id: string) {
    const [first] = await this.load(\`orders/\${id}\`);
    return first;
  }
}
const repo = new Orders("https://store.example.com");
export async function findOrder(id: string): Promise<Order | null> {
  if (id === "") {
    throw new OrderMissing(id);
  }
  return (await repo.find(id)) ?? null;
}
`,
  "src/money.ts": 'export const format = (total: number) => "$" + total;\n',
  "src/labels.ts": `export function labelOf(id: string) {
  return "#" + id;
}
`,
  "src/routes.ts": `import { Router } from "express";
const routes = Router();
routes.delete("/orders/:id", (req, res) => {
  res.status(204).end();
});
export default routes;
`,
  "src/stock.ts": `export async function reserve(sku: string, count: number) {
  const res = await fetch(\`https://stock.example.com/\${sku}\`, { method: "PUT", body: String(count) });
  if (res.status === 409) {
    throw new Error("sold out");
  }
}
`,
  "src/legacy.ts": "const legacy = { on: true };\nexport = legacy;\n",
  "src/data.json": '{ "limit": 5, "nested": { "depth": 2 } }\n',
  "src/setup.ts": 'globalThis.release = "one";\n',
  "src/payments.js": `exports.charge = async (id) => fetch("https://pay.example.com/charge", { method: "POST", body: id });
exports.refund = (id) => id;
`,
  "src/lazy.ts": "export const helper = () => 1;\n",
};
