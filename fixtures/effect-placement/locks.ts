// Routes that test one name twice and write in between, or don't, and
// some that read or write in the arms of a switch. The routes up to
// /locks/rounds are written in Python and Ruby beside this fixture too.
import {
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
} from "@aws-sdk/client-dynamodb";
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

app.post("/locks/arms", async (req, res) => {
  const everyone = { id: { S: "everyone" } };
  const own = { id: { S: req.body.owner } };
  switch (req.body.kind) {
    case "shared":
      await dynamo.send(
        new PutItemCommand({ TableName: "locks", Item: everyone }),
      );
      return res.status(201).json({ ok: true });
    case "own":
      await dynamo.send(new PutItemCommand({ TableName: "locks", Item: own }));
      return res.status(202).json({ ok: true });
  }
  return res.status(400).json({ error: "unknown kind" });
});

app.post("/locks/rounds", async (req, res) => {
  rows: for (const { kind, id } of req.body.rows) {
    switch (kind) {
      case "shared":
        await dynamo.send(
          new PutItemCommand({ TableName: "locks", Item: { id } }),
        );
        break;
      case "own":
        await dynamo.send(
          new PutItemCommand({ TableName: "locks", Item: { id } }),
        );
        break rows;
    }
  }
  return res.status(201).json({ ok: true });
});

app.post("/locks/labels", async (req, res) => {
  const Key = { id: { S: req.body.owner } };
  switch (true) {
    case req.body.dry:
      return res.status(202).json({ ok: true });
    case (await dynamo.send(new GetItemCommand({ TableName: "locks", Key })))
      .Item !== undefined:
      return res.status(409).json({ error: "taken" });
    case req.body.owner !== "":
      return res.status(201).json({ ok: true });
  }
  return res.status(400).json({ error: "no owner" });
});

export default app;
