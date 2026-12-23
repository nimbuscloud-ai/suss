import { Controller } from "@nestjs/common";
import {
  Ctx,
  EventPattern,
  MessagePattern,
  Payload,
} from "@nestjs/microservices";

import { deliveredLog, FIND_PASS_PATTERN } from "./patterns";

@Controller()
export class PassesController {
  @EventPattern("pass.issued")
  handlePassIssued(@Payload() data: { passId: string; visitor: string }) {
    deliveredLog.push({
      channel: "pass.issued",
      receives: Object.keys(data).sort(),
    });
    return { recorded: data.passId };
  }

  @MessagePattern(FIND_PASS_PATTERN)
  findPass(@Payload("passId") passId: string, @Ctx() _ctx: unknown) {
    deliveredLog.push({
      channel: FIND_PASS_PATTERN,
      receives: passId ? ["passId"] : [],
    });
    return { passId, status: "active" };
  }

  @MessagePattern({ cmd: "archive_exhibit" })
  archiveExhibit(@Payload() data: { exhibitId: string }) {
    deliveredLog.push({
      channel: JSON.stringify({ cmd: "archive_exhibit" }),
      receives: Object.keys(data).sort(),
    });
    return { archived: data.exhibitId };
  }
}
