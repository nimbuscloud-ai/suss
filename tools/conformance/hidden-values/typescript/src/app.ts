import express, { type Request, type Response } from "express";

import { findAccounts } from "./accounts.js";
import { apiKey, currentToken } from "./tokens.js";

declare const db: {
  connect(opts: { user: string; password: string }): void;
  login(key: string): void;
  basicAuth(user: string, password: string): void;
  open(opts: Record<string, unknown>): void;
};

declare function clientFor(key: string): { send(): void };

const DB_PASSWORD = "EXAMPLE_MARKER_CONSTANT";
const API_TOKEN = "EXAMPLE_MARKER_LONE_CONSTANT";
const LISTED_TOKEN = "EXAMPLE_MARKER_IN_LIST";
const TEMPLATE_TOKEN = "EXAMPLE_MARKER_IN_TEMPLATE";
const JOINED_TOKEN = "EXAMPLE_MARKER_JOINED_1";
const COMPARED_TOKEN = "EXAMPLE_MARKER_COMPARED";
const SENT_TOKEN = "EXAMPLE_MARKER_SENT";
const ISSUED_TOKEN = "EXAMPLE_MARKER_ISSUED";
const ADMIN_PASSWORD = "admin";
const HOOK_TOKEN = "Readable-Path-Part-1";
const TOKENS = ["EXAMPLE_MARKER_FROM_LIST"];
const settings = { password: "EXAMPLE_MARKER_FROM_OBJECT", retry: 3 };

enum Secrets {
  Password = "EXAMPLE_MARKER_ENUM",
}

export const app = express();

function audit() {
  return fetch("https://api.example.com/audit");
}

// A strict run prints the first five gaps, and the call to clientFor has to be one of them.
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

function signIn(password = "EXAMPLE_MARKER_PARAMETER") {
  db.login(password);
}

function connect({ password = "EXAMPLE_MARKER_DESTRUCTURED" } = {}) {
  db.login(password);
}

function issuedToken() {
  return ISSUED_TOKEN;
}

export function callHook() {
  return fetch(`https://api.example.com/hooks/${HOOK_TOKEN}`, {
    method: "POST",
  });
}

app.post("/hooks/Readable-Path-Part-1", (_req: Request, res: Response) => {
  return res.status(200).json({ ok: true });
});

app.get("/admin", (_req: Request, res: Response) => {
  db.login(ADMIN_PASSWORD);
  return res.status(200).json({ role: "admin", current: ADMIN_PASSWORD });
});

app.post("/passed-on", (req: Request, res: Response) => {
  const password = "EXAMPLE_MARKER_LOCAL";
  db.login(password);
  signIn();
  connect();
  db.login(TOKENS[0]);
  db.login(settings.password);
  db.login(Secrets.Password);
  db.login([LISTED_TOKEN, "orders"].join(","));
  db.open({ ok: true, entries: [LISTED_TOKEN, "orders"] });
  db.login(`v1:${TEMPLATE_TOKEN}`);
  db.login("v1:" + JOINED_TOKEN);
  db.login(currentToken());
  db.login(apiKey());
  let token = "EXAMPLE_MARKER_WRITTEN_FIRST";
  if (req.query.again) {
    token = "EXAMPLE_MARKER_WRITTEN_AGAIN";
  }
  db.login(token);
  db.open({ ok: true, entries: [["api_key", "EXAMPLE_MARKER_PAIR_1"]] });
  db.open({ auth: { username: "app", password: "EXAMPLE_MARKER_USER_AUTH" } });
  db.basicAuth("app", "EXAMPLE_MARKER_BASIC_AUTH");
  return res.status(200).json({ ok: true });
});

app.post("/returned", (req: Request, res: Response) => {
  if (req.headers["x-caller"] === COMPARED_TOKEN) {
    return res.status(200).json({ ok: true, current: SENT_TOKEN });
  }

  return res.status(200).json({ ok: true, current: issuedToken() });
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
