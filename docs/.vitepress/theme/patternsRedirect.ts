/**
 * Forward legacy single-page pack-pattern anchors (`/packs/patterns/#<anchor>`)
 * to the category page where that heading now lives.
 */

const PATTERN_PAGES: Record<string, string> = {
  // discovery.md
  "discoverymatch-variants": "discovery",
  routes: "discovery",
  registrationcall: "discovery",
  mount: "discovery",
  wraps: "discovery",
  registrationloop: "discovery",
  registrationtemplate: "discovery",
  fileconvention: "discovery",
  decoratedroute: "discovery",
  routetable: "discovery",
  "exports-classes-and-callbacks": "discovery",
  namedexport: "discovery",
  manifest: "discovery",
  subclassof: "discovery",
  marked: "discovery",
  registeredfunction: "discovery",
  decorated: "discovery",
  callbackargument: "discovery",
  entryobject: "discovery",
  "graphql-resolvers-and-operations": "discovery",
  decoratedmethod: "discovery",
  resolvermap: "discovery",
  graphqlhookcall: "discovery",
  graphqlimperativecall: "discovery",
  "contract-clients": "discovery",
  clientcall: "discovery",
  "package-exports": "discovery",
  packageexports: "discovery",
  packageimport: "discovery",
  "test-cases": "discovery",
  testcases: "discovery",
  bindingextraction: "discovery",
  method: "discovery",
  path: "discovery",
  binding: "discovery",
  // terminals-and-inputs.md
  "terminalmatch-variants": "terminals-and-inputs",
  returnshape: "terminals-and-inputs",
  returnstatement: "terminals-and-inputs",
  parametermethodcall: "terminals-and-inputs",
  throwexpression: "terminals-and-inputs",
  functioncall: "terminals-and-inputs",
  "process-exit": "terminals-and-inputs",
  argumentparsers: "terminals-and-inputs",
  jsxreturn: "terminals-and-inputs",
  functionfallthrough: "terminals-and-inputs",
  parametercall: "terminals-and-inputs",
  terminalextraction: "terminals-and-inputs",
  "inputmappingpattern-variants": "terminals-and-inputs",
  positionalparams: "terminals-and-inputs",
  objectparam: "terminals-and-inputs",
  componentprops: "terminals-and-inputs",
  decoratedparams: "terminals-and-inputs",
  allpositional: "terminals-and-inputs",
  // calls-and-hooks.md
  "declared-calls": "calls-and-hooks",
  "client-requests": "calls-and-hooks",
  "responsesemantics-and-failuredelivery": "calls-and-hooks",
  messagereceives: "calls-and-hooks",
  configuredsends: "calls-and-hooks",
  recognizers: "calls-and-hooks",
  "recognizer-rules": "calls-and-hooks",
  "recognizer-context": "calls-and-hooks",
  "sub-units": "calls-and-hooks",
  "gates-and-per-project-reading": "calls-and-hooks",
  requiresimport: "calls-and-hooks",
  generatedmodules: "calls-and-hooks",
  discoveryinputs: "calls-and-hooks",
  projecthelpers: "calls-and-hooks",
  "graphql-clients": "calls-and-hooks",
  "library-internals": "calls-and-hooks",
  transparentwrappers: "calls-and-hooks",
  parametersuppliers: "calls-and-hooks",
  classbodies: "calls-and-hooks",
  words: "calls-and-hooks",
  "environmentobjects-and-libraryenvvars": "calls-and-hooks",
  streamobjects: "calls-and-hooks",
  "contract-reading": "calls-and-hooks",
};

export function redirectLegacyPatternsHash(): void {
  if (typeof window === "undefined") {
    return;
  }
  const { pathname, hash } = window.location;
  if (!hash || !/\/packs\/patterns\/?(?:index\.html)?$/.test(pathname)) {
    return;
  }
  const key = hash.slice(1).toLowerCase();
  const page = PATTERN_PAGES[key];
  if (page) {
    const base = pathname.replace(/\/?(?:index\.html)?\/?$/, "");
    window.location.replace(`${base}/${page}#${key}`);
  }
}
