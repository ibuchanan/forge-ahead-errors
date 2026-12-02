# Spec: portable ast-grep rules for import-time side effects

Status: portable specification — intended for adoption in another repository.
Contains no project-specific paths, package names or identifiers. Date: 2026-12-01.

## Purpose

Detect observable work performed merely by importing a TypeScript/JavaScript
module, so that a codebase can keep its modules side-effect-free and let bundlers
prune unused exports. This is a general guardrail: it should be copied into a
target repository's tooling as-is, with only the file globs and CI wiring adjusted.

## Rule authoring principles

ast-grep rules are CSS-like selectors over the AST. Atomic rules use `pattern`,
`kind` or `regex`; relational rules use `inside`, `has`, `follows`, `precedes`;
composite rules use `all`, `any`, `not`, `matches`. A rule object is an unordered
implicit `all`, so use `all` to fix ordering when relational rules are involved
[S1]. Relational rules accept a sub-rule for the surrounding node; `stopBy` takes
`neighbor` (default), `end` or a rule object, and is inclusive [S2]. `$VAR`
matches exactly one AST node while `$$$VAR` matches zero or more — the latter is
needed for generic type arguments and variable-length call arguments [S3]. Rules
are tested with `valid`/`invalid` fixtures in `sgconfig.yml` plus `ast-grep test`
[S4].

These are *shapes*, not package-specific names, so they survive refactors. Every
rule below was checked with `ast-grep scan` against sample fixtures; fixtures are
still recommended before enabling them as blocking checks.

## The rules

### 1. Eager collection construction at module scope

```yaml
id: no-eager-module-map
language: TypeScript
rule:
  all:
    - pattern: new Map<$$$T>()
    - inside:
        kind: program
        stopBy:
          any:
            - kind: function_declaration
            - kind: function_expression
            - kind: arrow_function
            - kind: method_definition
```

Detects a `Map` constructed at program scope, including as a static class field.
Generalise to `new Set<$$$$T>()` or `new WeakMap<$$$T>()` by changing the pattern.

### 2. Eager registration calls at module scope

```yaml
id: no-eager-registration-call
language: TypeScript
rule:
  all:
    - pattern: $REGISTRY.add($$$ARGS)
    - inside:
        kind: program
        stopBy:
          any:
            - kind: function_declaration
            - kind: function_expression
            - kind: arrow_function
            - kind: method_definition
```

Detects a top-level call to a registration-style method. Rename `add` in the
pattern to match the target codebase's registration API.

### 3. Clock or environment reads at module scope

```yaml
id: no-module-clock-read
language: TypeScript
rule:
  all:
    - any:
        - pattern: Date.now()
        - pattern: new Date()
        - pattern: process.env.$KEY
    - inside:
        kind: program
        stopBy:
          any:
            - kind: function_declaration
            - kind: function_expression
            - kind: arrow_function
            - kind: method_definition
```

Detects a clock or environment read outside any function body. Such reads make
module evaluation time-dependent and therefore observable.

### 4. Mutation of module-scope state

```yaml
id: no-module-scope-mutation
language: TypeScript
rule:
  all:
    - any:
        - pattern: $TARGET.set($$$ARGS)
        - pattern: $TARGET.push($$$ARGS)
        - pattern: $TARGET[$KEY] = $VALUE
    - inside:
        kind: program
        stopBy:
          any:
            - kind: function_declaration
            - kind: function_expression
            - kind: arrow_function
            - kind: method_definition
```

Detects writes to a collection or indexed property at program scope. Add further
mutator patterns as the target codebase's conventions require.

## Syntax traps found while validating

- The shorthand `any: [function_declaration, function_expression, ...]` is **not**
  valid ast-grep YAML. Each entry must be a rule object with `kind:`.
- `stopBy: neighbor` is too shallow: a `new Map()` inside a variable declaration
  or static field has `variable_declarator`/field nodes between it and `program`,
  so it will not match. Stopping at function boundaries instead keeps genuinely
  local constructions out of scope while still reaching the program root [S2].
- Generic arguments require the variadic form: `new Map()` does not match
  `new Map<A, B>()`; use `new Map<$$$T>()` [S3].
- A pattern like `static $FIELD = $INIT` does **not** match private fields such as
  `static #cache = ...`. Prefer rule 2 (registration call) or rule 1 (collection
  construction) to catch the same setup work.

## Adoption checklist for the target repository

- [ ] Copy the four rules into the repository's ast-grep rule directory.
- [ ] Add `valid`/`invalid` fixtures for each rule and run `ast-grep test` [S4].
- [ ] Scope `language` and file globs to the languages actually used.
- [ ] Wire `ast-grep scan` into CI as a non-blocking check first; promote to blocking once false positives are resolved.
- [ ] Document the intended escape hatch (an explicit annotation or an allow-list) for modules that must perform import-time work.

## Sources

- [S1] ast-grep, *Rule Essentials*: https://ast-grep.github.io/guide/rule-config.html
- [S2] ast-grep, *Relational Rules*: https://ast-grep.github.io/guide/rule-config/relational-rule.html
- [S3] ast-grep, *Pattern Syntax*: https://ast-grep.github.io/guide/pattern-syntax.html
- [S4] ast-grep, *Test Your Rule*: https://ast-grep.github.io/guide/test-rule.html
