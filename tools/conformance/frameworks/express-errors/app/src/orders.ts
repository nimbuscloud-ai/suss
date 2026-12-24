import { NotFoundError } from "./errors.js";

import type { NextFunction, Response } from "express";

export interface Order {
  id: string;
}

const orders = new Map<string, Order>([["1", { id: "1" }]]);

export async function findOrder(id: string): Promise<Order> {
  const order = orders.get(id);
  if (order === undefined) {
    throw new NotFoundError();
  }
  return order;
}

export function loadOrder(id: string, res: Response, next: NextFunction) {
  const order = orders.get(id);
  if (order === undefined) {
    next(new NotFoundError());
    return;
  }
  res.json(order);
}

export function loadThen(
  id: string,
  fail: (error: Error) => void,
  done: (order: Order) => void,
) {
  const order = orders.get(id);
  if (order === undefined) {
    fail(new NotFoundError());
    return;
  }
  done(order);
}

export function check(ok: boolean, failure: Error) {
  if (!ok) {
    throw failure;
  }
}
