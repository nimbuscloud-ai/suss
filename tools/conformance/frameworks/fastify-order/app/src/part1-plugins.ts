import type { FastifyInstance, FastifyPluginAsync } from "fastify";

function mountIfPlugin(app: FastifyInstance, prefix: string, replace: boolean) {
  let plugin: FastifyPluginAsync = async (instance) => {
    instance.get("/base", async () => ({ from: "base" }));
  };
  if (replace) {
    plugin = async (instance) => {
      instance.get("/alt", async () => ({ from: "alt" }));
    };
  }
  app.register(plugin, { prefix });
}

function mountCollection(app: FastifyInstance, key?: string) {
  // biome-ignore lint/style/noParameterAssign: the write to the parameter is what this route is for
  key = key || "orders";
  app.get(`/default/${key}`, async () => ({ key }));
}

export function registerPart1Plugins(app: FastifyInstance) {
  // Plugin variable reassigned before register: only second plugin is mounted.
  let plugin: FastifyPluginAsync = async (instance) => {
    instance.get("/dropped", async () => ({ dropped: true }));
  };
  plugin = async (instance) => {
    instance.get("/kept", async () => ({ kept: true }));
  };
  app.register(plugin, { prefix: "/reassign" });

  // Plugin variable reassigned only inside an if.
  mountIfPlugin(app, "/if-kept", false);
  mountIfPlugin(app, "/if-replaced", true);

  // Route prefixes mounted in a loop.
  for (const seg of ["alpha", "beta"]) {
    app.register(
      async (instance) => {
        instance.get("/ping", async () => ({ seg }));
      },
      { prefix: `/loop/${seg}` },
    );
  }

  // Default assignment on a route key.
  mountCollection(app);
  mountCollection(app, "tickets");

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
