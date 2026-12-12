/**
 * The GitHub links a feedback report opens.
 *
 * An issue form takes its fields from the query by the id each field has
 * in the form's YAML, and so does the Ideas discussion form. The link
 * never sets labels or assignees: GitHub returns 404 for a query
 * parameter the visitor has no permission for, and the forms add their
 * own labels.
 */

import type { LinkFieldId } from "./linkFields.js";

export const REPOSITORY = "https://github.com/nimbuscloud-ai/suss";

/** The discussion category library requests go to, by its slug. */
export const IDEAS_CATEGORY = "ideas";

/**
 * GitHub returns 414 for a URL past its server limit and does not say
 * what the limit is. Every browser and proxy takes a URL this long, and
 * a link here is a few hundred characters, since it has only short
 * values from lists suss keeps.
 */
export const LINK_LIMIT = 2000;

export type Prefill = ReadonlyArray<readonly [LinkFieldId, string]>;

export function issueFormLink(
  template: string,
  title: string,
  prefill: Prefill,
): string {
  return withQuery(`${REPOSITORY}/issues/new`, [
    ["template", template],
    ["title", title],
    ...prefill,
  ]);
}

export function ideasFormLink(title: string, prefill: Prefill): string {
  return withQuery(`${REPOSITORY}/discussions/new`, [
    ["category", IDEAS_CATEGORY],
    ["title", title],
    ...prefill,
  ]);
}

/** The Ideas category, searched for the library when there is one, so a person votes before asking again. */
export function ideasSearchLink(library: string | null): string {
  if (library === null) {
    return `${REPOSITORY}/discussions/categories/${IDEAS_CATEGORY}`;
  }
  return withQuery(`${REPOSITORY}/discussions`, [
    ["discussions_q", `category:Ideas ${library}`],
  ]);
}

function withQuery(
  base: string,
  entries: ReadonlyArray<readonly [string, string]>,
): string {
  return `${base}?${new URLSearchParams(entries.map(([key, value]) => [key, value])).toString()}`;
}
