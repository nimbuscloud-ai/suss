import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";

import { requireCard } from "./auth.js";
import { books } from "./books.js";
import { members } from "./members.js";
import { maps, scans } from "./scans.js";
import { countCopies } from "./stock.js";

export const app = express();
const staff = express();

app.use(express.json());
app.use(express.static("public"));

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app
  .route("/shelves")
  .get((_req, res) => {
    res.json({ shelves: ["history", "poetry"] });
  })
  .post((req, res) => {
    if (!req.body.name) {
      res.status(400).json({ error: "name is required" });
      return;
    }

    res.status(201).json({ name: req.body.name });
  });

app.all("/echo", (req, res) => {
  res.json({ method: req.method });
});

app.get("/catalogue", (_req, res) => {
  res.redirect(301, "/books");
});

app.get("/account", requireCard, (_req, res) => {
  res.json({ member: "ada" });
});

app.post(
  "/holds",
  (req, _res, next) => {
    console.log("hold asked for", req.body.book);
    next();
  },
  (req, res) => {
    res.status(201).json({ book: req.body.book });
  },
);

app.get(["/about", "/contact"], (_req, res) => {
  res.json({ phone: "555 0100" });
});

app.get(/^\/(.+)\.txt$/, (_req, res) => {
  res.type("text").send("Opening hours: 9 to 5");
});

app.get("/loans/:from-:to", (req, res) => {
  res.json({ from: req.params.from, to: req.params.to });
});

app.get("/stock", async (req, res) => {
  const count = await countCopies(String(req.query.branch));
  res.json({ count });
});

app.get("/report", () => {
  throw new Error("The report is not ready");
});

app.get("/export", (req, res, next) => {
  if (req.query.format !== "csv") {
    next(new Error("Only csv is supported"));
    return;
  }

  res.json({ rows: 2 });
});

staff.get("/", (_req, res) => {
  res.json({ staff: true });
});

app.use("/staff", staff);
app.use("/books", books);
app.use("/members", members);
app.use("/scans", scans);
app.use("/maps", maps);

app.use((_req, res) => {
  res.status(404).json({ error: "no such page" });
});

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err.message);
  res.status(500).json({ error: "something went wrong" });
});
