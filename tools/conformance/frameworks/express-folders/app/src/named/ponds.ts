import { Router } from "express";

const ponds = Router();

ponds.get("/", (_req, res) => {
  res.json([{ id: "duck" }]);
});

export default ponds;
