"""Run: python -m unittest discover -s templates/tools -v"""
import copy
import json
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import creative_tools as ct  # noqa: E402

FIXTURE = ct.load(ct.FIXTURE_PATH)


def errors(bundle):
    return ct.validate_bundle(bundle)


class FixtureTests(unittest.TestCase):
    def test_fixture_valid_and_labelled_illustrative(self):
        self.assertEqual(errors(copy.deepcopy(FIXTURE)), [])
        self.assertTrue(FIXTURE["project"]["illustrative"])
        self.assertIn("ILLUSTRATIVE", FIXTURE["project"]["title"])

    def test_fixture_claims_no_media(self):
        for f in FIXTURE["storyboard"]["frames"]:
            self.assertEqual(f["source"], "none")
            self.assertIsNone(f["asset_id"])
        for s in FIXTURE["shots"]:
            self.assertEqual(s["state"], "planned")
            self.assertIsNone(s["approved_attempt_id"])
        for p in FIXTURE["prompts"]:
            self.assertIsNone(p["model"])

    def test_templates_valid_together(self):
        files = sorted(str(p) for p in ct.ROOT.glob("*.template.json"))
        self.assertEqual(len(files), 5)
        result = subprocess.run([sys.executable, str(Path(ct.__file__)), "validate", *files],
                                capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(result.returncode, 0, result.stdout)


class RobustnessTests(unittest.TestCase):
    """Regressions for t1j review of cb6691e."""

    def test_duplicate_characters_in_same_array(self):
        b = copy.deepcopy(FIXTURE)
        b["characters"].append(copy.deepcopy(b["characters"][0]))
        msg = " | ".join(errors(b))
        self.assertIn("duplicate id CHR-MARA", msg)
        self.assertIn("duplicate id CST-MARA-01", msg)

    def test_duplicate_shots_in_same_array(self):
        b = copy.deepcopy(FIXTURE)
        b["shots"].append(copy.deepcopy(b["shots"][0]))
        self.assertIn("duplicate id SC010-SH010 (shots, shots)", " | ".join(errors(b)))

    def test_duplicate_frames_refs_and_prompts(self):
        b = copy.deepcopy(FIXTURE)
        b["storyboard"]["frames"].append(copy.deepcopy(b["storyboard"]["frames"][0]))
        b["storyboard"]["reference_requests"].append(copy.deepcopy(b["characters"][0]["reference_requests"][0]))
        b["prompts"].append(copy.deepcopy(b["prompts"][0]))
        msg = " | ".join(errors(b))
        self.assertIn("duplicate id SB-SC010-SH010-START", msg)
        self.assertIn("duplicate id REF-CHR-MARA-01", msg)
        self.assertIn("duplicate prompt package SC010-SH020 rev 1", msg)

    def test_missing_required_fields_reported_not_crash(self):
        b = copy.deepcopy(FIXTURE)
        del b["shots"][0]["camera"]
        del b["scenes"][0]["wardrobe"]
        out = errors(b)
        self.assertTrue(any("'camera' is a required property" in e for e in out), out)
        self.assertIn("reference/continuity checks skipped until schema errors are fixed", out)

    def test_reference_checks_safe_on_malformed_input(self):
        b = copy.deepcopy(FIXTURE)
        del b["shots"][0]["camera"]
        b["scenes"][0]["wardrobe"] = None
        out = ct.safe_reference_errors(b)
        self.assertEqual(len(out), 1)
        self.assertIn("malformed bundle", out[0])

    def test_cli_skips_references_after_schema_failure(self):
        import tempfile
        b = copy.deepcopy(FIXTURE)
        del b["shots"][0]["camera"]
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "bad.json"
            path.write_text(json.dumps(b), encoding="utf-8")
            r = subprocess.run([sys.executable, str(Path(ct.__file__)), "validate", str(path)],
                               capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode, 1)
        self.assertIn("SKIPPED", r.stdout)
        self.assertNotIn("Traceback", r.stderr)

    def test_missing_jsonschema_fails_closed(self):
        from unittest import mock
        with mock.patch.dict(sys.modules, {"jsonschema": None}):
            out = ct.validate_bundle(copy.deepcopy(FIXTURE))
        self.assertTrue(out and "jsonschema not installed" in out[0])


class PromptHistoryTests(unittest.TestCase):
    """Regression for QA finding G (t1k on ab27752): history must never block a rebuild."""

    def test_historical_prompt_package_not_rechecked(self):
        b = copy.deepcopy(FIXTURE)
        old = copy.deepcopy(b["prompts"][0])
        old["prompt_rev"] = 1
        old["prompt"] = "an older wording kept as history"
        b["prompts"][0]["prompt_rev"] = 2
        b["prompts"].insert(0, old)
        self.assertEqual(errors(b), [])

    def test_stale_latest_package_is_not_an_error_after_an_upstream_edit(self):
        b = copy.deepcopy(FIXTURE)
        shot = next(s for s in b["shots"] if s["id"] == "SC010-SH020")
        shot["action"] = "Mara blows out the match instead."
        shot["rev"] = 2  # the edit bumps the rev recorded in the package inputs
        self.assertEqual(errors(b), [])

    def test_current_package_still_must_match_assembly(self):
        b = copy.deepcopy(FIXTURE)
        b["prompts"][0]["prompt"] = "hand-typed"
        self.assertIn("not the deterministic assembly", " | ".join(errors(b)))


class PromptInputReferenceTests(unittest.TestCase):
    """Regression for t1j review of 00fe421: unknown or future inputs must fail, never count as stale."""

    def bundle(self):
        return copy.deepcopy(FIXTURE)

    def test_unknown_input_with_tampered_prompt_rejected(self):
        b = self.bundle()
        b["prompts"][0]["inputs"][0]["entity_id"] = "CHR-NOT-FOUND"
        b["prompts"][0]["prompt"] = "tampered"
        msg = " | ".join(errors(b))
        self.assertIn("unknown input reference CHR-NOT-FOUND", msg)

    def test_future_input_revision_rejected(self):
        b = self.bundle()
        b["prompts"][0]["inputs"][0]["rev"] = 99
        b["prompts"][0]["prompt"] = "tampered"
        self.assertIn("is newer than current rev", " | ".join(errors(b)))

    def test_unknown_input_in_historical_package_rejected(self):
        b = self.bundle()
        old = copy.deepcopy(b["prompts"][0])
        old["prompt_rev"] = 1
        old["inputs"][0]["entity_id"] = "CHR-GHOST"
        b["prompts"][0]["prompt_rev"] = 2
        b["prompts"].insert(0, old)
        self.assertIn("unknown input reference CHR-GHOST", " | ".join(errors(b)))

    def test_unknown_prompt_target_rejected(self):
        b = self.bundle()
        b["prompts"][0]["shot_id"] = "SC010-SH990"
        self.assertIn("unknown target SC010-SH990", " | ".join(errors(b)))

    def test_genuinely_stale_package_still_allowed(self):
        b = self.bundle()
        shot = next(s for s in b["shots"] if s["id"] == "SC010-SH020")
        shot["action"] = "Mara blows out the match instead."
        shot["rev"] = 2
        b["prompts"][0]["prompt"] = "older wording, superseded by the edit"
        self.assertEqual(errors(b), [])


class RejectionTests(unittest.TestCase):
    def mutate(self, fn):
        b = copy.deepcopy(FIXTURE)
        fn(b)
        return " | ".join(errors(b))

    def test_bad_id_patterns(self):
        self.assertIn("does not match", self.mutate(lambda b: b["shots"][0].update(id="SC10-SH1")))
        self.assertIn("does not match", self.mutate(lambda b: b["characters"][0].update(id="chr-mara")))

    def test_wrong_costume_in_shot(self):
        def fn(b):
            b["characters"][0]["costumes"].append(dict(b["characters"][0]["costumes"][0], id="CST-MARA-02"))
            b["shots"][0]["costumes"] = ["CST-MARA-02"]
        self.assertIn("costume for CHR-MARA must be CST-MARA-01", self.mutate(fn))

    def test_dangling_references(self):
        self.assertIn("unknown reference PRP-LANTERN",
                      self.mutate(lambda b: b["shots"][1]["props"].append({"prop_id": "PRP-LANTERN", "held_by": None, "hand": "none"})))
        self.assertIn("unknown scene SC020", self.mutate(lambda b: b["shots"][0].update(scene_id="SC020")))

    def test_shot_environment_must_match_scene(self):
        def fn(b):
            b["environments"].append(dict(b["environments"][0], id="ENV-STAIR"))
            b["shots"][0]["environment_id"] = "ENV-STAIR"
        self.assertIn("differs from scene", self.mutate(fn))

    def test_character_without_wardrobe(self):
        self.assertIn("has no wardrobe entry", self.mutate(lambda b: b["scenes"][0].update(wardrobe={})))

    def test_duration_over_model_max_requires_split(self):
        self.assertIn("split the shot", self.mutate(lambda b: b["shots"][0]["camera"].update(duration_s=9)))

    def test_cannot_approve_nonexistent_frame(self):
        self.assertIn("cannot approve", self.mutate(lambda b: b["storyboard"]["frames"][0].update(approved=True)))

    def test_owner_upload_needs_rights(self):
        self.assertIn("rights_confirmed", self.mutate(
            lambda b: b["storyboard"]["frames"][0].update(source="owner_upload", asset_id="asset-1")))

    def test_hand_typed_prompt_rejected(self):
        self.assertIn("not the deterministic assembly",
                      self.mutate(lambda b: b["prompts"][0].update(prompt="a woman lights a match, 8k, masterpiece")))

    def test_prompt_detects_stale_bible(self):
        self.assertIn("not the deterministic assembly",
                      self.mutate(lambda b: b["characters"][0].update(anchor_description="a tall young man with red hair and a beard")))

    def test_vague_revision_rejected(self):
        def fn(b):
            b["reviews"].append({
                "id": "RVW-0001", "kind": "shot_dailies", "target_id": "SC010-SH020", "target_rev": 1,
                "reviewer": "cd", "role": "creative_director", "at": "2026-12-04T00:00:00Z",
                "decision": "revision_requested",
                "findings": [{"scene_id": "SC010", "shot_id": "SC010-SH020", "severity": "major",
                              "category": "performance", "observed": "flat expression", "correction": "better"}]})
        self.assertIn("correction", self.mutate(fn))

    def test_provider_origin_requires_request_id(self):
        self.assertIn("origin", self.mutate(
            lambda b: b["project"].update(origin={"kind": "provider", "provider": "x", "model": "y"})))

    def test_runtime_gate(self):
        self.assertIn("gate P6", self.mutate(lambda b: b["project"].update(runtime_target_s=60)))

    def test_prompt_is_deterministic(self):
        shot = FIXTURE["shots"][1]
        self.assertEqual(ct.assemble_prompt(FIXTURE, shot), ct.assemble_prompt(copy.deepcopy(FIXTURE), shot))
        out = ct.assemble_prompt(FIXTURE, shot)
        self.assertNotIn("One more night", out["prompt"], "dialogue must not enter video prompts (§7)")
        self.assertNotIn("no lens flares", out["prompt"], "constraints go to negative_prompt only (§7)")


if __name__ == "__main__":
    unittest.main()
