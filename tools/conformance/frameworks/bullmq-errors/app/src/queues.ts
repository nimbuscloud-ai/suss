import { Queue } from "bullmq";

export const connection = {
  host: process.env.REDIS_HOST ?? "127.0.0.1",
  port: Number(process.env.REDIS_PORT ?? 6379),
  maxRetriesPerRequest: null,
};

const threeTries = { connection, defaultJobOptions: { attempts: 3 } };

export const fetchQueue = new Queue("fetch-rates", threeTries);
export const sendQueue = new Queue("send-rates", threeTries);
export const remindQueue = new Queue("remind-rates", { connection });
export const lateQueue = new Queue("late-rates", { connection });
