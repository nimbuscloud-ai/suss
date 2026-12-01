/**
 * The models and the route options the FastAPI pack declares, for a test
 * in the adapter. The adapter can't depend on the pack, whose tests run
 * against its declaration.
 */

import type { DecoratedFunctionRoute, PyModelLibrary } from "../pack.js";

const pydantic = (name: string): string => `pydantic.${name}`;

export const TEST_MODELS: PyModelLibrary = {
  bases: [pydantic("BaseModel"), pydantic("RootModel"), "sqlmodel.SQLModel"],
  roots: [
    { base: pydantic("RootModel"), field: "root" },
    { field: "__root__" },
  ],
  config: {
    attribute: "model_config",
    innerClass: "Config",
    callees: [pydantic("ConfigDict"), "builtins.dict"],
    keys: {
      aliasGenerator: ["alias_generator"],
      acceptsName: ["populate_by_name", "allow_population_by_field_name"],
      acceptsAlias: ["validate_by_alias"],
      sendsAlias: ["serialize_by_alias"],
      fields: ["fields"],
    },
  },
  fields: {
    callees: [pydantic("Field"), "sqlmodel.Field"],
    default: { argument: 0, keyword: "default" },
    defaultFactory: "default_factory",
    alias: "alias",
    validationAlias: "validation_alias",
    serializationAlias: "serialization_alias",
    aliasPriority: "alias_priority",
    exclude: "exclude",
    excludeIf: "exclude_if",
    aliasChoices: [pydantic("AliasChoices")],
    privatePrefix: "_",
  },
  computedFields: {
    decorators: [pydantic("computed_field")],
    alias: "alias",
    aliasPriority: "alias_priority",
    returnType: "return_type",
  },
  serializers: {
    model: [pydantic("model_serializer")],
    field: [pydantic("field_serializer")],
    everyField: "*",
    annotated: [pydantic("PlainSerializer")],
    returnType: "return_type",
    when: { keyword: "when_used", always: "always" },
  },
  aliasGenerators: [
    { callee: "pydantic.alias_generators.to_camel", rule: "camelFromWords" },
    { callee: "pydantic.alias_generators.to_pascal", rule: "pascalFromWords" },
    { callee: "humps.main.camelize", rule: "camelAtSeparators" },
  ],
  generatorsByDirection: {
    callees: [pydantic("AliasGenerator")],
    alias: { argument: 0, keyword: "alias" },
    validationAlias: { argument: 1, keyword: "validation_alias" },
    serializationAlias: { argument: 2, keyword: "serialization_alias" },
  },
};

/** What a test adds to a route pattern to read its models. */
export const TEST_ROUTE_MODELS: Partial<DecoratedFunctionRoute> = {
  models: TEST_MODELS,
  injectedParameterCallees: ["Depends"],
  injectedParameterTypes: ["fastapi.Response"],
  responseModelOptions: {
    byAlias: { keyword: "response_model_by_alias", unstated: true },
    excludeNone: "response_model_exclude_none",
    excludeUnset: "response_model_exclude_unset",
    excludeDefaults: "response_model_exclude_defaults",
    include: "response_model_include",
    exclude: "response_model_exclude",
    everyItem: "__all__",
    sentAsWritten: [
      "fastapi.Response",
      "fastapi.responses.JSONResponse",
      "fastapi.responses.RedirectResponse",
    ],
  },
};
