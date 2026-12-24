import {
  index,
  layout,
  prefix,
  type RouteConfig,
  type RouteConfigEntry,
  route,
} from "@react-router/dev/routes";

// Route list reassigned before export; only the second list is served.
let reassigned: RouteConfigEntry[] = [
  route("api/dropped", "./routes/droppedApi.ts"),
];
reassigned = [route("api/kept", "./routes/keptApi.ts")];

// Conditional route entries.
const conditional: RouteConfigEntry[] = [];
if (process.env.SKIP_COND_ON !== "1") {
  conditional.push(route("api/cond-on", "./routes/condOnApi.ts"));
}
if (process.env.ENABLE_COND_OFF === "1") {
  conditional.push(route("api/cond-off", "./routes/condOffApi.ts"));
}

// Loop registering prefixed routes.
const loopRoutes: RouteConfigEntry[] = [];
for (const seg of ["alpha", "beta"]) {
  loopRoutes.push(
    route(`api/loop/${seg}`, "./routes/loopSegApi.ts", { id: `loop-${seg}` }),
  );
}

export default [
  index("./routes/home.tsx"),
  route("login", "./routes/login.tsx"),
  route("open/item", "./routes/openItem.tsx"),
  layout("./routes/authLayout.tsx", [
    route("protected/item", "./routes/protectedItem.tsx"),
    route("protected/admin", "./routes/adminItem.tsx"),
  ]),
  layout("./routes/outerLayout.tsx", [
    layout("./routes/innerLayout.tsx", [
      route("nested/secret", "./routes/nestedSecret.tsx"),
    ]),
  ]),
  ...prefix("api", [
    route("items", "./routes/itemsApi.ts"),
    route("items/:id", "./routes/itemApi.ts"),
    route("throw-loader", "./routes/throwLoader.ts"),
    route("throw-response", "./routes/throwResponse.ts"),
    route("throw-data", "./routes/throwData.ts"),
    route("if-status", "./routes/ifStatus.ts"),
    route("loop-status", "./routes/loopStatus.ts"),
    route("default-status", "./routes/defaultStatus.ts"),
    route("overwrite-status", "./routes/overwriteStatus.ts"),
    route("overwrite-both-arms", "./routes/overwriteBothArms.ts"),
    route("overwrite-key", "./routes/overwriteKey.ts"),
    route("arm-ends", "./routes/armEnds.ts"),
    route("try-catch", "./routes/tryCatch.ts"),
    route("try-finally", "./routes/tryFinally.ts"),
    route("subclass-field", "./routes/subclassField.ts"),
  ]),
  ...prefix("docs", [
    route("latest", "./routes/docsLatest.ts"),
    route("*", "./routes/docsSplat.ts"),
  ]),
  route(":lang?/about", "./routes/about.ts"),
  route("StrictCase/:id", "./routes/strictCase.ts", { caseSensitive: true }),
  ...reassigned,
  ...conditional,
  ...loopRoutes,
] satisfies RouteConfig;
