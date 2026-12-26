/**
 * Every kind of node in the Ruby grammar, by what it is to a body. A
 * test compares the lists with the grammar, so a kind that a new version
 * of the grammar adds can't go unread without anybody noticing.
 */

export const KINDS = {
  /** Each makes steps, and its value goes where somebody asks for it. */
  statements: [
    "alias",
    "assignment",
    "begin",
    "begin_block",
    "operator_assignment",
    "parenthesized_statements",
    "undef",

    "case",
    "case_match",
    "conditional",
    "if",
    "if_modifier",
    "match_pattern",
    "test_pattern",
    "unless",
    "unless_modifier",

    "break",
    "for",
    "next",
    "redo",
    "rescue_modifier",
    "retry",
    "return",
    "until",
    "until_modifier",
    "while",
    "while_modifier",

    // A `def` gives a symbol.
    "class",
    "method",
    "module",
    "singleton_class",
    "singleton_method",
  ],

  /** Each is one value in a body. `a && b` and `a&.b` are statements all the same. */
  expressions: [
    "class_variable",
    "constant",
    "element_reference",
    "encoding",
    "file",
    "global_variable",
    "identifier",
    "instance_variable",
    "line",
    "scope_resolution",
    "self",
    "super",

    "chained_string",
    "character",
    "delimited_symbol",
    "false",
    "float",
    "heredoc_beginning",
    "integer",
    "nil",
    "regex",
    "simple_symbol",
    "string",
    "subshell",
    "true",

    "array",
    "hash",
    "range",
    "right_assignment_list",
    "string_array",
    "symbol_array",

    "binary",
    "call",
    "lambda",
    "unary",
    "yield",
  ],

  /** Each takes a value apart, as the left side of `a, b = pair` does, or an `in`. */
  patterns: [
    "alternative_pattern",
    "array_pattern",
    "as_pattern",
    "destructured_left_assignment",
    "destructured_parameter",
    "expression_reference_pattern",
    "find_pattern",
    "hash_pattern",
    "keyword_pattern",
    "left_assignment_list",
    "parenthesized_pattern",
    "rest_assignment",
    "variable_reference_pattern",
  ],

  /** Each is read by the construct it's written in. */
  parts: [
    "bare_string",
    "bare_symbol",
    "escape_sequence",
    "hash_key_symbol",
    "heredoc_body",
    "heredoc_content",
    "heredoc_end",
    "interpolation",
    "pair",
    "string_content",

    "argument_list",
    "block",
    "block_argument",
    "block_body",
    "do_block",
    "forward_argument",
    "hash_splat_argument",
    "splat_argument",

    "do",
    "else",
    "elsif",
    "if_guard",
    "in",
    "in_clause",
    "pattern",
    "then",
    "unless_guard",
    "when",

    "body_statement",
    "ensure",
    "exception_variable",
    "exceptions",
    "rescue",

    "operator",
    "program",
    "setter",
    "superclass",

    "block_parameter",
    "block_parameters",
    "forward_parameter",
    "hash_splat_nil",
    "hash_splat_parameter",
    "keyword_parameter",
    "lambda_parameters",
    "method_parameters",
    "optional_parameter",
    "splat_parameter",
  ],

  /** None of these runs. */
  nothing: ["comment", "empty_statement", "uninterpreted"],
} as const;

/** The kinds that become `unknown` in a body, and why. */
export const UNREAD_KINDS = {
  complex: "`2i` isn't a decimal number.",
  rational: "`3r` isn't a decimal number.",
  end_block:
    "`END { }` runs when the process ends, and a body has no step for that.",
} as const satisfies Readonly<Record<string, string>>;
