import type { Router } from "express";

// biome-ignore lint/complexity/noStaticOnlyClass: testing static member assigned onto a class
export class RouteLoader {
  static load: (router: Router) => void;
}

RouteLoader.load = (router: Router) => {
  router.get("/item", (_req, res) => {
    res.status(200).json({ from: "class-member" });
  });
};
