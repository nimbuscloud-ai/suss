/**
 * Finds the places in a folder of source that list the languages suss
 * reads and leave one out.
 *
 * A place counts as a list once it has two of the languages in it: the
 * keys of an object or of a list of pairs, the entries of an array, the
 * members of a union or an interface, the tests in one `||` or `&&`, a set of
 * file suffixes, or a sentence somebody reads. A partial record counts
 * however few it has, because the typecheck accepts one with a language
 * missing. Comments and code with one language in it are left alone.
 */

import fs from "node:fs";
import path from "node:path";

import ts from "typescript";

import { LANGUAGE_LABEL, languageOfFile } from "../language.js";

import type { PackLanguage } from "@suss/ir-core";

export interface PartialListing {
  /** Relative to the folder that was scanned, with a line number. */
  at: string;
  missing: PackLanguage[];
  /** The list as it is written, or the sentence it is in, on one line. */
  text: string;
}

/** The map page's highlighter is a browser script with a name of its own for TypeScript. */
const OTHER_SPELLINGS: Readonly<Record<string, PackLanguage>> = {
  js: "typescript",
};

export function partialListingsUnder(
  folder: string,
  languages: readonly PackLanguage[],
): PartialListing[] {
  return sourceFilesUnder(folder).flatMap((file) =>
    partialListingsIn(
      path.relative(folder, file),
      fs.readFileSync(file, "utf8"),
      languages,
    ),
  );
}

export function partialListingsIn(
  file: string,
  text: string,
  languages: readonly PackLanguage[],
): PartialListing[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: PartialListing[] = [];
  const visit = (node: ts.Node): void => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    for (const list of listsIn(node, languages)) {
      const missing = languages.filter((one) => !list.listed.includes(one));
      if (missing.length > 0) {
        found.push({
          at: `${file}:${line + list.linesDown + 1}`,
          missing,
          text: list.text.replace(/\s+/g, " ").trim(),
        });
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(source);
  return found;
}

interface Listing {
  listed: PackLanguage[];
  text: string;
  /** From the first line of the node, for a sentence further down a long text. */
  linesDown: number;
}

function sourceFilesUnder(folder: string): string[] {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "__fixtures__" ? [] : sourceFilesUnder(full);
    }
    return /\.(ts|js)$/.test(entry.name) && !entry.name.endsWith(".test.ts")
      ? [full]
      : [];
  });
}

/** The lists a node is, or has in its text. */
function listsIn(node: ts.Node, languages: readonly PackLanguage[]): Listing[] {
  if (isPartialByLanguage(node)) {
    return [{ listed: [], text: node.getText(), linesDown: 0 }];
  }

  const words = wordsListedBy(node).flatMap(
    (word) => languageSpelled(word, languages) ?? [],
  );
  const lists = [
    { listed: words, text: node.getText(), linesDown: 0 },
    ...sentencesIn(node).map(({ text, linesDown }) => ({
      listed: languagesMentioned(text, languages),
      text,
      linesDown,
    })),
  ];
  return lists.filter(({ listed }) => new Set(listed).size >= 2);
}

function wordsListedBy(node: ts.Node): string[] {
  if (ts.isObjectLiteralExpression(node)) {
    return namesOf(node.properties);
  }

  if (ts.isInterfaceDeclaration(node) || ts.isTypeLiteralNode(node)) {
    return namesOf(node.members);
  }

  if (ts.isArrayLiteralExpression(node)) {
    return node.elements
      .flatMap((one) =>
        ts.isArrayLiteralExpression(one) ? one.elements.slice(0, 1) : [one],
      )
      .filter((one) => !ts.isArrayLiteralExpression(one))
      .filter((one) => !ts.isObjectLiteralExpression(one))
      .flatMap(stringsUnder);
  }

  if (ts.isUnionTypeNode(node)) {
    return node.types.flatMap((type) =>
      ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal)
        ? [type.literal.text]
        : [],
    );
  }
  return isWholeLogicalChain(node) ? stringsUnder(node) : [];
}

function namesOf(
  members: ts.NodeArray<ts.ObjectLiteralElementLike | ts.TypeElement>,
): string[] {
  return members.flatMap(({ name }) =>
    name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteral(name))
      ? [name.text]
      : [],
  );
}

const isLogical = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node) &&
  (node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
    node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken);

const isWholeLogicalChain = (node: ts.Node): boolean =>
  isLogical(node) && !isLogical(node.parent);

function stringsUnder(node: ts.Node): string[] {
  const found: string[] = [];
  const visit = (child: ts.Node): void => {
    if (ts.isStringLiteral(child)) {
      found.push(child.text);
    }
    ts.forEachChild(child, visit);
  };

  visit(node);
  return found;
}

function languageSpelled(
  word: string,
  languages: readonly PackLanguage[],
): PackLanguage | null {
  if (/^\.\w+$/.test(word)) {
    return languageOfFile(`file${word}`);
  }
  return (
    languages.find(
      (language) => language === word || LANGUAGE_LABEL[language] === word,
    ) ??
    OTHER_SPELLINGS[word] ??
    null
  );
}

/** Text somebody reads, a sentence at a time. In the help text each option starts a sentence too. */
function sentencesIn(node: ts.Node): { text: string; linesDown: number }[] {
  const isText =
    ts.isStringLiteralLike(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node);
  if (!isText) {
    return [];
  }

  let linesDown = 0;
  return node.text.split(/(?<=\.\s)|(?=\n {0,4}\S)/).map((text) => {
    const startsAt = linesDown + (text.startsWith("\n") ? 1 : 0);
    linesDown += text.split("\n").length - 1;
    return { text, linesDown: startsAt };
  });
}

/**
 * The languages a sentence mentions, as `Python` or as `python`. "go" is
 * also a verb, so in lower case it counts only beside two others, as in
 * `--lang python, ruby or go`.
 */
function languagesMentioned(
  sentence: string,
  languages: readonly PackLanguage[],
): PackLanguage[] {
  const has = (word: string): boolean =>
    new RegExp(`(?<![\\w-])${word}(?![\\w-])`).test(sentence);
  const lowerCase = languages.filter(has);
  const withoutTheVerb = lowerCase.filter((language) => language !== "go");
  const sure = withoutTheVerb.length >= 2 ? lowerCase : withoutTheVerb;
  return languages.filter(
    (language) => sure.includes(language) || has(LANGUAGE_LABEL[language]),
  );
}

function isPartialByLanguage(node: ts.Node): boolean {
  return (
    ts.isTypeReferenceNode(node) &&
    /^Partial<\s*(Readonly<\s*)?Record<\s*Language\b/.test(node.getText())
  );
}
