import { crossRouter } from "./crossRouter.js";

crossRouter.get("/late", (_req, res) => {
  res.json({ cross: "late" });
});
