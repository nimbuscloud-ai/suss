import type { Router } from "express";

export const helpers = {
  setupDot(router: Router) {
    router.get("/dot", (_req, res) => {
      res.status(200).json({ via: "dot" });
    });
  },
  setupDestructured(router: Router) {
    router.get("/destructured", (_req, res) => {
      res.status(200).json({ via: "destructured" });
    });
  },
};
