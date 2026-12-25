import express from "express";

import { reply } from "./helper.js";

export const app = express();

app.get("/orders", (_req, res) => {
  reply(res, 409);
});

app.get("/users", (_req, res) => {
  reply(res, 422);
});
