/**
 * The editorial order of the site: run it for the first time, then a task,
 * then look something up. How suss works comes last and starts collapsed,
 * since nobody needs it to use the tool.
 *
 * scripts/generateLlmsTxt.ts reads this too, so llms-full.txt concatenates
 * the pages in the order a reader meets them.
 */

export interface SidebarItem {
  text: string;
  link?: string;
  collapsed?: boolean;
  items?: SidebarItem[];
}

export const sidebar: SidebarItem[] = [
  {
    text: "Get started",
    collapsed: false,
    items: [
      { text: "Quickstart", link: "/start/quickstart" },
      { text: "Map a project", link: "/start/map" },
      {
        text: "Read a pull request",
        link: "/start/read-a-pull-request",
      },
      {
        text: "Use suss with your coding agent",
        link: "/start/use-with-your-agent",
      },
      { text: "Four ideas", link: "/start/four-ideas" },
    ],
  },
  {
    text: "Guides",
    collapsed: false,
    items: [
      { text: "Add suss to a project", link: "/guides/add-to-project" },
      { text: "Adopt it step by step", link: "/guides/adopting-suss" },
      { text: "Run suss in CI", link: "/guides/ci-integration" },
      { text: "Ask about a codebase", link: "/guides/ask" },
      {
        text: "Check an agent's edits",
        link: "/guides/supervise-an-agent",
      },
      {
        text: "Check against OpenAPI",
        link: "/guides/check-against-openapi",
      },
      {
        text: "Check against your intent",
        link: "/guides/check-against-intent",
      },
      { text: "Read Python or Ruby", link: "/guides/python-and-ruby" },
      {
        text: "Work across services",
        link: "/guides/work-across-services",
      },
      { text: "Accept a finding", link: "/guides/accept-a-finding" },
      { text: "Troubleshooting", link: "/guides/fix-an-empty-run" },
      { text: "Report a problem", link: "/guides/report-a-problem" },
      {
        text: "Teach suss a dependency",
        link: "/guides/teach-a-dependency",
      },
      { text: "Publish summaries", link: "/guides/publish-summaries" },
    ],
  },
  {
    text: "Packs",
    collapsed: false,
    items: [
      { text: "Pack catalog", link: "/packs/catalog" },
      { text: "How packs work", link: "/packs/what-a-pack-is" },
      { text: "Write a pack", link: "/packs/write-a-pack" },
      {
        text: "Build a pack",
        collapsed: false,
        items: [
          { text: "Tutorial", link: "/packs/recognize/" },
          { text: "Storage and SQL", link: "/packs/recognize/storage-and-sql" },
          { text: "HTTP requests", link: "/packs/recognize/http-requests" },
          { text: "Messages", link: "/packs/recognize/messages" },
          {
            text: "Function invocations",
            link: "/packs/recognize/unit-invokes",
          },
          {
            text: "Callbacks and rendered props",
            link: "/packs/recognize/callbacks-and-props",
          },
          {
            text: "Environment, schema and streams",
            link: "/packs/recognize/environment-and-streams",
          },
          {
            text: "Command objects and query chains",
            link: "/packs/recognize/command-and-query-chains",
          },
          {
            text: "Route tables and test cases",
            link: "/packs/recognize/route-tables-and-tests",
          },
          { text: "Test your pack", link: "/packs/recognize/testing" },
        ],
      },
      {
        text: "Pack patterns",
        collapsed: true,
        items: [
          { text: "Overview", link: "/packs/patterns/" },
          { text: "Discovery and bindings", link: "/packs/patterns/discovery" },
          {
            text: "Terminals and inputs",
            link: "/packs/patterns/terminals-and-inputs",
          },
          {
            text: "Calls, recognizers and gates",
            link: "/packs/patterns/calls-and-hooks",
          },
        ],
      },
      { text: "Contract sources", link: "/packs/contract-sources" },
    ],
  },
  {
    text: "Reference",
    collapsed: false,
    items: [
      {
        text: "CLI",
        collapsed: false,
        items: [
          { text: "Overview", link: "/reference/cli/" },
          { text: "suss init", link: "/reference/cli/init" },
          { text: "suss check", link: "/reference/cli/check" },
          { text: "suss ask", link: "/reference/cli/ask" },
          { text: "suss map", link: "/reference/cli/map" },
          { text: "suss inspect", link: "/reference/cli/inspect" },
          { text: "suss extract", link: "/reference/cli/extract" },
          { text: "suss contract", link: "/reference/cli/contract" },
          { text: "Exit codes", link: "/reference/cli/exit-codes" },
          {
            text: "Intent and experimental",
            collapsed: true,
            items: [
              { text: "suss intent", link: "/reference/cli/intent" },
              { text: "suss infer", link: "/reference/cli/infer" },
              {
                text: "suss corroborate",
                link: "/reference/cli/corroborate",
              },
            ],
          },
        ],
      },
      {
        text: "Findings catalog",
        collapsed: true,
        items: [
          { text: "Overview", link: "/reference/findings/" },
          { text: "Generic boundaries", link: "/reference/findings/generic" },
          { text: "REST", link: "/reference/findings/rest" },
          {
            text: "GraphQL, React, messages and runtime",
            link: "/reference/findings/protocols",
          },
          { text: "Meta and runs", link: "/reference/findings/meta-and-runs" },
          { text: "Intent", link: "/reference/findings/intent" },
        ],
      },
      { text: "Summary format", link: "/reference/summary-format" },
      { text: "Intent format", link: "/reference/intent-format" },
      { text: "IR types", link: "/reference/ir" },
      { text: "What suss reads", link: "/reference/coverage" },
      { text: "Compatibility", link: "/reference/compatibility" },
      { text: "Glossary", link: "/reference/glossary" },
      { text: "FAQ", link: "/reference/faq" },
      { text: "Changelog", link: "/reference/changelog" },
    ],
  },
  {
    text: "Why suss",
    collapsed: false,
    items: [
      { text: "The problem", link: "/why/the-problem" },
      { text: "Compared to other tools", link: "/why/compared" },
      {
        text: "Cross-boundary checking",
        link: "/why/cross-boundary-checking",
      },
      { text: "Kinds of contract", link: "/why/kinds-of-contract" },
    ],
  },
  {
    // How the pieces are built, for contributors. The pages keep their
    // theory/ URLs. Design records live in design/ at the repository
    // root instead.
    text: "How suss works",
    collapsed: true,
    items: [
      { text: "Architecture", link: "/theory/architecture" },
      {
        text: "Boundary semantics",
        link: "/theory/boundary-semantics",
      },
      { text: "Pipelines", link: "/theory/pipelines" },
      {
        text: "Value resolution",
        link: "/theory/resolving-values",
      },
      {
        text: "Protocol assumptions",
        link: "/theory/protocol-assumptions",
      },
      { text: "Prior art", link: "/theory/prior-art" },
    ],
  },
];
