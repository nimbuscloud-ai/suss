import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";

export const app = express();

class NotStored extends Error {
  readonly status = 422;
}

class ConflictError extends Error {
  readonly status = 409;
}

class LoopError extends Error {
  readonly status = 502;
}

class UnavailableError extends Error {
  readonly status = 503;
}

function cleanupOverrideStatus(): number {
  try {
    return 200;
  } finally {
    // biome-ignore lint/correctness/noUnsafeFinally: testing a return inside finally
    return 202;
  }
}

function cleanupLogOnlyStatus(): number {
  try {
    return 200;
  } finally {
    console.debug("cleanup done");
  }
}

function storeRecord(fail: boolean): void {
  if (fail) {
    throw new NotStored("not stored");
  }
}

function translateStore(fail: boolean): void {
  try {
    storeRecord(fail);
  } catch (err) {
    if (err instanceof NotStored) {
      throw new ConflictError("conflict", { cause: err });
    }
    throw err;
  }
}

function attemptSave(attempt: number, succeedOn: number): void {
  if (attempt < succeedOn) {
    throw new UnavailableError("try again");
  }
}

// 1. cleanup-returns: finally returns 202 vs finally only writes a log line.
app.get("/cleanup-returns/override", (_req, res) => {
  const status = cleanupOverrideStatus();
  res.status(status).json({ status });
});

app.get("/cleanup-returns/log-only", (_req, res) => {
  const status = cleanupLogOnlyStatus();
  res.status(status).json({ status });
});

// 2. error-becomes-another: catch NotStored and throw ConflictError(409, { cause }),
//    and a second route catches it, reads the cause, and sends the cause's status.
app.get("/error-becomes-another/rethrow", (req, res) => {
  translateStore(req.query.fail === "1");
  res.status(200).json({ ok: true });
});

app.get("/error-becomes-another/cause", (req, res) => {
  try {
    translateStore(req.query.fail === "1");
    res.status(200).json({ ok: true });
  } catch (err) {
    if (err instanceof ConflictError && err.cause instanceof NotStored) {
      res.status(err.cause.status).json({ error: err.cause.message });
      return;
    }
    throw err;
  }
});

// 3. loop-without-an-end: while (true) ending by return (200), break (404), or throw (502).
app.get("/loop-without-an-end/run", (req, res) => {
  const mode = String(req.query.mode ?? "ok");
  while (true) {
    if (mode === "ok") {
      res.status(200).json({ ok: true });
      return;
    }
    if (mode === "missing") {
      break;
    }
    throw new LoopError("loop failed");
  }
  res.status(404).json({ error: "not found" });
});

// 4. continue-in-a-catch: retry up to three times with continue, then rethrow for 503.
app.get("/continue-in-a-catch/retry", (req, res) => {
  const succeedOn = Number(req.query.succeedOn ?? "1");
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      attemptSave(attempt, succeedOn);
      res.status(200).json({ attempt });
      return;
    } catch (err) {
      if (attempt < 3) {
        continue;
      }
      throw err;
    }
  }
});

// 5. process-ends-in-a-try: route hit inside try before process.exit().
app.get("/process-ends-in-a-try/before", (_req, res) => {
  res.status(200).json({ ok: true });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof NotStored) {
    res.status(422).json({ error: err.message });
    return;
  }
  if (err instanceof ConflictError) {
    res.status(409).json({ error: err.message });
    return;
  }
  if (err instanceof LoopError) {
    res.status(502).json({ error: err.message });
    return;
  }
  if (err instanceof UnavailableError) {
    res.status(503).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: "internal" });
});
