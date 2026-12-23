/**
 * Rails, graphql-ruby and Lambda all find a Ruby method by its name, and
 * a method isn't a value that can be put somewhere else. These are the
 * ways a program gives a class a method another way than with `def`.
 */

import { indented } from "../language.js";

import type { Placed } from "../forms.js";
import type { ByHandObject } from "../parts.js";

export interface RubyMethod {
  readonly name: string;
  /** Its parameters as they are written, such as `id:`. */
  readonly parameters?: string;
  readonly body: string;
  /** The folder a module with the method is in. */
  readonly folder: string;
}

export function rubyMethod({
  name,
  parameters = "",
  body,
}: Omit<RubyMethod, "folder">): string {
  const list = parameters === "" ? "" : `(${parameters})`;
  return `def ${name}${list}\n${indented(body, "  ")}\nend`;
}

export function rubyLambda({
  parameters = "",
  body,
}: Pick<RubyMethod, "parameters" | "body">): string {
  const list = parameters === "" ? "" : `(${parameters})`;
  return `->${list} {\n${indented(body, "  ")}\n}`;
}

function rubyModule(name: string, body: string): string {
  return `module ${name}\n${indented(body, "  ")}\nend`;
}

/** A module that gives the class a method, and what the class writes after including it. */
export interface Concern {
  readonly name: string;
  readonly folder: string;
  readonly body: string;
  readonly after?: string;
}

export function inConcern({ name, folder, body, after = "" }: Concern): Placed {
  return {
    ref: `include ${name}${after}`,
    files: {
      [`${folder}/${name.toLowerCase()}`]: {
        imports: [],
        text: rubyModule(name, body),
      },
    },
  };
}

/** The module, included by a second module that the class includes. */
export function inTwoConcerns(concern: Concern): Placed {
  const { name, folder, after = "" } = concern;
  return {
    ref: `include Shared${after}`,
    files: {
      ...inConcern(concern).files,
      [`${folder}/shared`]: {
        imports: [],
        text: rubyModule("Shared", `include ${name}`),
      },
    },
  };
}

/** Each way to give a class the method, written where the class would have the `def`. */
export function methodForms(method: RubyMethod): ByHandObject["forms"] {
  const { name, folder } = method;
  const lambda = rubyLambda(method);
  const items = rubyMethod({ ...method, name: "items" });
  const concern = { name: "Items", folder, body: rubyMethod(method) };
  return {
    "another name": { ref: `${items}\n\nalias_method :${name}, :items` },
    "another file": inConcern(concern),
    "a re-export": inTwoConcerns(concern),
    "a field of an object": {
      ref: `HELD = { ${name}: ${lambda} }.freeze\n\ndefine_method(:${name}, &HELD[:${name}])`,
    },
    "a parameter of a helper": {
      ref: `def self.register(other)
  define_method(:${name}, &other)
end

register(${lambda})`,
    },
    "the return value of a function": {
      ref: `def self.make\n${indented(lambda, "  ")}\nend\n\ndefine_method(:${name}, &make)`,
    },
    "a bound method": {
      ref: `${items}\n\ndefine_method(:${name}, instance_method(:items))`,
    },
  };
}
