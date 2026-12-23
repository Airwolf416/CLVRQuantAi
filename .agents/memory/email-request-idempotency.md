---
name: Email request idempotency
description: Provider-level retry safety, request-byte stability and SDK compatibility pitfalls
---

Do not treat an email provider's idempotency guarantee as permanent exactly-once delivery. Ambiguous requests must stop automatic retries before the provider's retention expires and require reconciliation afterward.

**Why:** Resend retains keys for 24 hours. A retry beyond that window can send a duplicate even when its key is unchanged. Database acknowledgement can fail after the provider has already accepted the email.

**How to apply:** Preserve the first-attempt time, provider receipt and stable per-recipient key. Keep provider acceptance distinct from confirmed inbox delivery.

Freeze the original request representation across restarts and releases rather than reconstructing it from a new template or assuming JSONB preserves serialization.

**Why:** PostgreSQL JSONB reorders object keys. A provider request-body comparison can therefore differ on retry despite equivalent JSON values.

**How to apply:** Preserve exact serialized content or use an explicitly stable canonical serialization for every attempt, including the first.

Verify that request-level idempotency actually reaches the HTTP API.

**Why:** The project's installed Resend SDK accepts a second options object but predates support for idempotency; passing an unrecognized option does not send the required header.

**How to apply:** Inspect the installed SDK implementation/types or verify the outgoing header with a stub transport. Do not infer support merely because a call compiles.
