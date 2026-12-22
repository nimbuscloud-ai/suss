/**
 * Sends and consumers whose channel suss couldn't read.
 *
 * `client.emit(this.topic, order)` is recorded as a send with a null
 * channel, and a handler declared with `{ cmd: "find" }` as a consumer
 * with one. The send may go to any channel on its bus, including one that
 * looks as if nothing sends to it, and the consumer may take any message.
 * So a finding that the other side is missing stays, at low confidence,
 * and says which unit may be that side.
 */

import type { BoundaryBinding, MessageBusSemantics } from "@suss/behavioral-ir";

type Bus = MessageBusSemantics["messageBus"];

/** A unit, and the binding of one of its sends or of its subscription. */
export interface BusEnd {
  unit: string;
  binding: BoundaryBinding | null;
}

/** The units on each bus whose channel is null, with one entry for each send or subscription. */
export type UnreadByBus = ReadonlyMap<Bus, readonly string[]>;

export function unreadByBus(ends: readonly BusEnd[]): UnreadByBus {
  const found = new Map<Bus, string[]>();
  for (const { unit, binding } of ends) {
    const semantics = binding?.semantics;
    if (semantics?.name !== "message-bus" || semantics.channel !== null) {
      continue;
    }

    const units = found.get(semantics.messageBus) ?? [];
    found.set(semantics.messageBus, [...units, unit]);
  }
  return found;
}

/** Why a finding that nothing sends to a channel on this bus may be wrong, or null when suss read where every send goes. */
export function unreadSenderReason(
  senders: UnreadByBus,
  bus: Bus,
): string | null {
  const [sender] = senders.get(bus) ?? [];
  return sender === undefined
    ? null
    : `${sender} sends on ${bus} to a channel suss couldn't read, so it may be this one`;
}

/** Why a finding that nothing receives a send on this bus may be wrong, or null when suss read what every consumer takes. */
export function unreadConsumerReason(
  consumers: UnreadByBus,
  bus: Bus,
): string | null {
  const [consumer] = consumers.get(bus) ?? [];
  return consumer === undefined
    ? null
    : `${consumer} receives on ${bus} from a channel suss couldn't read, so it may be this one`;
}
