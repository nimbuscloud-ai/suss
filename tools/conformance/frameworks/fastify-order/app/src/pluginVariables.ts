import type { FastifyInstance, FastifyPluginAsync } from "fastify";

function mountByPrefix(app: FastifyInstance, prefix: string) {
  app.register(
    async (instance) => {
      instance.get("/item", async () => ({ prefix }));
    },
    { prefix },
  );
}

function mountDefaultCollection(app: FastifyInstance, key?: string) {
  // biome-ignore lint/style/noParameterAssign: the write to the parameter is what this route is for
  key = key || "orders";
  app.get(`/default/${key}`, async () => ({ key }));
}

function mountExplicitCollection(app: FastifyInstance, key?: string) {
  // biome-ignore lint/style/noParameterAssign: the write to the parameter is what this route is for
  key = key || "orders";
  app.get(`/default/${key}`, async () => ({ key }));
}

export function registerPluginVariables(app: FastifyInstance) {
  // Plugin variable reassigned before register: only second plugin is mounted.
  let plugin: FastifyPluginAsync = async (instance) => {
    instance.get("/dropped", async () => ({ dropped: true }));
  };
  plugin = async (instance) => {
    instance.get("/kept", async () => ({ kept: true }));
  };
  app.register(plugin, { prefix: "/reassign" });

  // Plugin variable reassigned only inside an if, with literal mount prefixes.
  let keptIf: FastifyPluginAsync = async (instance) => {
    instance.get("/base", async () => ({ from: "base" }));
  };
  if (process.env.FORCE_REPLACE === "1") {
    keptIf = async (instance) => {
      instance.get("/alt", async () => ({ from: "alt" }));
    };
  }
  app.register(keptIf, { prefix: "/if-kept" });

  let replacedIf: FastifyPluginAsync = async (instance) => {
    instance.get("/base", async () => ({ from: "base" }));
  };
  if (process.env.KEEP_ORIGINAL !== "1") {
    replacedIf = async (instance) => {
      instance.get("/alt", async () => ({ from: "alt" }));
    };
  }
  app.register(replacedIf, { prefix: "/if-replaced" });

  // Helper registering a plugin under a prefix parameter, called twice with different prefixes.
  mountByPrefix(app, "/param-a");
  mountByPrefix(app, "/param-b");

  // Route prefixes mounted in a loop.
  for (const seg of ["alpha", "beta"]) {
    app.register(
      async (instance) => {
        instance.get("/ping", async () => ({ seg }));
      },
      { prefix: `/loop/${seg}` },
    );
  }

  // Default assignment on a route key, one helper per call so the fallback runs in isolation.
  mountDefaultCollection(app);
  mountExplicitCollection(app, "tickets");

  // Path key written twice before registering.
  let routeKey = "stale";
  routeKey = "fresh";
  app.get(`/double-key/${routeKey}`, async () => ({ routeKey }));

  // Closure reassigns plugin variable when called vs uncalled.
  let resetPlugin: FastifyPluginAsync = async (instance) => {
    instance.get("/a", async () => ({ part: "a" }));
  };
  const reset = () => {
    resetPlugin = async (instance) => {
      instance.get("/b", async () => ({ part: "b" }));
    };
  };
  reset();
  app.register(resetPlugin, { prefix: "/reset" });

  let uncalledPlugin: FastifyPluginAsync = async (instance) => {
    instance.get("/a", async () => ({ part: "a" }));
  };
  const neverCalled = () => {
    uncalledPlugin = async (instance) => {
      instance.get("/b", async () => ({ part: "b" }));
    };
  };
  void neverCalled;
  app.register(uncalledPlugin, { prefix: "/uncalled-reset" });
}
