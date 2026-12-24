/**
 * Sends to a channel that is still a variable after the lookup.
 *
 * Code usually reads a queue's URL from an environment variable, and the
 * template says which queue that is. When nothing in the run says it for
 * the code that sends, the channel stays `{ORDERS_QUEUE_URL}`. That send
 * may go to any queue on its bus, including one that looks as if nothing
 * sends to it. So the findings on both sides stay, at low confidence,
 * and each says which variable is behind it.
 */

import { hasNameHole } from "@suss/ir-core";

import { parseChannel } from "./channelPairing.js";

import type { MessageBusSemantics } from "@suss/behavioral-ir";

export interface UnresolvedSend {
  messageBus: MessageBusSemantics["messageBus"];
  /** The channel as the code gives it, with the variable in braces. */
  channel: string;
  /** The unit that sends. */
  sender: string;
}

/** Why a finding that nothing receives this send may be wrong, or null when suss knows the channel. */
export function unresolvedReason(channel: string): string | null {
  return hasNameHole(channel)
    ? `suss couldn't tell which channel "${channel}" is, so it may be one this run declares`
    : null;
}

/** Why a finding that nothing sends to this channel may be wrong, or null when suss knows where every send goes. */
export function mayBeSentToReason(
  sends: readonly UnresolvedSend[],
  { messageBus, channel }: MessageBusSemantics,
): string | null {
  const candidate = sends.find(
    (send) =>
      channel !== null &&
      send.messageBus === messageBus &&
      mayGoTo(send, channel),
  );
  return candidate === undefined
    ? null
    : `${candidate.sender} sends to "${candidate.channel}", and suss couldn't tell which channel that is, so it may be this one`;
}

/** An EventBridge channel has the event's detail-type after the bus, and a send with another detail-type can't be this one. */
function mayGoTo(send: UnresolvedSend, channel: string): boolean {
  if (send.messageBus !== "eventbridge") {
    return true;
  }

  const { subject } = parseChannel(send.channel);
  return hasNameHole(subject) || subject === parseChannel(channel).subject;
}
