import { Injectable, UnauthorizedException } from "@nestjs/common";

import type { CanActivate, ExecutionContext } from "@nestjs/common";
import type { Request } from "express";

@Injectable()
export class AuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (!request.headers.authorization) {
      throw new UnauthorizedException();
    }

    return request.headers.authorization === "curator";
  }
}
