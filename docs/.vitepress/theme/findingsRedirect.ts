/**
 * Forward legacy single-page findings anchors (`/reference/findings/#<kind>`)
 * to the category page where that kind now lives. External links such as the
 * supervisor plugin's catalog URLs keep landing on the exact heading.
 *
 * `scripts/checkFindingsCatalog.mjs` verifies that every non-reserved kind in
 * `docs/reference/findings/` appears here under the page that defines it.
 */

export const FINDING_PAGES: Record<string, string> = {
  // generic.md
  boundaryfieldunknown: "generic",
  boundaryfieldunused: "generic",
  boundaryshapemismatch: "generic",
  boundaryselectormismatch: "generic",
  // rest.md
  unhandledprovidercase: "rest",
  misreadproviderresponse: "rest",
  deadconsumerbranch: "rest",
  providercontractviolation: "rest",
  consumercontractviolation: "rest",
  contractdisagreement: "rest",
  contractoperationunimplemented: "rest",
  restmethodonunknownpath: "rest",
  // protocols.md
  graphqlunknownfragment: "protocols",
  scenariocoveragegap: "protocols",
  messagebusproducerorphan: "protocols",
  messagebusconsumerorphan: "protocols",
  messagebusunused: "protocols",
  messagebusconsumerdisabled: "protocols",
  repeatunsafeconsumer: "protocols",
  unitinvocationtargetunknown: "protocols",
  runtimescopeunknown: "protocols",
  // meta-and-runs.md
  lowconfidence: "meta-and-runs",
  unsupportedsemantics: "meta-and-runs",
  ambiguousprovider: "meta-and-runs",
  nothingpaired: "meta-and-runs",
  mostlyunpaired: "meta-and-runs",
  packneedsconfig: "meta-and-runs",
  packpathmissing: "meta-and-runs",
  tsconfigpartlyread: "meta-and-runs",
  readfailed: "meta-and-runs",
  contractunpaired: "meta-and-runs",
  nopackmatched: "meta-and-runs",
  notcovered: "meta-and-runs",
  unreadableinput: "meta-and-runs",
  // intent.md
  unimplementedboundary: "intent",
  uncoveredoutcome: "intent",
  outcomeshapemismatch: "intent",
  undeclaredoutcome: "intent",
  renamedboundary: "intent",
  pathwithouteffect: "intent",
  valuefromelsewhere: "intent",
  unreadinputfield: "intent",
  undeclaredinputread: "intent",
  unkeyableboundary: "intent",
  unlinkedscenario: "intent",
  missingcoveringtest: "intent",
  testmissessubject: "intent",
  coveringtestskipped: "intent",
  danglingscenariolink: "intent",
  ambiguousscenariolink: "intent",
  undescribedoutcome: "intent",
};

const SECTION_PAGES: Record<string, string> = {
  "generic-boundary-findings": "generic",
  "rest-findings": "rest",
  "graphql-findings": "protocols#graphql-findings",
  "react-and-storybook-findings": "protocols#react-and-storybook-findings",
  "message-bus-findings": "protocols#message-bus-findings",
  "unit-invocation-findings": "protocols#unit-invocation-findings",
  "runtime-config-findings": "protocols#runtime-config-findings",
  "meta-findings": "meta-and-runs#meta-findings",
  "run-findings": "meta-and-runs#run-findings",
  "intent-findings": "intent",
};

export function redirectLegacyFindingsHash(): void {
  if (typeof window === "undefined") {
    return;
  }
  const { pathname, hash } = window.location;
  if (!hash || !/\/reference\/findings\/?(?:index\.html)?$/.test(pathname)) {
    return;
  }
  const key = hash.slice(1).toLowerCase();
  const base = pathname.replace(/\/?(?:index\.html)?\/?$/, "");
  const page = FINDING_PAGES[key];
  if (page) {
    window.location.replace(`${base}/${page}#${key}`);
    return;
  }
  const section = SECTION_PAGES[key];
  if (section) {
    window.location.replace(`${base}/${section}`);
  }
}
