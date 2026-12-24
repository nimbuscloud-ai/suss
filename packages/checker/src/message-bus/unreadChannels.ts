/**
 * Why a finding that one side of a channel is missing may be wrong.
 *
 * The run may have read only one side of the bus, as it does for an API
 * gateway whose handlers are all in other repositories. Or suss may not
 * have been able to read a channel on that bus, as in
 * `client.emit(this.topic, order)`, which may be the missing side.
 *
 * The finding stays in both cases, at low confidence and with a reason.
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

/** Every bus that one of these bindings is on. */
export function busesOf(
  bindings: readonly (BoundaryBinding | null)[],
): ReadonlySet<Bus> {
  return new Set(
    bindings.flatMap((binding) =>
      binding?.semantics.name === "message-bus"
        ? [binding.semantics.messageBus]
        : [],
    ),
  );
}

/** Why a finding that nothing sends to a channel may be wrong when the run read only the receiving side of its bus. */
export function noSenderReadReason(
  busesSentOn: ReadonlySet<Bus>,
  bus: Bus,
): string | null {
  return busesSentOn.has(bus)
    ? null
    : `this run didn't read any code that sends on ${bus}, so it may have missed the sender`;
}

/** Why a finding that nothing receives a send may be wrong when the run read only the sending side of its bus. */
export function noConsumerReadReason(
  busesReceivedOn: ReadonlySet<Bus>,
  bus: Bus,
): string | null {
  return busesReceivedOn.has(bus)
    ? null
    : `this run didn't read anything that receives on ${bus}, so it may have missed the consumer`;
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
