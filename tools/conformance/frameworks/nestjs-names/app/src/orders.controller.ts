import { Controller } from "@nestjs/common";
import {
  Ctx,
  EventPattern,
  MessagePattern,
  Payload,
  type TcpContext,
} from "@nestjs/microservices";

import { deliveredLog, PATTERNS } from "./patterns";

function patternOf(ctx: unknown): string {
  return (ctx as TcpContext).getPattern();
}

@Controller()
export class OrdersController {
  @MessagePattern(PATTERNS.ship)
  dispatchShipment(@Payload() data: { orderId: string }, @Ctx() ctx: unknown) {
    deliveredLog.push({
      messageBus: "nats",
      channel: patternOf(ctx),
      handler: "dispatchShipment",
      receives: Object.keys(data).sort(),
    });
    return { shipped: data.orderId };
  }

  @EventPattern(PATTERNS.cancel)
  haltShipment(@Payload() data: { orderId: string }, @Ctx() ctx: unknown) {
    deliveredLog.push({
      messageBus: "nats",
      channel: patternOf(ctx),
      handler: "haltShipment",
      receives: Object.keys(data).sort(),
    });
    return { cancelled: data.orderId };
  }
}
