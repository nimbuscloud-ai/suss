import express from "express";

import { find, findOrNull, Missing, Stuck, take } from "./lockers.js";

import type { NextFunction, Request, Response } from "express";

export const app = express();

app.get("/uncaught/:id", (req, res) => {
  find(req.params.id);
  return res.sendStatus(200);
});

app.get("/caught/:id", (req, res) => {
  try {
    find(req.params.id);
  } catch (error) {
    if (error instanceof Missing) {
      return res.sendStatus(204);
    }
    throw error;
  }
  return res.sendStatus(200);
});

app.get("/partly/:id", (req, res) => {
  try {
    take(req.params.id);
  } catch (error) {
    if (error instanceof Stuck) {
      return res.sendStatus(202);
    }
    throw error;
  }
  return res.sendStatus(200);
});

app.get("/again/:id", (req, res) => {
  try {
    find(req.params.id);
  } catch (error) {
    console.warn("missing locker");
    throw error;
  }
  return res.sendStatus(200);
});

app.get("/through/:id", (req, res) => {
  findOrNull(req.params.id);
  return res.sendStatus(200);
});

app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (error instanceof Missing) {
    return res.sendStatus(404);
  }

  if (error instanceof Stuck) {
    return res.sendStatus(409);
  }

  next(error);
});
