# @suss/framework-redis

Storage pack for Redis and Valkey clients (`ioredis`, `redis`, and `iovalkey`) in TypeScript and JavaScript.

```sh
suss extract -f node -f redis
```

Pass `-f redis` alongside a route pack (such as `-f express`, `-f fastify`, or `-f hono`) or `-f node` for standalone exported functions.

```ts
import Redis from "ioredis";

const redis = new Redis();

export async function saveSession(id: string, token: string) {
  await redis.setex(`session:${id}`, 900, token);
}
```

## What suss reads

| You write | suss records |
|---|---|
| `` redis.get(`session:${id}`) ``, `.mget(...)`, `.exists(...)`, `.ttl(...)`, `.strlen(...)` | a read on namespace `session` (the prefix before `:`) with key pattern `session:{id}`, matching commands case-insensitively across `ioredis` and `node-redis` |
| `` redis.set(`session:${id}`, val) ``, `.setex(...)`, `.setnx(...)`, `.psetex(...)`, `.getdel(...)`, `.append(...)` | a write on that key's namespace, pairing with readers of the same namespace |
| `redis.incr(key)`, `.incrby(...)`, `.decr(...)`, `.decrby(...)` | a counter write on `key`'s namespace |
| `redis.del(key)`, `.unlink(...)`, `.expire(...)`, `.expireat(...)`, `.persist(...)`, `.rename(...)` | a key-expiry or deletion write on `key`'s namespace |
| `redis.hget(key, field)`, `.hmget(...)`, `.hexists(...)`, `.hgetall(key)` | a hash read on `key`'s namespace, recording `field` when named |
| `redis.hset(key, field, val)`, `.hmset(...)`, `.hsetnx(...)`, `.hincrby(...)`, `.hdel(...)` | a hash write on `key`'s namespace, recording `field` |
| `smembers`, `sismember`, `scard`, `zscore`, `zrange`, `zrevrange`, `zrangebyscore`, `zcard`, `lrange`, `llen` | set, sorted-set, and list reads on `key`'s namespace |
| `sadd`, `srem`, `zadd`, `zrem`, `lpush`, `rpush`, `lpop`, `rpop`, `lrem` | set, sorted-set, and list writes on `key`'s namespace |
| `redis.pipeline().get(k).set(k, v).exec()`, `redis.multi()...exec()` | each queued read and write in the pipeline or transaction |

## Options

This pack doesn't take any options.

## What it can't read

- When a key starts with a runtime variable (such as `` `${prefix}:${id}` ``) or a multi-key command like `mget` spans more than one prefix, suss can't assign a single namespace and doesn't pair that call across readers and writers.
- Lua script calls (`eval`, `evalsha`) and glob scans (`keys`, `scan`) aren't read.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-redis.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
