import path from "node:path";

import type { Job } from "bullmq";

export interface DeliveredJob {
  messageBus: string;
  channel: string;
  handler: string;
  job: string;
  receives: string[];
}

export const deliveredJobs: DeliveredJob[] = [];

/** The results of other jobs that a worker got. */
export const resultsRead: Array<{
  messageBus: string;
  channel: string;
  from: string;
  fields: string[];
}> = [];

export async function processReceipt(
  job: Job<{ passId: string; visitor: string }>,
) {
  deliveredJobs.push({
    messageBus: "bullmq",
    channel: job.queueName,
    handler: path.basename(import.meta.filename),
    job: job.name,
    receives: Object.keys(job.data).sort(),
  });
  return { sent: job.data.passId, visitor: job.data.visitor };
}
