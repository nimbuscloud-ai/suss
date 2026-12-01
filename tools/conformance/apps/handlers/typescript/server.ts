import { open } from "node:fs/promises";

import express from "express";
import { find, Missing, openLocker, Stuck, search } from "lockers";

import type { NextFunction, Request, Response } from "express";

export const app = express();

class Lost extends Error {}

app.get("/caught/:id", (req, res) => {
  try {
    find(req.params.id);
  } catch {
    return res.sendStatus(404);
  }
  return res.sendStatus(200);
});

app.get("/caught-all/:id", (req, res) => {
  try {
    find(req.params.id);
    return res.sendStatus(200);
  } catch {
    return res.sendStatus(409);
  }
});

app.get("/implicit/:id", (req, res) => {
  try {
    find(req.params.id);
  } catch {
    return res.sendStatus(409);
  }
  res.sendStatus(200);
});

app.get("/each-class/:id", (req, res) => {
  try {
    find(req.params.id);
  } catch (error) {
    if (error instanceof Missing) {
      return res.sendStatus(404);
    }

    if (error instanceof Stuck) {
      return res.sendStatus(409);
    }
  }
  return res.sendStatus(200);
});

app.get("/else/:id", (req, res) => {
  let found: { taken: boolean };
  try {
    found = find(req.params.id);
  } catch {
    return res.sendStatus(404);
  }
  if (found.taken) {
    return res.sendStatus(409);
  }

  return res.sendStatus(201);
});

app.get("/another/:id", (req, res) => {
  try {
    find(req.params.id);
    return res.sendStatus(200);
  } catch {
    throw new Lost();
  }
});

app.get("/nested/:id", (req, res) => {
  try {
    try {
      find(req.params.id);
    } catch {
      return res.sendStatus(404);
    }
    openLocker(req.params.id);
    return res.sendStatus(200);
  } catch {
    return res.sendStatus(409);
  }
});

app.get("/again/:id", (req, res) => {
  try {
    try {
      find(req.params.id);
    } catch (error) {
      console.log(error);
      throw error;
    }
    return res.sendStatus(200);
  } catch {
    return res.sendStatus(404);
  }
});

app.get("/cleanup/:id", (req, res) => {
  try {
    find(req.params.id);
    return res.sendStatus(200);
  } catch {
    return res.sendStatus(404);
  } finally {
    console.log("closed");
  }
});

app.get("/overridden/:id", (req, res) => {
  let status = 200;
  try {
    find(req.params.id);
  } catch {
    status = 404;
  } finally {
    console.log(status);
    // biome-ignore lint/correctness/noUnsafeFinally: the route is here to have a finally that returns.
    return res.sendStatus(202);
  }
});

app.get("/assigned/:id", (req, res) => {
  let found: unknown;
  try {
    found = find(req.params.id);
  } catch {
    return res.sendStatus(404);
  }
  console.log(found);
  return res.sendStatus(201);
});

app.get("/inline/:id", (req, res) => {
  try {
    openLocker(req.params.id);
  } catch {
    return res.sendStatus(409);
  }
  return res.sendStatus(201);
});

app.get("/loop/:id", (req, res) => {
  for (const one of search(req.params.id)) {
    try {
      openLocker(one);
    } catch {
      return res.sendStatus(409);
    }
  }
  return res.sendStatus(200);
});

app.get("/or/:id", (req, res) => {
  const found = search(req.params.id);
  return found.length === 0 || found[0] === undefined
    ? res.sendStatus(404)
    : res.sendStatus(201);
});

app.get("/and/:id", (req, res) => {
  const found = search(req.params.id);
  found.length === 0 && res.sendStatus(404);
  found.length > 0 && res.sendStatus(200);
});

app.get("/either/:id", (req, res) => {
  search(req.params.id).length > 0 ? res.sendStatus(200) : res.sendStatus(404);
});

app.get("/opened/:id", async (req, res) => {
  const lockers = await open("lockers.txt");
  try {
    const text = await lockers.readFile("utf8");
    if (!text.includes(req.params.id)) {
      return res.sendStatus(404);
    }

    return res.sendStatus(200);
  } finally {
    await lockers.close();
  }
});

app.get("/locked/:id", (req, res) => {
  if (search(req.params.id).length === 0) {
    return res.sendStatus(404);
  }
  return res.sendStatus(200);
});

app.get("/searched/:id", (req, res) => {
  for (const one of search(req.params.id)) {
    if (!one.taken) {
      return res.sendStatus(200);
    }
  }
  return res.sendStatus(404);
});

app.get("/grouped/:id", (req, res) => {
  let missing = false;
  let stuck = false;
  try {
    find(req.params.id);
  } catch (error) {
    missing = error instanceof Missing;
    stuck = error instanceof Stuck;
  }
  if (missing) {
    return res.sendStatus(404);
  }

  if (stuck) {
    return res.sendStatus(409);
  }

  return res.sendStatus(200);
});

app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (error instanceof Lost) {
    return res.sendStatus(410);
  }

  next(error);
});
