export const PATTERNS = {
  ship: "orders.ship",
  cancel: "orders.cancel",
} as const;

export interface DeliveredMessage {
  messageBus: string;
  channel: string;
  handler: string;
  receives: string[];
}

export const deliveredLog: DeliveredMessage[] = [];
