/** A message through each queue and topic a pack reads. */

import activeJobFramework from "@suss/packs/activejob";
import eventBridgeFramework from "@suss/packs/aws-eventbridge";
import snsFramework from "@suss/packs/aws-sns";
import sqsFramework from "@suss/packs/aws-sqs";
import bullmqFramework from "@suss/packs/bullmq";
import celeryFramework from "@suss/packs/celery";
import sidekiqFramework from "@suss/packs/sidekiq";

import { python, ruby, typescript } from "../language.js";
import { packageFiles } from "../library.js";
import { CALL_READERS } from "../readers.js";
import { callSeed, PYTHON_PACKAGE } from "./call.js";
import { awsClientSeed } from "./stores.js";

const sqsSeed = awsClientSeed({
  pack: "aws-sqs",
  framework: sqsFramework,
  module: "@aws-sdk/client-sqs",
  client: "SQSClient",
  name: "sqs",
  command: "SendMessageCommand",
  input: `{ QueueUrl: "https://sqs.us-east-1.amazonaws.com/1/orders", MessageBody: JSON.stringify({ id }) }`,
});

const snsSeed = awsClientSeed({
  pack: "aws-sns",
  framework: snsFramework,
  module: "@aws-sdk/client-sns",
  client: "SNSClient",
  name: "sns",
  command: "PublishCommand",
  input: `{ TopicArn: "arn:aws:sns:us-east-1:1:orders", Message: JSON.stringify({ id }) }`,
});

const eventBridgeSeed = awsClientSeed({
  pack: "aws-eventbridge",
  framework: eventBridgeFramework,
  module: "@aws-sdk/client-eventbridge",
  client: "EventBridgeClient",
  name: "events",
  command: "PutEventsCommand",
  input: `{ Entries: [{ EventBusName: "shop", DetailType: "OrderPlaced", Source: "shop", Detail: JSON.stringify({ id }) }] }`,
});

const bullmqSeed = callSeed({
  pack: "bullmq",
  language: typescript,
  read: CALL_READERS.typescript(bullmqFramework),
  library: packageFiles(
    "bullmq",
    `
export declare class Queue {
  constructor(name: string, options?: unknown);
  add(name: string, data: unknown): Promise<unknown>;
}
`,
  ),
  object: {
    name: "emails",
    value: `new Queue("emails")`,
    imports: [{ from: "bullmq", names: ["Queue"] }],
    type: "Queue",
    typeImports: [{ from: "bullmq", names: ["Queue"], typeOnly: true }],
  },
  call: (emails) => `${emails}.add("welcome", { id })`,
  method: { name: "add", use: (add) => `${add}("welcome", { id })` },
  second: {
    name: "reports",
    value: `new Queue("reports")`,
    call: (reports) => `${reports}.add("monthly", { id })`,
  },
});

const celerySeed = callSeed({
  pack: "celery",
  language: python,
  read: CALL_READERS.python(celeryFramework),
  library: {
    ...PYTHON_PACKAGE,
    "app/tasks.py": `from celery import Celery

worker = Celery("shop")


@worker.task
def send_welcome(id):
    print(id)


@worker.task
def send_receipt(id):
    print(id)
`,
  },
  object: {
    name: "task",
    value: "send_welcome",
    imports: [{ from: "/tasks", names: ["send_welcome"] }],
    type: "Task",
    typeImports: [{ from: "celery", names: ["Task"] }],
    isWrittenInTheCall: true,
  },
  call: (task) => `${task}.delay(id)`,
  method: { name: "delay", use: (delay) => `${delay}(id)` },
  second: {
    name: "receipt",
    value: "send_receipt",
    imports: [{ from: "/tasks", names: ["send_receipt"] }],
    call: (receipt) => `${receipt}.delay(id)`,
  },
});

const RECEIPT_JOB = {
  name: "receipt",
  value: "ReceiptJob",
  imports: [{ from: "/receipt_job" }],
};

function sidekiqJob(name: string): string {
  return `class ${name}
  include Sidekiq::Job

  def perform(id)
    puts id
  end
end
`;
}

const sidekiqSeed = callSeed({
  pack: "sidekiq",
  language: ruby,
  read: CALL_READERS.ruby(sidekiqFramework),
  library: {
    "app/welcome_job.rb": sidekiqJob("WelcomeJob"),
    "app/receipt_job.rb": sidekiqJob("ReceiptJob"),
  },
  object: {
    name: "job",
    value: "WelcomeJob",
    imports: [{ from: "/welcome_job" }],
    isWrittenInTheCall: true,
  },
  call: (job) => `${job}.perform_async(id)`,
  method: { name: "perform_async", use: (perform) => `${perform}(id)` },
  second: {
    ...RECEIPT_JOB,
    call: (receipt) => `${receipt}.perform_async(id)`,
  },
});

function activeJob(name: string): string {
  return `class ${name} < ActiveJob::Base
  def perform(id)
    puts id
  end
end
`;
}

const activejobSeed = callSeed({
  pack: "activejob",
  language: ruby,
  read: CALL_READERS.ruby(activeJobFramework),
  library: {
    "app/welcome_job.rb": activeJob("WelcomeJob"),
    "app/receipt_job.rb": activeJob("ReceiptJob"),
  },
  object: {
    name: "job",
    value: "WelcomeJob",
    imports: [{ from: "/welcome_job" }],
    isWrittenInTheCall: true,
  },
  call: (job) => `${job}.perform_later(id)`,
  method: { name: "perform_later", use: (perform) => `${perform}(id)` },
  second: {
    ...RECEIPT_JOB,
    call: (receipt) => `${receipt}.perform_later(id)`,
  },
});

export const QUEUE_SEEDS = [
  sqsSeed,
  snsSeed,
  eventBridgeSeed,
  bullmqSeed,
  celerySeed,
  sidekiqSeed,
  activejobSeed,
];
