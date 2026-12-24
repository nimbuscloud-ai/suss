import { crossRouter } from "./crossRouter.js";

crossRouter.get("/early", (_req, res) => {
  res.json({ cross: "early" });
});
