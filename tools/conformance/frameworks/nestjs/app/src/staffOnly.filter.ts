import { Catch, HttpException } from "@nestjs/common";

import type { ArgumentsHost, ExceptionFilter } from "@nestjs/common";
import type { Response } from "express";

@Catch(HttpException)
export class StaffOnlyFilter implements ExceptionFilter {
  catch(_exception: HttpException, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    response.status(451).json({ reason: "staff only" });
  }
}
