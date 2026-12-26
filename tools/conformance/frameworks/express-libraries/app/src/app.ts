/**
 * One route behind each package that people put in front of an Express
 * route. `/open` is behind several that hand every request on.
 */

import bodyParser from "body-parser";
import compression from "compression";
import timeout from "connect-timeout";
import cookieParser from "cookie-parser";
import cors from "cors";
import csurf from "csurf";
import express from "express";
import basicAuth from "express-basic-auth";
import { expressjwt } from "express-jwt";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import morgan from "morgan";
import multer from "multer";
import passport from "passport";
import { Strategy as BearerStrategy } from "passport-http-bearer";

import { Doorbell } from "./doorbell.js";

export const app = express();

passport.use(
  new BearerStrategy((token, done) => {
    done(null, token === "opens" ? { name: "ada" } : false);
  }),
);
passport.use(new Doorbell());

const STRATEGIES = ["bearer", "doorbell"];
const NO_SESSION = { session: false };

app.get(
  "/passport/loans",
  passport.authenticate(STRATEGIES, NO_SESSION),
  (_req, res) => {
    res.status(200).json({ loans: 3 });
  },
);

app.get(
  "/passport/home",
  passport.authenticate("bearer", {
    session: false,
    failureRedirect: "/open/hours",
  }),
  (_req, res) => {
    res.status(200).json({ name: "ada" });
  },
);

app.get(
  "/passport/fines",
  passport.authenticate(STRATEGIES, { session: false, failWithError: true }),
  (_req, res) => {
    res.status(200).json({ fines: 0 });
  },
);

app.get(
  "/limited/search",
  rateLimit({ windowMs: 60_000, limit: 1 }),
  (_req, res) => {
    res.status(200).json({ found: 2 });
  },
);

app.get("/basic/keys", basicAuth({ users: { ada: "shelf" } }), (_req, res) => {
  res.status(200).json({ keys: 1 });
});

app.get(
  "/token/card",
  expressjwt({ secret: "library-card", algorithms: ["HS256"] }),
  (_req, res) => {
    res.status(200).json({ card: "ada" });
  },
);

const members = express.Router();
members.use(
  expressjwt({ secret: "library-card", algorithms: ["HS256"] }).unless({
    path: ["/members/rules"],
  }),
);
members.get("/shelf", (_req, res) => {
  res.status(200).json({ shelf: "A" });
});
app.use("/members", members);

app.post("/json/books", express.json({ limit: "40b" }), (_req, res) => {
  res.status(201).json({ added: true });
});

app.post("/parsed/books", bodyParser.json({ limit: "40b" }), (_req, res) => {
  res.status(201).json({ added: true });
});

const upload = multer();
app.post("/uploads/cover", upload.single("cover"), (_req, res) => {
  res.status(201).json({ stored: true });
});

app.post(
  "/csrf/holds",
  cookieParser(),
  csurf({ cookie: true }),
  (_req, res) => {
    res.status(201).json({ held: true });
  },
);

app.get("/slow/report", timeout("100ms"), (req, res) => {
  setTimeout(
    () => {
      if (!req.timedout) {
        res.status(200).json({ pages: 4 });
      }
    },
    Number(req.query.wait ?? 0),
  );
});

app.get(
  "/cors/hours",
  cors({
    origin(origin, callback) {
      if (origin === "https://closed.example") {
        callback(new Error("This origin may not read the hours."));
        return;
      }
      callback(null, true);
    },
  }),
  (_req, res) => {
    res.status(200).json({ opens: 9 });
  },
);

app.get(
  "/open/hours",
  helmet(),
  morgan("tiny"),
  compression(),
  cookieParser(),
  passport.initialize(),
  (_req, res) => {
    res.status(200).json({ opens: 9 });
  },
);
