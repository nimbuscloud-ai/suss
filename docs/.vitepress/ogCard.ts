/**
 * The words on the site's social share card. The asset script draws them
 * into og.png and the site config builds og:image:alt from them, so the
 * picture and its description change together.
 *
 * The headline is the landing page's. The excerpt is the
 * misreadProviderResponse error from the landing page's product frame,
 * as `suss check` prints it, cut to the lines that fit on the card.
 */

export const OG_HEADLINE = {
  first: "Your agent changed two lines.",
  name: "suss",
  rest: " shows what they broke.",
};

export const OG_EXCERPT = {
  command: "$ suss check",
  finding: "[ERROR] misreadProviderResponse",
  message: [
    'The consumer\'s fall-through path reads "email", but the 200 body the',
    "provider sends does not include it, and neither does any other response.",
  ],
  consumerLabel: "consumer: ",
  consumer: "src/web/profile.ts::loadProfile (src/web/profile.ts:1)",
};

export const OG_IMAGE_ALT = `The suss mark and the headline "${OG_HEADLINE.first} ${OG_HEADLINE.name}${OG_HEADLINE.rest}" Below it, suss check reports ${OG_EXCERPT.finding.replace("[ERROR] ", "")} for a client that still reads "email" after the route stopped sending it.`;
