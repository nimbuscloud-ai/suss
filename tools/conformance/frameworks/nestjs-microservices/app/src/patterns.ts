export const FIND_PASS_PATTERN = "pass.find";

export interface DeliveredMessage {
  messageBus: string;
  channel: string;
  handler: string;
  receives: string[];
}

export const deliveredLog: DeliveredMessage[] = [];
