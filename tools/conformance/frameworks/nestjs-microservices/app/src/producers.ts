import { firstValueFrom } from "rxjs";

import type { ClientProxy } from "@nestjs/microservices";

export async function emitPassIssued(
  client: ClientProxy,
  passId: string,
  visitor: string,
) {
  await firstValueFrom(client.emit("pass.issued", { passId, visitor }));
}

export async function requestFindPass(client: ClientProxy, passId: string) {
  return firstValueFrom(client.send("pass.find", { passId }));
}

export async function requestArchiveExhibit(
  client: ClientProxy,
  exhibitId: string,
) {
  return firstValueFrom(client.send({ cmd: "archive_exhibit" }, { exhibitId }));
}

export async function emitPriorityPass(client: ClientProxy, passId: string) {
  await firstValueFrom(client.emit("pass.priority", { passId }));
}
