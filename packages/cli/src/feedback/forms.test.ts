/**
 * The GitHub forms and the helper that fills them have to agree on every
 * field id and label, and GitHub only shows a form from the default
 * branch, so a mismatch would first show up on a user's report. These
 * read the forms from the repository and check them against the links
 * and drafts the helper builds.
 */

import fs from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";
import YAML from "yaml";

import { FEEDBACK_KINDS, feedbackFor } from "./feedbackFor.js";
import { loadKnownLibraries } from "./knownLibraries.js";
import { LINK_FIELD_LABEL } from "./linkFields.js";

import type { KnownLibraries } from "./knownLibraries.js";

const GITHUB = path.resolve(__dirname, "../../../../.github");
const ISSUE_FORMS = path.join(GITHUB, "ISSUE_TEMPLATE");
const DISCUSSION_FORMS = path.join(GITHUB, "DISCUSSION_TEMPLATE");

interface FormField {
  type: string;
  id?: string;
  attributes: { label?: string };
}

interface Form {
  name?: string;
  description?: string;
  title?: string;
  labels?: string[];
  body: FormField[];
}

function readForm(file: string): Form {
  return YAML.parse(fs.readFileSync(file, "utf8")) as Form;
}

/** The form a link opens. */
function formFile(link: string): string {
  const query = new URL(link).searchParams;
  const template = query.get("template");
  return template === null
    ? path.join(DISCUSSION_FORMS, `${query.get("category")}.yml`)
    : path.join(ISSUE_FORMS, template);
}

const issueForms = fs
  .readdirSync(ISSUE_FORMS)
  .filter((file) => file.endsWith(".yml") && file !== "config.yml");
const discussionForms = fs.readdirSync(DISCUSSION_FORMS);

let known: KnownLibraries;

beforeAll(async () => {
  known = await loadKnownLibraries();
});

describe("the forms the feedback links open", () => {
  it.each(FEEDBACK_KINDS)(
    "has every field the %s link fills, as an input with the same label",
    (kind) => {
      const report = feedbackFor(
        kind,
        {
          library: "express",
          findingKind: "boundaryFieldUnknown",
          severity: "error",
        },
        known,
        { version: "0.41.0", node: "22.11.0", platform: "linux" },
      );
      const fields = readForm(formFile(report.link)).body;

      for (const filled of report.filled) {
        expect(
          fields.find((field) => field.id === filled.id),
          `${filled.id} in ${formFile(report.link)}`,
        ).toMatchObject({
          type: "input",
          attributes: { label: LINK_FIELD_LABEL[filled.id] },
        });
      }
    },
  );

  it.each(FEEDBACK_KINDS)(
    "has a field for every part of the %s draft, with the same label",
    (kind) => {
      const report = feedbackFor(kind, { library: "widgetkit" }, known);
      const fields = readForm(formFile(report.link)).body;

      for (const section of report.sections) {
        expect(
          fields.find((field) => field.id === section.id)?.attributes.label,
          `${section.id} in ${formFile(report.link)}`,
        ).toBe(section.label);
      }
    },
  );

  it.each(FEEDBACK_KINDS)(
    "starts the %s form with the title the link sends when it knows nothing",
    (kind) => {
      const report = feedbackFor(kind, {}, known);
      expect(readForm(formFile(report.link)).title).toBe(report.title);
    },
  );
});

describe("every form", () => {
  it.each([
    ...issueForms.map((file) => path.join(ISSUE_FORMS, file)),
    ...discussionForms.map((file) => path.join(DISCUSSION_FORMS, file)),
  ])("gives %s unique ids GitHub accepts", (file) => {
    const ids = readForm(file).body.flatMap((field) =>
      field.id === undefined ? [] : [field.id],
    );
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });

  it("has the keys GitHub requires for an issue form and a discussion form", () => {
    for (const file of issueForms) {
      const form = readForm(path.join(ISSUE_FORMS, file));
      expect([typeof form.name, typeof form.description]).toEqual([
        "string",
        "string",
      ]);
    }
    for (const file of discussionForms) {
      expect(
        Object.keys(readForm(path.join(DISCUSSION_FORMS, file))).sort(),
      ).toEqual(["body", "labels", "title"]);
    }
  });

  it("uses only the labels the repository has to have before the forms go live", () => {
    const labels = [...issueForms, ...discussionForms].flatMap((file) => {
      const dir = issueForms.includes(file) ? ISSUE_FORMS : DISCUSSION_FORMS;
      return readForm(path.join(dir, file)).labels ?? [];
    });
    expect([...new Set(labels)].sort()).toEqual([
      "bug",
      "crash",
      "enhancement",
      "missed bug",
      "pack request",
      "slow",
      "wrong finding",
    ]);
  });
});
