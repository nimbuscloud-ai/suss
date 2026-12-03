import express from "express";

export const app = express();

function isPaid(): boolean {
  return Math.random() > 0.5;
}

function loadParts(): string[] {
  return Math.random().toString().split(".");
}

app.get("/once", (_req, res) => {
  const status = "pending";
  res.status(200).json({ status });
});

app.get("/overwritten", (_req, res) => {
  let status = "pending";
  status = "done";
  res.status(200).json({ status });
});

app.get("/branch", (_req, res) => {
  let status = "pending";
  if (isPaid()) {
    status = "done";
  }

  res.status(200).json({ status });
});

app.get("/either", (_req, res) => {
  let status = "pending";
  if (isPaid()) {
    status = "done";
  } else {
    status = "open";
  }

  res.status(200).json({ status });
});

app.get("/nowhere", (_req, res) => {
  let status: string;
  if (isPaid()) {
    status = "done";
  } else {
    status = "open";
  }

  res.status(200).json({ status });
});

app.get("/later", (_req, res) => {
  let status = "pending";
  const answer = { status };
  status = "done";
  res.status(200).json(answer);
});

app.get("/pattern", (_req, res) => {
  let [status, note] = ["pending", "none"];
  if (isPaid()) {
    status = "done";
  }

  res.status(200).json({ status, note });
});

app.get("/parameter", (_req, res) => {
  res.status(200).json({ status: statusOf("pending", isPaid()) });
});

function statusOf(status: string, paid: boolean): string {
  if (paid) {
    // biome-ignore lint/style/noParameterAssign: the write to the parameter is what this route is for
    status = "done";
  }

  return status;
}

app.get("/counter", (_req, res) => {
  let total = 0;
  for (const _part of loadParts()) {
    total += 1;
  }

  res.status(200).json({ total });
});

app.get("/flag", (_req, res) => {
  let found = false;
  for (const part of loadParts()) {
    if (part === "x") {
      found = true;
    }
  }

  res.status(200).json({ found });
});

app.get("/list", (_req, res) => {
  let rows: string[] = [];
  if (isPaid()) {
    rows = ["first"];
  }

  res.status(200).json({ rows });
});
