import { firstValueFrom } from "rxjs";

import type { ClientProxy } from "@nestjs/microservices";
import type { RatesQuery } from "./around";

const none = { defaultValue: null };

export function askForRates(client: ClientProxy, query: RatesQuery) {
  return firstValueFrom(client.send("rates.fetch", query), none);
}

export function askToShowRates(client: ClientProxy, query: RatesQuery) {
  return firstValueFrom(client.send("rates.show", query), none);
}

export function askForBank(client: ClientProxy, query: RatesQuery) {
  return firstValueFrom(client.send("banks.find", query), none);
}
