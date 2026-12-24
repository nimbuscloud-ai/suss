import { Router } from "express";

export const orders = Router();

orders.get("/orders", listOrders);

function listOrders(req, res) {
  res.json([]);
}
