---
name: AI output evaluation boundary
description: Keep model-response parsing consistent with mandatory server-side evaluation before display or logging.
---

An AI response must not become an approved candidate merely because the browser can extract JSON from it. Mandatory evaluation and client rendering must agree on the accepted response contract.

**Why:** A server evaluator conditioned on a bare JSON prefix can skip a markdown-fenced response while a permissive browser parser still displays and logs its candidates. A catch block does not protect a branch that was never entered.

**How to apply:** Require schema validation and evaluation for every response on the protected feature, or return an explicit error. Accept only the evaluated envelope at the browser boundary. Test valid raw JSON, fenced JSON, malformed or missing candidate arrays, and evaluated passing/research envelopes behaviorally, not only with source-text assertions.
