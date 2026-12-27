<!-- markdownlint-disable MD041 -->

<!--
Shared title and body rules: CONTRIBUTING.md, Issue and PR titles and bodies.

Summary: 1-3 bullets, one behavior change each and why the old one was wrong.
More than three, split the pull request.

CI owns formatting, lint, type-check, audit, doc links, workflow linting and
security scanning, build, and the test suites: leave them out of the body. Run
the repository's check command locally instead.

Evidence: use Before and After for observed behavior and Checks for the
verification you ran. Tick a checkbox after the check passes.

Review findings: list findings and how each was resolved.

Merge Danger: fill in Door (what this merge opens up) and Blast Radius (what
could be affected if it is wrong).

Add "## Breaking Changes" or "## Notes" only when needed.
-->

## Summary

-

## Evidence

- Before:
- After:
- Checks:

## Review findings

## Merge Danger

**Door:**

**Blast Radius:**

## Checklist

- [ ] Repository check command passes.
- [ ] Schema, SQL, prose, and JSON examples agree within the changed contract; superseded
      sections are marked pending.
- [ ] New terms have glossary entries.
- [ ] PR description re-read after the final review round.
