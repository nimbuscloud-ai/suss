import { Controller, Get, GoneException, Query } from "@nestjs/common";

import {
  check,
  ERRORS,
  LedgerError,
  NoSuchOrder,
  SoldOutError,
  TooManyOrders,
} from "./errors";

/** Errors a handler throws, with no filter on the controller. */
@Controller("raised")
export class RaisedController {
  @Get("subclass")
  subclass(@Query("fail") fail?: string) {
    if (fail === "1") {
      throw new NoSuchOrder();
    }

    return { ok: true };
  }

  @Get("constructor")
  fromConstructor(@Query("fail") fail?: string) {
    if (fail === "1") {
      throw new TooManyOrders();
    }

    return { ok: true };
  }

  @Get("plain")
  plain(@Query("fail") fail?: string) {
    if (fail === "1") {
      throw new SoldOutError();
    }

    return { ok: true };
  }

  @Get("not-raised")
  notRaised() {
    const error = new NoSuchOrder();
    return { message: error.message };
  }

  // Nest sends the error as the body, with the status of any other value.
  @Get("returned")
  returned() {
    return new NoSuchOrder();
  }

  @Get("table")
  fromTable(@Query("kind") kind = "") {
    const Failure = ERRORS[kind];
    if (Failure !== undefined) {
      throw new Failure();
    }

    return { ok: true };
  }

  @Get("argument")
  argument(@Query("fail") fail?: string) {
    check(fail !== "1", new GoneException());
    return { ok: true };
  }

  // LedgerFilter is in the module, and takes this error on every route.
  @Get("ledger")
  ledger(@Query("fail") fail?: string) {
    if (fail === "1") {
      throw new LedgerError();
    }

    return { ok: true };
  }
}
