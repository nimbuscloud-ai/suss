import type { Job } from "bullmq";

export interface DeliveredJob {
  channel: string;
  job: string;
  receives: string[];
}

export const deliveredJobs: DeliveredJob[] = [];

export async function processReceipt(
  job: Job<{ passId: string; visitor: string }>,
) {
  deliveredJobs.push({
    channel: "receipts",
    job: job.name,
    receives: Object.keys(job.data).sort(),
  });
  return { sent: job.data.passId };
}
