import { Catch, HttpException } from "@nestjs/common";

import { ConflictError, LedgerError, OrderError, SoldOutError } from "./errors";

import type { ArgumentsHost, ExceptionFilter } from "@nestjs/common";
import type { Response } from "express";

function responseOf(host: ArgumentsHost) {
  return host.switchToHttp().getResponse<Response>();
}

@Catch(ConflictError)
export class ConflictFilter implements ExceptionFilter {
  catch(_error: ConflictError, host: ArgumentsHost) {
    responseOf(host).status(409).json({ error: "conflict" });
  }
}

@Catch(SoldOutError)
export class SoldOutFilter implements ExceptionFilter {
  catch(_error: SoldOutError, host: ArgumentsHost) {
    responseOf(host).status(410).json({ error: "sold out" });
  }
}

/** Takes every error, and reads the status from the ones that have one. */
@Catch()
export class OwnStatusFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const status = error instanceof HttpException ? error.getStatus() : 502;
    responseOf(host).status(status).json({ error: "failed" });
  }
}

@Catch(OrderError)
export class OrderStatusFilter implements ExceptionFilter {
  catch(error: OrderError, host: ArgumentsHost) {
    responseOf(host).status(error.status).json({ error: error.message });
  }
}

@Catch(OrderError)
export class WritesStatusFilter implements ExceptionFilter {
  catch(error: OrderError, host: ArgumentsHost) {
    error.status = 422;
    responseOf(host).status(error.status).json({ error: error.message });
  }
}

@Catch(OrderError)
export class RaisesAgainFilter implements ExceptionFilter {
  catch(_error: OrderError, _host: ArgumentsHost) {
    throw new ConflictError();
  }
}

/** A module provides this one for the whole application. */
@Catch(LedgerError)
export class LedgerFilter implements ExceptionFilter {
  catch(_error: LedgerError, host: ArgumentsHost) {
    responseOf(host).status(503).json({ error: "the ledger is down" });
  }
}
