/**
 * The words on the site's social share card. The asset script draws them
 * into og.png and the site config builds og:image:alt from them, so the
 * picture and its description change together.
 *
 * The headline is the landing page's. Under it, the card shows what the
 * landing page's product frame shows: the two-line change, then the
 * misreadProviderResponse error `suss check` prints about it, cut to its
 * first line and the consumer so both fit at the size Slack shows the card.
 */

export const OG_HEADLINE = {
  first: "Your agent changed two lines.",
  name: "suss",
  rest: " shows what they broke.",
};

export interface DiffLine {
  sign: "-" | "+";
  code: string;
  /** The line the error below is about, marked the way the landing page marks it. */
  causesFinding: boolean;
}

export const OG_CHANGE: { title: string; path: string; lines: DiffLine[] } = {
  title: "Return deleted accounts as a 200",
  path: "src/routes/users.ts",
  lines: [
    {
      sign: "-",
      code: '    return c.json({ error: "gone" }, 410);',
      causesFinding: false,
    },
    {
      sign: "+",
      code: '    return c.json({ id: user.id, status: "deleted" });',
      causesFinding: false,
    },
    {
      sign: "-",
      code: "  return c.json({ id: user.id, name: user.name, email: user.email });",
      causesFinding: true,
    },
    {
      sign: "+",
      code: "  return c.json({ id: user.id, name: user.name });",
      causesFinding: true,
    },
  ],
};

export const OG_EXCERPT = {
  command: "$ suss check",
  finding: "[ERROR] misreadProviderResponse",
  consumerLabel: "consumer: ",
  consumer: "src/web/profile.ts::loadProfile (src/web/profile.ts:1)",
};

export const OG_IMAGE_ALT = `The suss mark and the headline "${OG_HEADLINE.first} ${OG_HEADLINE.name}${OG_HEADLINE.rest}" Below it, a two-line change to ${OG_CHANGE.path} stops sending "email", and suss check reports ${OG_EXCERPT.finding.replace("[ERROR] ", "")} for the client that still reads it.`;
