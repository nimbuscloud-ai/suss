export const FIND_PASS_PATTERN = "pass.find";

export interface DeliveredMessage {
  channel: string;
  receives: string[];
}

export const deliveredLog: DeliveredMessage[] = [];
