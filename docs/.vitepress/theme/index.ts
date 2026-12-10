// The default VitePress theme, with a "Copy page as Markdown" button, the
// agent setup prompts, the diagram styles, and the site's colors and landing
// page. Diagrams are inline so they follow the theme's colors in dark mode.

import DefaultTheme from "vitepress/theme";
import { h } from "vue";

import { AgentPrompt, AgentPrompts } from "./agentPrompt.js";
import { CopyPageMarkdown } from "./copyPageMarkdown.js";
import { redirectLegacyFindingsHash } from "./findingsRedirect.js";
import { redirectLegacyPatternsHash } from "./patternsRedirect.js";
import { TableFilter } from "./tableFilter.js";

import type { Theme } from "vitepress";

import "./agentPrompt.css";
import "./brand.css";
import "./copyButton.css";
import "./copyPageMarkdown.css";
import "./coverage.css";
import "./diagrams.css";
import "./home.css";

export default {
  extends: DefaultTheme,
  Layout: () =>
    h(DefaultTheme.Layout, null, {
      "doc-before": () => h(CopyPageMarkdown),
    }),
  enhanceApp({ app, router }) {
    app.component("AgentPrompts", AgentPrompts);
    app.component("AgentPrompt", AgentPrompt);
    app.component("TableFilter", TableFilter);
    redirectLegacyFindingsHash();
    redirectLegacyPatternsHash();
    const prevAfter = router.onAfterRouteChange;
    router.onAfterRouteChange = (to) => {
      prevAfter?.(to);
      redirectLegacyFindingsHash();
      redirectLegacyPatternsHash();
    };
  },
} satisfies Theme;
