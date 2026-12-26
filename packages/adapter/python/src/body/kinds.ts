/**
 * Every kind of node in the Python grammar, by what it is to a body. A
 * test compares the lists with the grammar, so a kind that a new version
 * of the grammar adds can't go unread without anybody noticing.
 */

export const KINDS = {
  /** Each makes steps. */
  statements: [
    "assert_statement",
    "assignment",
    "augmented_assignment",
    "break_statement",
    "continue_statement",
    "delete_statement",
    "expression_statement",
    "import_from_statement",
    "import_statement",
    "raise_statement",
    "return_statement",
    "type_alias_statement",

    "class_definition",
    "decorated_definition",
    "for_statement",
    "function_definition",
    "if_statement",
    "match_statement",
    "try_statement",
    "while_statement",
    "with_statement",
  ],

  /** Each has a value, and some make steps before it. */
  expressions: [
    "attribute",
    "identifier",
    "slice",
    "subscript",

    "concatenated_string",
    "ellipsis",
    "false",
    "float",
    "integer",
    "none",
    "string",
    "true",

    "dictionary",
    "dictionary_comprehension",
    "expression_list",
    "generator_expression",
    "list",
    "list_comprehension",
    "set",
    "set_comprehension",
    "tuple",

    "await",
    "binary_operator",
    "boolean_operator",
    "call",
    "comparison_operator",
    "conditional_expression",
    "lambda",
    "named_expression",
    "not_operator",
    "parenthesized_expression",
    "unary_operator",
    "yield",

    // Types, which run in Python.
    "generic_type",
    "member_type",
    "type",
    "union_type",
  ],

  /** Each takes a value apart, as the left side of `a, b = pair` does, or a `case`. */
  patterns: [
    "as_pattern",
    "class_pattern",
    "complex_pattern",
    "dict_pattern",
    "dictionary_splat_pattern",
    "keyword_pattern",
    "list_pattern",
    "list_splat_pattern",
    "pattern_list",
    "splat_pattern",
    "tuple_pattern",
    "union_pattern",
  ],

  /** Each is read by the construct it's written in. */
  parts: [
    "aliased_import",
    "as_pattern_target",
    "block",
    "case_clause",
    "case_pattern",
    "decorator",
    "dotted_name",
    "elif_clause",
    "else_clause",
    "except_clause",
    "finally_clause",
    "import_prefix",
    "module",
    "relative_import",
    "wildcard_import",
    "with_clause",
    "with_item",

    "argument_list",
    "default_parameter",
    "keyword_argument",
    "keyword_separator",
    "lambda_parameters",
    "parameters",
    "positional_separator",
    "type_parameter",
    "typed_default_parameter",
    "typed_parameter",

    "escape_interpolation",
    "escape_sequence",
    "format_expression",
    "format_specifier",
    "interpolation",
    "string_content",
    "string_end",
    "string_start",
    "type_conversion",

    "dictionary_splat",
    "for_in_clause",
    "if_clause",
    "list_splat",
    "pair",
    "parenthesized_list_splat",
  ],

  /** None of these runs. */
  nothing: [
    "comment",
    "future_import_statement",
    "global_statement",
    "line_continuation",
    "nonlocal_statement",
    "pass_statement",
  ],
} as const;

/** The kinds that become `unknown` in a body, and why. */
export const UNREAD_KINDS = {
  constrained_type:
    "The limit in `def first[T: int]` says something about a type only.",
  splat_type: "`*Ts` is any number of types, and a body has no such value.",
  except_group_clause:
    "Several `except*` can run for one error, and a `try` in a body runs one handler.",
  print_statement: 'Python 2, as in `print "a"`.',
  exec_statement: 'Python 2, as in `exec "a = 1"`.',
  chevron: 'Python 2, as in `print >>log, "a"`.',
} as const satisfies Readonly<Record<string, string>>;
