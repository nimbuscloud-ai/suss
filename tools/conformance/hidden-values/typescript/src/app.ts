import express, { type Request, type Response } from "express";

import { findAccounts } from "./accounts.js";

declare const db: {
  connect(opts: { user: string; password: string }): void;
  login(key: string): void;
  open(opts: Record<string, unknown>): void;
};

declare function clientFor(key: string): { send(): void };

const DB_PASSWORD = "EXAMPLE_MARKER_CONSTANT";
const API_TOKEN = "EXAMPLE_MARKER_LONE_CONSTANT";

export const app = express();

function audit() {
  return fetch("https://api.example.com/audit");
}

app.post("/secrets", async (req: Request, res: Response) => {
  clientFor("sk_live_EXAMPLE_MARKER_GAP").send();
  db.connect({ user: "app", password: "EXAMPLE_MARKER_ARG_FIELD" });
  db.connect({ user: "app", password: DB_PASSWORD });
  db.open({ ok: true, token: "EXAMPLE_MARKER_OBJECT" });
  db.open({ ok: true, auth: { retry: 3, token: "EXAMPLE_MARKER_NESTED" } });
  db.open({ ok: true, "api-key": "EXAMPLE_MARKER_QUOTED_KEY" });
  db.open(
    req.query.full
      ? {
          ok: true,
          token: "EXAMPLE_MARKER_SOURCE_OBJECT",
          auth: { retry: 3, token: "EXAMPLE_MARKER_SOURCE_NESTED" },
        }
      : { ok: true, "api-key": "EXAMPLE_MARKER_SOURCE_QUOTED_KEY" },
  );
  db.login("sk_live_EXAMPLE_MARKER_PLAIN_ARG");
  db.login(API_TOKEN);

  const fallbackKey = process.env.API_KEY ?? "EXAMPLE_MARKER_ENV_DEFAULT";
  if (req.headers["x-admin-token"] === "EXAMPLE_MARKER_CONDITION") {
    await audit();
    await fetch(
      "https://app:EXAMPLE_MARKER_URL_PASS@api.example.com/items?api_key=EXAMPLE_MARKER_URL_QUERY&page=1",
      {
        headers: {
          Authorization: "Bearer EXAMPLE_MARKER_HEADER",
        },
      },
    );
    return res.status(200).json({
      ok: true,
      token: "EXAMPLE_MARKER_BODY",
      fallbackKey,
    });
  }

  return res.status(401).json({
    ok: false,
    password: "Password is required",
  });
});

app.get("/guarded", (req: Request, res: Response) => {
  if (req.headers["x-admin-token"] !== "EXAMPLE_MARKER_GUARD") {
    res.status(401).json({ ok: false });
    return;
  }
  res.status(200).json({ ok: true });
});

app.get("/accounts/:table", async (req: Request, res: Response) => {
  await findAccounts(req.params.table);
  await fetch("https://hooks.slack.com/services/T0/B0/EXAMPLE_MARKER_WEBHOOK", {
    method: "POST",
  });
  await fetch(
    "https://api.telegram.org/bot123456789:EXAMPLE_MARKER_BOT/sendMessage",
  );
  return res.status(200).json({ ok: true });
});

app.post("/readable", (req: Request, res: Response) => {
  if (!req.body?.password) {
    return res.status(400).json({
      password: "Password is required",
      type: "password",
      tokenType: "Bearer",
      grant_type: "refresh_token",
    });
  }

  return res.status(200).json({
    password: "",
    token: null,
    secret: true,
    echoed: { password: req.body.password },
    type: "password",
    tokenType: "Bearer",
    grant_type: "refresh_token",
  });
});
