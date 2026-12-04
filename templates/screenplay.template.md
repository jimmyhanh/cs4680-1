<!--
TEMPLATE: screenplay.md for one project. Written by a person (no text-generation provider is configured).
Rules: docs/creative-workflow.md §2, §12.
- Every scene heading ends with its stable scene ID in brackets. The importer matches on the ID, not the heading text.
- Character cues use the character's display name; the importer maps them to CHR-* IDs through characters.json.
- Parentheticals are performance notes, not prompt text.
- After gate P4 (screenplay_locked) this file is read-only until reopened with a reason.
-->

# <Title>

**Project:** PRJ-<SLUG> · **Rev:** <n> · **Status:** draft | locked
**Logline:** <one sentence, ≤ 300 characters>
**Runtime target:** <seconds> s

## Synopsis

<One to three paragraphs: setup, turn, resolution.>

## Structure

| Beat | Act | Name | Summary | Target time (s) |
|---|---|---|---|---|
| B01 | 1 | <name> | <what changes> | 0 |
| B02 | 2 | <name> | <what changes> | <s> |
| B03 | 3 | <name> | <what changes> | <s> |

## Characters and arcs

- **<Name>** (CHR-<NAME>): wants <want>; needs <need>; ends <change>.

---

## Screenplay

FADE IN:

### INT. <LOCATION> - <TIME OF DAY> [SC010]

<Action lines in present tense. Describe only what can be seen or heard. One paragraph per visual beat; these become shots.>

**<CHARACTER NAME>**
(<parenthetical>)
<Dialogue.>

<Action.>

CUT TO:

### EXT. <LOCATION> - <TIME OF DAY> [SC020]

<Action.>

FADE OUT.

---

## Revision log

| Rev | Date | By | Summary |
|---|---|---|---|
| 1 | <YYYY-MM-DD> | <name/role> | First draft |
