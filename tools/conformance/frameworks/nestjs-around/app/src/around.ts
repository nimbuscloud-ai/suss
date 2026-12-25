import {
  type CallHandler,
  type CanActivate,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from "@nestjs/common";
import { of } from "rxjs";

export interface RatesQuery {
  bank: string;
  user: string | null;
}

export class SignedOut extends Error {}

export class UnknownBank extends Error {}

/** Leaves out every message about a closed bank, because it doesn't call the handler. */
@Injectable()
export class ClosedBanksInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const query = context.switchToRpc().getData<RatesQuery>();
    if (query.bank === "closed") {
      return of(null);
    }

    return next.handle();
  }
}

@Injectable()
export class SignedInGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    if (context.switchToRpc().getData<RatesQuery>().user === null) {
      throw new SignedOut();
    }

    return true;
  }
}

@Injectable()
export class KnownBanksGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const query = context.switchToRpc().getData<RatesQuery>();
    if (!["open", "closed"].includes(query.bank)) {
      throw new UnknownBank();
    }

    return true;
  }
}
