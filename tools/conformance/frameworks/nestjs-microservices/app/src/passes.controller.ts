import { Controller } from "@nestjs/common";
import {
  Ctx,
  EventPattern,
  MessagePattern,
  Payload,
  type TcpContext,
} from "@nestjs/microservices";

import { deliveredLog, FIND_PASS_PATTERN } from "./patterns";

function patternOf(ctx: unknown): string {
  return (ctx as TcpContext).getPattern();
}

@Controller()
export class PassesController {
  @EventPattern("pass.issued")
  handlePassIssued(
    @Payload() data: { passId: string; visitor: string },
    @Ctx() ctx: unknown,
  ) {
    deliveredLog.push({
      messageBus: "nats",
      channel: patternOf(ctx),
      handler: "handlePassIssued",
      receives: Object.keys(data).sort(),
    });
    return { recorded: data.passId, visitor: data.visitor };
  }

  @MessagePattern(FIND_PASS_PATTERN)
  findPass(@Payload("passId") passId: string, @Ctx() ctx: unknown) {
    deliveredLog.push({
      messageBus: "nats",
      channel: patternOf(ctx),
      handler: "findPass",
      receives: passId !== undefined ? ["passId"] : [],
    });
    return { passId, status: "active" };
  }

  @MessagePattern({ cmd: "archive_exhibit" })
  archiveExhibit(@Payload() data: { exhibitId: string }, @Ctx() ctx: unknown) {
    deliveredLog.push({
      messageBus: "nats",
      channel: patternOf(ctx),
      handler: "archiveExhibit",
      receives: Object.keys(data).sort(),
    });
    return { archived: data.exhibitId };
  }
}
