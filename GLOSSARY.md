# @forge-ahead/errors

Typed failures for Atlassian Forge apps: RFC 9457 Problem Details carried in `Result` values across Forge boundaries.

## Language

### Problems

**Problem**:
An RFC 9457 Problem Details document describing one failure.
_Avoid_: error object, error payload

**Generated problem**:
A problem this package constructs, as opposed to one received from upstream. Its title and detail are always sanitised text, and it has no standard member whose value is undefined.
_Avoid_: built problem, created problem

**Upstream problem**:
A problem received from another system and passed through unchanged.
_Avoid_: foreign problem, external error

**Standard problem**:
A generated problem whose type and title come from its HTTP status.
_Avoid_: HTTP error, status error

**Domain problem**:
A generated problem whose type and title are defined by the app, independent of transport. Its status is optional.
_Avoid_: custom error, business error

**GraphQL problem**:
A generated problem for a GraphQL response that returned errors, which carries the sanitised GraphQL errors as an extension member.

### Members

**Standard member**:
One of the members RFC 9457 and this package define (type, title, status, detail, instance, timestamp, code).
_Avoid_: field, property

**Extension member**:
Any other member on a problem. Its producer owns its contents.
_Avoid_: extra field, metadata

### Untrusted text

**Sanitised text**:
Untrusted text with control characters other than newline and tab removed, and common credential shapes redacted. Sanitising it again leaves it unchanged.
_Avoid_: cleaned text, escaped text

**Instance**:
A URI the caller chooses to identify one occurrence of a failure. It is kept verbatim and never sanitised.
