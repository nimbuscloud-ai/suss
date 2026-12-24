import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { GqlExecutionContext } from "@nestjs/graphql";

@Injectable()
export class StaffGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const gql = GqlExecutionContext.create(context);
    const req = gql.getContext<{
      req?: { headers?: Record<string, string | undefined> };
    }>().req;
    if (req?.headers?.["x-staff-token"] !== "curator-secret") {
      throw new UnauthorizedException("Staff token required");
    }
    return true;
  }
}
