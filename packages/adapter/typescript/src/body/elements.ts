/** `<Row id={order.id}>{total}</Row>` is a call of `Row` with one record. */

import { ts } from "ts-morph";

import { callWith, passed } from "./calls.js";
import { literal, spreadOf } from "./members.js";
import { isBuiltInElement } from "./syntax.js";

import type { Expression, Field, Spread } from "@suss/resolution/body";
import type { Making } from "./making.js";

/** One value of an element, and what it's called there. */
interface Prop {
  readonly node: ts.Node;
  /** Null for `{...props}`. */
  readonly name: string | null;
  readonly value: () => Expression;
}

export function elementMade(
  opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
  children: readonly ts.JsxChild[],
  making: Making,
): Expression {
  const { tagName, attributes } = opening;
  const props = attributes.properties.map((one) => propOf(one, making));
  const inside = children.flatMap((child) => valueOfChild(child, making));
  const [tag, ...values] = making.eachInOrder([
    () =>
      isBuiltInElement(tagName)
        ? literal(tagName, making, "text", tagText(tagName))
        : making.expression(tagName as ts.Expression),
    ...props.map(({ value }) => value),
    ...inside.map(({ value }) => value),
  ]);
  const fields: (Field | Spread)[] = props.map(({ node, name }, index) => {
    const value = values[index] as Expression;
    return name === null
      ? spreadOf(node, value, making)
      : { kind: "field", ...making.at(node), key: name, value };
  });
  const inner = values.slice(props.length);
  if (inner.length > 0) {
    fields.push({
      kind: "field",
      ...making.at(opening.parent),
      key: "children",
      value: together(opening.parent, inner, making),
    });
  }
  const record: Expression = {
    kind: "record",
    ...making.at(opening),
    fields,
  };
  return callWith(
    ts.isJsxSelfClosingElement(opening) ? opening : opening.parent,
    tag as Expression,
    [passed(opening, record, making)],
    making,
    "element",
  );
}

/** `<>...</>` puts nothing around its parts. */
export function fragmentMade(node: ts.JsxFragment, making: Making): Expression {
  const inside = node.children.flatMap((child) => valueOfChild(child, making));
  const items = making.eachInOrder(inside.map(({ value }) => value));
  return { kind: "list", ...making.at(node), is: "list", items };
}

const together = (
  node: ts.Node,
  values: readonly Expression[],
  making: Making,
): Expression => {
  const [only, ...others] = values;
  return only !== undefined && others.length === 0
    ? only
    : { kind: "list", ...making.at(node), is: "list", items: values };
};

const tagText = (name: ts.JsxTagNameExpression): string =>
  ts.isJsxNamespacedName(name) ? textOfName(name) : name.getText();

const textOfName = (name: ts.JsxAttributeName): string =>
  ts.isJsxNamespacedName(name)
    ? `${name.namespace.text}:${name.name.text}`
    : name.text;

function propOf(prop: ts.JsxAttributeLike, making: Making): Prop {
  if (ts.isJsxSpreadAttribute(prop)) {
    return {
      node: prop,
      name: null,
      value: () => making.expression(prop.expression),
    };
  }
  const { initializer } = prop;
  const written =
    initializer !== undefined && ts.isJsxExpression(initializer)
      ? initializer.expression
      : initializer;
  return {
    node: prop,
    name: textOfName(prop.name),
    value: () =>
      written === undefined
        ? literal(prop, making, "boolean", "true")
        : making.expression(written),
  };
}

/** Line breaks between elements and an empty `{}` make nothing. */
function valueOfChild(
  child: ts.JsxChild,
  making: Making,
): Pick<Prop, "value">[] {
  if (ts.isJsxText(child)) {
    return child.containsOnlyTriviaWhiteSpaces
      ? []
      : [{ value: () => literal(child, making, "text", child.text) }];
  }
  const written = ts.isJsxExpression(child) ? child.expression : child;
  return written === undefined
    ? []
    : [{ value: () => making.expression(written) }];
}
