import {
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  Injectable,
  NotFoundException,
  Query,
  UseFilters,
  UseGuards,
} from "@nestjs/common";

import { ConflictError, OrderError, SoldOutError } from "./errors";
import {
  ConflictFilter,
  OrderStatusFilter,
  OwnStatusFilter,
  RaisesAgainFilter,
  SoldOutFilter,
  WritesStatusFilter,
} from "./filters";

import type { Request } from "express";

/** Two filters in one list. Nest asks the last one first. */
@Controller("two-filters")
export class TwoFiltersController {
  @Get("base-last")
  @UseFilters(SoldOutFilter, ConflictFilter)
  baseLast(@Query("fail") fail?: string) {
    if (fail === "1") {
      throw new SoldOutError();
    }

    return { ok: true };
  }

  @Get("subclass-last")
  @UseFilters(ConflictFilter, SoldOutFilter)
  subclassLast(@Query("fail") fail?: string) {
    if (fail === "1") {
      throw new SoldOutError();
    }

    return { ok: true };
  }

  // Neither filter takes this error, so Nest sends its own status.
  @Get("other")
  @UseFilters(ConflictFilter, SoldOutFilter)
  other(@Query("fail") fail?: string) {
    if (fail === "1") {
      throw new NotFoundException();
    }

    return { ok: true };
  }
}

/** The filter of the method comes before the one of the class. */
@Controller("two-levels")
@UseFilters(SoldOutFilter)
export class TwoLevelsController {
  @Get("own-filter")
  @UseFilters(ConflictFilter)
  ownFilter(@Query("fail") fail?: string) {
    if (fail === "1") {
      throw new SoldOutError();
    }

    return { ok: true };
  }

  @Get("class-filter")
  classFilter(@Query("fail") fail?: string) {
    if (fail === "1") {
      throw new SoldOutError();
    }

    return { ok: true };
  }
}

@Controller("reads")
@UseFilters(OwnStatusFilter)
export class ReadsController {
  @Get("http")
  http(@Query("fail") fail?: string) {
    if (fail === "1") {
      throw new NotFoundException();
    }

    return { ok: true };
  }

  @Get("plain")
  plain(@Query("fail") fail?: string) {
    if (fail === "1") {
      throw new ConflictError();
    }

    return { ok: true };
  }
}

@Controller("changes")
export class ChangesController {
  @Get("before-raise")
  @UseFilters(OrderStatusFilter)
  beforeRaise(@Query("fail") fail?: string) {
    if (fail === "1") {
      const error = new OrderError(404);
      error.status = 409;
      throw error;
    }

    return { ok: true };
  }

  @Get("in-filter")
  @UseFilters(WritesStatusFilter)
  inFilter(@Query("fail") fail?: string) {
    if (fail === "1") {
      throw new OrderError(404);
    }

    return { ok: true };
  }

  // Nest doesn't give the second error to another filter.
  @Get("raised-again")
  @UseFilters(RaisesAgainFilter, ConflictFilter)
  raisedAgain(@Query("fail") fail?: string) {
    if (fail === "1") {
      throw new OrderError(404);
    }

    return { ok: true };
  }
}

@Injectable()
export class TokenGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request>();
    if (request.headers["x-token"] !== "ok") {
      throw new OrderError(401);
    }

    return true;
  }
}

/** The guard throws, and the filter takes that error too. */
@Controller("guarded")
@UseGuards(TokenGuard)
@UseFilters(OrderStatusFilter)
export class GuardedController {
  @Get("order")
  order() {
    return { ok: true };
  }
}
