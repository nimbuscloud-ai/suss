import { Controller, Get, HttpException, Inject, Param } from "@nestjs/common";
import {
  type ClientProxy,
  MessagePattern,
  Payload,
  RpcException,
} from "@nestjs/microservices";
import { firstValueFrom } from "rxjs";

@Controller()
export class PackingController {
  @MessagePattern("orders.pack")
  pack(@Payload() order: { id: string }) {
    if (order.id === "full") {
      throw new RpcException({ status: 409, message: "sold out" });
    }

    return { id: order.id };
  }
}

@Controller()
export class OrdersController {
  constructor(@Inject("PACKING") private readonly packing: ClientProxy) {}

  // The sender gets the object from the RpcException. That isn't an
  // HttpException, so Nest sends 500.
  @Get("packed/:id")
  packed(@Param("id") id: string) {
    return firstValueFrom(this.packing.send("orders.pack", { id }));
  }

  @Get("checked/:id")
  async checked(@Param("id") id: string) {
    try {
      return await firstValueFrom(this.packing.send("orders.pack", { id }));
    } catch (error) {
      const { message, status } = error as { message: string; status: number };
      throw new HttpException(message, status);
    }
  }
}
