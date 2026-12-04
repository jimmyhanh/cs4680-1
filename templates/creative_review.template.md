<!--
TEMPLATE: creative_review.md. Rendered from review records (schema $defs/review).
Rules: docs/creative-workflow.md §11. Each review approves an exact entity rev / attempt ID.
Only review media that the pipeline marked media_verified. Never review or describe media that does not exist.
-->

# Creative review: <Title> (PRJ-<SLUG>)

## Shot dailies

### RVW-<NNNN>: <SHOT ID> attempt <SC010-SH020-T01> (prompt rev <n>)
Reviewer: <name> (creative_director) · <YYYY-MM-DDThh:mm:ssZ> · **Decision:** approved | revision_requested | rejected

| Criterion | Result | Note |
|---|---|---|
| identity | pass/fail/n/a | |
| wardrobe | | |
| props | | |
| environment | | |
| camera | | |
| direction | | |
| lighting | | |
| performance | | |
| artifacts | | |
| style | | |
| technical | | |
| story | | |

**Findings**

| Scene | Shot | Attempt | Time (s) | Severity | Category | Observed | Evidence | Correction (names prompt section / parameter / reference / split) |
|---|---|---|---|---|---|---|---|---|
| SC010 | SC010-SH020 | T01 | 2.1-2.8 | critical | artifacts | <six fingers on left hand while striking match> | <frame asset id> | <constraints: add "anatomically correct hands"; action: show the hand from the back; retry with same start frame> |

## Rough-cut review: RVW-<NNNN> (assembly checksum <sha256>)

- **Pacing:** scene-by-scene planned vs actual (s); shots that outstay their beat.
- **Continuity across cuts:** <…>
- **Emotional arc:** does each scene's purpose land? <…>
- **Sound:** intelligibility, voice consistency, mix, use of silence. <…>
- **Recommendations:** trim / reorder / regenerate (→ revision_requested) / insert shot (→ new shot ID). Each one is entered as a finding above.

## Open findings summary

| Severity | Open | Resolved |
|---|---|---|
| critical | 0 | 0 |
| major | 0 | 0 |
| minor | 0 | 0 |
