"""Exercise the actual backup guard against changing production inventories."""
import json
from pathlib import Path
import subprocess
import unittest

SCRIPT = (Path(__file__).parents[1] / "backup").read_text()


def between(start, end):
    _, found, rest = SCRIPT.partition(start)
    assert found, f"backup no longer contains {start!r}"
    body, found, _ = rest.partition(end)
    assert found, f"backup no longer contains {end!r} after {start!r}"
    return body


RECOVERABLE_IMAGE = between("  recoverable_image='", "\n  '\n")
GATE = RECOVERABLE_IMAGE + between("jq -e \"$recoverable_image\"'", "' <<< \"$response\" >/dev/null")
OFFENDERS = RECOVERABLE_IMAGE + between("unrecoverable=\"$(jq -r \"$recoverable_image\"'", "' <<< \"$response\" 2>/dev/null")
UNEXPECTED_RUNNING = between(
    'unexpected_running="$(jq -r --argjson running "$running_deployments" \'', '\' <<< "$response")"')
MISSING_IMAGES = between(
    'missing_images="$(jq -r --argjson running "$running_deployments" \'', '\' <<< "$response")"')


def jq(*args, data):
    return subprocess.run(["jq", *args], input=json.dumps(data), text=True, capture_output=True)


class InventoryTests(unittest.TestCase):
    def inventory(self, count):
        return {"expected": count, "images": [{
            "deploymentId": str(i), "recoverable": True,
            "reference": "ghcr.io/example/app@sha256:" + "a" * 64,
            "digest": "sha256:" + "a" * 64, "platform": "linux/amd64",
            "imageSizeBytes": 1024, "environmentHmacSha256": "b" * 64,
            "environmentCipher": {"encrypted": "x", "iv": "y", "authTag": "z"},
            "domain": "app.example.com",
        } for i in range(count)]}

    def accepts(self, data):
        return jq("-e", GATE, data=data).returncode == 0

    def offenders(self, data):
        result = jq("-r", OFFENDERS, data=data)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.strip()

    def test_growth_and_removal_need_no_configuration_change(self):
        for count in (1, 13, 14, 16, 40):
            self.assertTrue(self.accepts(self.inventory(count)), count)
        self.assertNotIn("DR_EXPECTED_FORGE_DEPLOYMENTS", SCRIPT)

    def test_incomplete_or_unrecoverable_inventory_is_rejected(self):
        for field, value in (("digest", None), ("recoverable", False), ("environmentCipher", None), ("imageSizeBytes", 0)):
            data = self.inventory(16)
            data["images"][-1][field] = value
            self.assertFalse(self.accepts(data), field)
        data = self.inventory(16)
        data["images"].pop()
        self.assertFalse(self.accepts(data))
        data = self.inventory(16)
        data["images"][-1]["deploymentId"] = "0"
        self.assertFalse(self.accepts(data))

    def test_offender_list_names_every_image_the_gate_refuses(self):
        self.assertEqual(self.offenders(self.inventory(3)), "")
        for field, value in (("digest", None), ("recoverable", False), ("environmentCipher", None),
                             ("imageSizeBytes", 0), ("platform", "linux/arm64"), ("domain", "localhost")):
            data = self.inventory(3)
            data["images"][1][field] = value
            data["images"][1]["service"] = "web"
            self.assertFalse(self.accepts(data), field)
            self.assertEqual(self.offenders(data), "web (1)", field)

    def compare(self, inventory, running):
        """Runs both halves of the running-container comparison; empty output means accept."""
        outputs = []
        for program in (UNEXPECTED_RUNNING, MISSING_IMAGES):
            result = subprocess.run(
                ["jq", "-r", "--argjson", "running", json.dumps(sorted(running)), program],
                input=json.dumps(inventory), text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            outputs.append(result.stdout.strip())
        return outputs[0], outputs[1]

    @staticmethod
    def image(deployment_id, target_id, service=None):
        return {"service": service or f"svc-{deployment_id}", "deploymentId": deployment_id, "targetId": target_id}

    @staticmethod
    def moving(deployment_id, target_id):
        return {"deploymentId": deployment_id, "targetId": target_id}

    def test_mismatch_stops_name_their_side(self):
        self.assertIn("running but unknown: ${unexpected_running}", SCRIPT)
        self.assertIn("recorded but not running: ${missing_images}", SCRIPT)

    def test_running_set_equal_to_images_with_nothing_moving_is_accepted(self):
        inventory = {"expected": 2, "images": [self.image("a1", "t1"), self.image("b1", "t2")], "transitioning": []}
        self.assertEqual(self.compare(inventory, ["a1", "b1"]), ("", ""))

    def test_new_container_beside_the_old_one_is_accepted_while_it_is_transitioning(self):
        inventory = {"expected": 1, "images": [self.image("old", "t1")], "transitioning": [self.moving("new", "t1")]}
        self.assertEqual(self.compare(inventory, ["old", "new"]), ("", ""))

    def test_old_image_already_reaped_is_accepted_while_its_target_is_transitioning(self):
        inventory = {"expected": 1, "images": [self.image("old", "t1")], "transitioning": [self.moving("new", "t1")]}
        self.assertEqual(self.compare(inventory, ["new"]), ("", ""))

    def test_a_running_id_that_is_neither_image_nor_transitioning_stops(self):
        inventory = {"expected": 1, "images": [self.image("old", "t1")], "transitioning": []}
        unexpected, missing = self.compare(inventory, ["old", "stranger"])
        self.assertIn("stranger", unexpected)
        self.assertNotIn("old", unexpected)
        self.assertEqual(missing, "")

    def test_another_targets_transition_does_not_excuse_an_unknown_container(self):
        inventory = {"expected": 1, "images": [self.image("a1", "t1")], "transitioning": [self.moving("b2", "t2")]}
        unexpected, _ = self.compare(inventory, ["a1", "b2", "stranger"])
        self.assertIn("stranger", unexpected)
        self.assertNotIn("a1", unexpected)
        self.assertNotIn("b2", unexpected)

    def test_an_image_not_running_with_nothing_moving_on_its_target_stops_naming_service_and_id(self):
        inventory = {"expected": 2, "images": [self.image("a1", "t1", "web"), self.image("b1", "t2", "api")],
                     "transitioning": [self.moving("b2", "t2")]}
        unexpected, missing = self.compare(inventory, ["b2"])
        self.assertEqual(unexpected, "")
        self.assertIn("web", missing)
        self.assertIn("a1", missing)
        self.assertNotIn("api", missing)
        self.assertNotIn("b1", missing)

    def test_an_inventory_without_transitioning_is_compared_strictly(self):
        inventory = {"expected": 16, "images": [self.image(str(i), f"t{i}") for i in range(16)]}
        self.assertEqual(self.compare(inventory, [str(i) for i in range(16)]), ("", ""))
        unexpected, missing = self.compare(inventory, [str(i) for i in range(17)])
        self.assertIn("16", unexpected)
        self.assertEqual(missing, "")
        unexpected, missing = self.compare(inventory, [str(i) for i in range(15)])
        self.assertEqual(unexpected, "")
        self.assertIn("svc-15", missing)
        self.assertIn("15", missing)

    def test_control_plane_inventory_aggregates_matching_databases(self):
        self.assertIn("map(.deployments) | add", SCRIPT)
        records = [
            {"database": "denizcloud", "deployments": [{"deploymentId": "a"}]},
            {"database": "denizcloud_auth_test", "deployments": []},
            {"database": "denizcloud_shard", "deployments": [{"deploymentId": "b"}]},
        ]
        result = subprocess.run(
            ["jq", "-s", "map(.deployments) | add | sort_by(.deploymentId)"],
            input="\n".join(json.dumps(record) for record in records),
            text=True,
            capture_output=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), [{"deploymentId": "a"}, {"deploymentId": "b"}])


if __name__ == "__main__":
    unittest.main()
