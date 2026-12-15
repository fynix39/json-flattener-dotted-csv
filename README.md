# json-flattener-dotted-csv

[![make.fun](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)
[![rank](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/fynix39/json-flattener-dotted-csv/rank.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)
[![reward](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/fynix39/json-flattener-dotted-csv/reward.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)

A fast flattener that turns a JSON array of nested objects into a dotted-column
CSV table, written for the make.fun bounty "Fastest Nested JSON Flattener to
Dotted CSV". The program is `main.ts`, run with Node.js 22 as `node main.ts`;
it reads the single file in `/input` and writes the matching `.out` file in
`/output`.

## How it works

- One hand-written pass over the input bytes, held as a latin1 string (one
  char per byte), so raw UTF-8 passes through untouched and `\uXXXX` escapes
  are re-encoded to UTF-8 bytes. No intermediate objects are built.
- Nested objects flatten through a path trie: each distinct key path caches
  its dotted column name and column id, so repeated shapes cost one Map
  lookup per key. A dotted key (`{"a.b": 1}`) and a nested path
  (`{"a": {"b": 2}}`) resolve to the same column.
- Numbers and array texts are copied verbatim from the input, which the
  bounty rules guarantee are already in `JSON.stringify` form (arrays modulo
  inter-token whitespace, which is stripped).
- Rows stay sparse — one (column id, finished CSV cell) pair per present
  field. Columns are sorted once in JavaScript's default UTF-16 order, each
  row's cells are ordered by column position, and the table is emitted with
  comma runs for empty cells in a single joined output string.
- CSV quoting is decided while parsing: a cell is quoted exactly when it
  holds a comma, a double quote, LF or CR, with inner quotes doubled. Lines
  end with LF, including the last; `[]` produces a single LF.

## Verification

Checked byte-for-byte against the bounty examples (including the practice
case) and against an independent naive reference implementation on several
thousand randomized inputs covering deep nesting, nested arrays, nulls,
unicode and emoji, quotes/commas/newlines in keys and values, sparse columns,
empty rows, dotted-vs-nested keys, `__proto__`, and exponent numbers.
