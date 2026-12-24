import { crossRouter } from "./cross-router.js";

crossRouter.get("/early", (_req, res) => {
  res.json({ cross: "early" });
});
