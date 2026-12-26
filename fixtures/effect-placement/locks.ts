// Routes that test one name twice and write in between, or don't. The
// second test decides whether the row is written. The same routes are
// written in Python and Ruby beside this fixture.

import { DynamoDBClient, PutItemCommand } from "@aws-sdk/client-dynamodb";
import express from "express";

const dynamo = new DynamoDBClient({});
const app = express();
const queue: { owner: string | null } = { owner: null };

async function nextOwner(): Promise<string | null> {
  const response = await fetch("https://owners.example.com/next");
  return response.json();
}

async function refresh(): Promise<void> {
  queue.owner = await nextOwner();
}

app.post("/locks/local", async (req, res) => {
  let owner = req.body.owner;
  if (owner) {
    return res.status(409).json({ error: "taken" });
  }
  owner = await nextOwner();
  if (owner) {
    await dynamo.send(
      new PutItemCommand({ TableName: "locks", Item: { id: { S: owner } } }),
    );
  }
  return res.status(201).json({ ok: true });
});

app.post("/locks/captured", async (req, res) => {
  let owner = req.body.owner;
  const take = async () => {
    owner = await nextOwner();
  };
  if (owner) {
    return res.status(409).json({ error: "taken" });
  }
  await take();
  if (owner) {
    await dynamo.send(
      new PutItemCommand({ TableName: "locks", Item: { id: { S: owner } } }),
    );
  }
  return res.status(201).json({ ok: true });
});

app.post("/locks/field", async (_req, res) => {
  if (queue.owner) {
    return res.status(409).json({ error: "taken" });
  }
  await refresh();
  if (queue.owner) {
    await dynamo.send(
      new PutItemCommand({
        TableName: "locks",
        Item: { id: { S: queue.owner } },
      }),
    );
  }
  return res.status(201).json({ ok: true });
});

app.post("/locks/kept", async (req, res) => {
  const owner = req.body.owner;
  if (owner) {
    return res.status(409).json({ error: "taken" });
  }
  await refresh();
  if (owner) {
    await dynamo.send(
      new PutItemCommand({ TableName: "locks", Item: { id: { S: owner } } }),
    );
  }
  return res.status(201).json({ ok: true });
});

export default app;
