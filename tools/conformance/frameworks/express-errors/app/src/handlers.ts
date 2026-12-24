import { ConflictError, HttpError, SoldOutError } from "./errors.js";

import type {
  Application,
  ErrorRequestHandler,
  NextFunction,
  Request,
  Response,
} from "express";

export const conflicts: ErrorRequestHandler = (error, _req, res, next) => {
  if (error instanceof ConflictError) {
    res.status(409).json({ error: "conflict" });
    return;
  }
  next(error);
};

export const soldOut: ErrorRequestHandler = (error, _req, res, next) => {
  if (error instanceof SoldOutError) {
    res.status(410).json({ error: "sold out" });
    return;
  }
  next(error);
};

export const raisesAgain: ErrorRequestHandler = (_error, _req, _res, _next) => {
  throw new HttpError(503, "the error log is down");
};

export const ownStatus: ErrorRequestHandler = (error, _req, res, _next) => {
  const status = error instanceof HttpError ? error.status : 500;
  res.status(status).json({ error: error.message });
};

export const writesStatus: ErrorRequestHandler = (error, _req, res, _next) => {
  error.status = 422;
  res.status(error.status).json({ error: error.message });
};

/** Called with an app from another file. */
export function addErrorHandler(app: Application) {
  app.use(
    (_error: Error, _req: Request, res: Response, _next: NextFunction) => {
      res.status(502).json({ error: "bad gateway" });
    },
  );
}
