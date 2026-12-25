import { firstValueFrom } from "rxjs";

import { PATTERNS } from "./patterns";

import type { ClientProxy } from "@nestjs/microservices";

export function requestShipOrder(client: ClientProxy, orderId: string) {
  return firstValueFrom(client.send(PATTERNS.ship, { orderId }));
}

export function emitCancelOrder(client: ClientProxy, orderId: string) {
  return firstValueFrom(client.emit(PATTERNS.cancel, { orderId }));
}
