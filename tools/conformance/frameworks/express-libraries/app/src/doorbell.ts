/**
 * A Passport strategy that sends new visitors to the sign-up page and
 * turns away the ones who are banned, as an OAuth strategy may.
 */

import { Strategy } from "passport-strategy";

import type { Request } from "express";

export class Doorbell extends Strategy {
  name = "doorbell";

  authenticate(req: Request) {
    if (req.query.visitor === "new") {
      this.redirect("/sign-up");
      return;
    }

    this.fail("doorbell", req.query.visitor === "banned" ? 403 : 401);
  }
}
