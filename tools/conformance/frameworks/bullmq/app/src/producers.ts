import {
  digestQueue,
  flowProducer,
  priorityQueue,
  receiptQueue,
  scanQueue,
} from "./queues.js";

export async function queueReceipt(passId: string, visitor: string) {
  await receiptQueue.add("issue", { passId, visitor });
}

export async function queueBulkDigests(wing: string) {
  await digestQueue.addBulk([{ name: "daily", data: { wing } }]);
}

export async function queueWrongBucket(passId: string, visitor: string) {
  await priorityQueue.add("issue", { passId, visitor });
}

export async function queueScan(exhibitId: string) {
  await scanQueue.add("scan", { exhibitId });
}

export async function queueFlow(wing: string, passId: string, visitor: string) {
  await flowProducer.add({
    name: "daily",
    queueName: "digests",
    data: { wing },
    children: [
      {
        name: "issue",
        queueName: "receipts",
        data: { passId, visitor },
      },
    ],
  });
}
