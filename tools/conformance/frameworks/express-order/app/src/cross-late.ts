import { crossRouter } from "./cross-router.js";

crossRouter.get("/late", (_req, res) => {
  res.json({ cross: "late" });
});
