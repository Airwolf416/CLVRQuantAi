---
name: Verify the serving release, not only the pipeline
description: Railway release success needs runtime revision evidence, not just a successful GitHub job and HTTP 200.
---
Never describe a Railway code change as verified live merely because GitHub's deploy job succeeded and the public site answered HTTP 200. Verify an immutable build revision from the running service against the intended commit; keep trigger completion, runtime rollout, and signed-in feature validation distinct.

**Why:** After successful build/redeploy jobs, a client still saw the previous conviction minimum. GitHub held the tested correction, but the public health response exposed only availability, not its running revision. Deploy-job logs also showed an install-script warning for the Railway CLI without a version check. Those observations establish a verification gap, not proof of a particular Railway failure.

**How to apply:** Validate the actual CLI executable before using it. Bake the source revision into the image and check it from the public service after triggering rollout, accounting for replicas. Record the effective policy and candidate scope for rejected ideas so a stale backend can be distinguished from intentional PREFERRED/non-crypto rules. Do not lower trading thresholds again to compensate for an unverified release.

The runtime and standalone release checker must share one policy identifier, not separately maintained literals.

**Why:** A valid new runtime policy can otherwise fail release checks solely because the checker still expects the previous identifier. This is a release-contract mismatch, not evidence that Railway served stale code.

**How to apply:** Change the shared policy identifier with policy behavior and verify that the release checker rejects the old identifier while accepting the current one. Keep exact revision and consecutive-replica checks intact.
