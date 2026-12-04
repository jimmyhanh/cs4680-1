# Creative Director: completion report

Date: 2026-12-04 · Role: Creative Director (Herdr `t1k`, labelled `role=chief-creative-director`)
Task sheet: `tasks/creative.md` · Status: **revision 1 delivered for review** (t1j findings on cb6691e addressed). No movie project is assigned yet. Nothing was generated.

## Deliverables

Branch `feature/creative-workflow`, commit `cb6691e` (parent `7a8c2d6`), worktree `../creative-workflow`. Not pushed (see Blockers).

| Path | What |
|---|---|
| `docs/creative-workflow.md` | Spec: honesty rules (§1), stable ID patterns (§2), append-only revisions + reopen + downstream `continuity_stale` invalidation (§3), project state machine P1–P15 with guards and approver roles; budget gate P9, creative gates P4/P7/P12/P13, final QA gate P15 (§4), shot state machine incl. `needs_reconciliation`, attempts, idempotency key (§5), bible and camera continuity rules (§6), deterministic prompt assembly (§7), storyboards (§8), reference requests (§9), computed estimate with unknown-price handling and pilot subset (§10), review rubric, revision instructions, rough-cut and final QA criteria (§11), deliverable ↔ record mapping (§12) |
| `templates/schemas/creative.schema.json` | JSON Schema 2020-12 contract for every creative record (ID regexes, enums, required fields, `origin` provenance) |
| `templates/*.template.{md,json}` | screenplay, story_bible, characters, scenes, shot_list, storyboard_manifest, higgsfield_prompts, creative_review |
| `templates/fixtures/illustrative-project.json` | One small **illustrative** project (`illustrative: true`, title says so, all frames `source: none`, no models, no media) |
| `templates/tools/creative_tools.py` | Reference validator (schema per file + merged cross-file and continuity checks) and reference §7 `assemble_prompt` |
| `templates/tools/test_creative_tools.py` | 17 tests: fixture valid and unclaimed; templates valid together; rejections for bad IDs, wrong costume, dangling refs, env mismatch, missing wardrobe, over-long shot, approving a non-existent frame, upload without rights, hand-typed prompt, stale bible, vague revision, provider origin without request ID, runtime gate; dialogue and constraints kept out of the positive prompt |

## Revision 1: t1j review of cb6691e

| Finding | Fix | Regression test |
|---|---|---|
| Duplicate IDs within one array were collapsed by dict/set before detection | `duplicate_errors` reads raw arrays: characters, costumes, voices, props, environments, scenes, shots, storyboard frames, all reference requests, reviews; also duplicate written boards and prompt packages (shot + rev) | `test_duplicate_characters_in_same_array`, `test_duplicate_shots_in_same_array`, `test_duplicate_frames_refs_and_prompts` |
| Reference checks ran after schema failure; missing required fields crashed (`KeyError`) | `validate_bundle` = schema, then references only if schema-valid. CLI prints `SKIPPED` and exits 1 after any schema failure. `safe_reference_errors` turns unexpected malformed input into an error line instead of a crash | `test_missing_required_fields_reported_not_crash`, `test_reference_checks_safe_on_malformed_input`, `test_cli_skips_references_after_schema_failure` |
| Unpinned jsonschema | `templates/tools/requirements.txt` pins jsonschema 4.25.1 and its 5 dependencies; installed into a clean venv and ran the suite: OK | `test_missing_jsonschema_fails_closed` (missing library is a validation failure, never a silent pass) |

I confirmed both bugs against the old code: old `reference_errors` returned no duplicate errors for duplicated characters/shots, and raised `KeyError: 'camera'` on a shot missing `camera`.

## Verification (actual results)

- Revision 1: `python -m unittest discover -s templates/tools`: **24 tests OK** (system Python and clean venv from `requirements.txt`). Template set and fixture validate PASS.

- Initial (cb6691e): 17 tests OK.
- `python templates/tools/creative_tools.py validate templates/*.template.json`: 5 files schema PASS, cross-file PASS.
- `python templates/tools/creative_tools.py validate templates/fixtures/illustrative-project.json`: PASS.
- `python scripts/check_repository.py` (after staging): PASS. `python -m unittest discover -s tests`: OK.
- The tests found and I fixed two real defects during development: a validator crash on dangling references, and fixture runtime outside the P6 tolerance.

## Coordination

- `t1q` accepted the ID/revision/state contract (IDs stored as immutable `code`; `SC010-SH020` format, not `SC001_SH001`). The ambiguous-submit state is named `needs_reconciliation` to match t1q. **For t1q:** additional shot state `provider_failed`; project side states `on_hold` and `cancelled`; JSON `id` = DB `code`. Mirror `templates/schemas/creative.schema.json` in Zod; the server prompt builder must reproduce the fixture's `prompts[0].prompt` byte for byte.
- `t1m` (via t1j) accepted. The pipeline owns model choice, live schema validation, prices (§10) and `media_verified` tolerances.
- **For t1r:** CI runs only `tests/`. Please add `python -m unittest discover -s templates/tools` with `pip install jsonschema`, or tell me where you want the tests.

## Gaps and blockers

- **No text-generation provider** is configured or approved. All screenplay, bible and prompt text is human-authored through the templates and editors, and is labelled `origin: human|template`. Owner decision needed if a provider is wanted.
- **No voice integration** has been verified: `provider_voice_ref` stays null.
- **Push blocked:** default Git transport fails TLS. `gh` is authenticated as `jimmyhanh`. I did not use the schannel workaround without t1j/Owner approval. Commit is local only; no PR.
- Owner to confirm the `max_attempts` default of 3 and `expected_attempts` of 2 used in estimates.
- No movie brief is assigned. The film deliverables (screenplay.md … creative_review.md) are templates only until a project exists.

## Independent review of t1j commit 8aea095 (requested)

Reviewed exact SHA `8aea0950a448fdf0fec0057bfa40322c6c5de5fe` (6 files, parent 7a8c2d6) in a detached worktree. `registry.json` parses; `tests/` OK; `check_repository.py` PASS. **Verdict: approve. No critical or major findings.** Minor:

1. `AGENTS.md:9` commits a user-specific absolute path (`C:/Users/<user>/AppData/...hc.exe`). It works only on this machine and exposes the local username. Suggest "`hc` (herdr-core ≥ 0.1.23); locate with the installed path or `HC_BIN`".
2. `output/registry.json` blocker "GitHub CLI authentication invalid in sandbox" is stale from my session: `gh auth status` shows logged in as `jimmyhanh`, and `gh repo view` works. "Git TLS certificate verification fails" is true only for the default OpenSSL backend (t1q reports schannel succeeds). A committed snapshot will drift: add an `as_of` date, or keep live status out of Git.
3. Path mismatches: `tasks/quality.md` names `docs/quality.md`, but QA's existing file is `docs/quality-and-release.md`; `tasks/production.md` names `docs/integrations.md` while t1q proposed `docs/integrations/**`. Pick one each.
4. `AGENTS.md` does not say whether `tasks/*.done.md` reports are committed or kept local, or who reviews Executive Producer changes (implied by this request). One line each would remove ambiguity.
