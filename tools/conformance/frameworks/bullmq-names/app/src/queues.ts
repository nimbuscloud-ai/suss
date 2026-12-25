export function redisConnection() {
  return {
    host: "127.0.0.1",
    port: Number(process.env.REDIS_PORT ?? "6379"),
    maxRetriesPerRequest: null,
  };
}

export const SHOP_PREFIX = "shop";
