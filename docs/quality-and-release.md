# Quality and release procedures

Only `https://github.com/jimmyhanh/cs4680-1.git` is authorized. Verify all push URLs before every push. Never force-push, bypass protection, or publish to hosting without the Studio Owner's authorization.

## Development and independent review

Use `feature/<topic>`, `fix/<topic>`, or `quality/<topic>` branches and a pull request to main. Isolate concurrent work in worktrees after a base commit exists. Keep PRs focused; include test commands, actual results, risks, and rollback steps.

An authorized administrator must configure main protection to require a pull request, independent approval, resolved conversations, dismissal of stale approvals, and required checks. Disable force pushes and deletion. These requirements are policy; this document does not configure GitHub protection.

The initial `Repository quality / repository-safety` workflow tests and runs path/size checks with read-only permissions and no persisted checkout credentials. It is a baseline only: it does not detect embedded secrets or prove application security. Add a maintained secret scanner and dependency audit when the dependency stack is available. Never print suspected secret values; report locations and arrange revocation through the owner.

Before website merges, the Full-Stack Engineer must supply the application, dependency lockfiles, runtime version, and reproducible lint, unit/integration test, production build, and startup commands. Add these as mandatory CI jobs with no conditional skips that report success for missing code. Cover authentication/authorization, command injection, file traversal, generation idempotency, atomic budget reservation, retry handling, and provider errors. Provider credentials must remain server-side. Automated tests use mocks and spend no generation credits.

Review functionality, architecture, performance, maintainability, and security at the PR head SHA. Record severity, file/line, reproduction, impact, and recommended correction. Return blocking findings to the Full-Stack Engineer and notify the Executive Producer through Herdr. Re-review revisions; stale approval is insufficient.

Never approve one's own implementation. If agents share `jimmyhanh`, obtain a distinct authorized reviewer or a documented independent review gate naming reviewer, exact SHA, evidence, findings, and explicit approval. A document cannot override required GitHub approvals. Merge only when actual branch protection, checks, and approvals permit it. Automatic merge is currently disabled; do not treat eligibility as established without inspecting live PR status.

## Deployment and rollback

No deployment target or hosting authorization exists. Before deployment, identify the target, owner, secret store, environment configuration, health endpoint, database migration strategy, and last known good artifact. Build the merged SHA using its lockfile; run tests and smoke-test actual startup and critical user flows without paid generation.

With owner authorization, deploy the immutable tested artifact, check health and error rates, and record SHA, artifact identifier, environment, time, and operator. On regression, restore the last known good artifact and compatible configuration; handle database recovery using a reviewed migration/backup procedure. Verify health and critical flows again. Revert source through a reviewed PR rather than rewriting history. Never automate rollback against an unspecified environment.

## Movie acceptance

Require approved storyboard, project/scene/shot IDs, asset manifest, export specification, playable media, and approved spending budget before production testing. Review character, wardrobe, environment, props, camera and narrative continuity; inspect visual artifacts, dialogue, voice, lip sync, audio, and subtitles using actual playback and appropriate visual/audio tools.

Use metadata inspection (for example ffprobe) for duration, dimensions, frame rate, codecs, and stream details, and decode/play the entire export for corruption. Metadata alone does not establish visual or audio quality. Record every finding as project ID, scene ID, shot ID, timestamp/range, critical/major/minor severity, observed defect, evidence, and requested correction. Send corrections to the Creative Director or Production Engineer via Herdr. Approve only after critical and major defects are resolved and retested; document any accepted minor defects. Keep generated media outside ordinary Git commits.
