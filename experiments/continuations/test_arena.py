import sys
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path

from arena import HERE, read_tape, run, verify


class ContinuationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tape = read_tape(HERE / "fixtures/seed1.json.gz")

    def test_recorded_continuations(self):
        for fixture in (HERE / "fixtures").glob("*.gz"):
            tape = read_tape(fixture)
            with self.subTest(fixture=fixture.name):
                self.assertEqual(verify(tape), tape["recorded_end"])

    def test_auditor_checks_intermediate_outcomes_and_completion(self):
        branch = run(self.tape, {"solo": "coast"}, "coast")
        self.assertEqual(verify(self.tape, branch), branch["outcome"])
        tampered = deepcopy(branch)
        tampered["steps"][1]["outcome"]["water"] += 1
        with self.assertRaisesRegex(ValueError, "Outcome differs"):
            verify(self.tape, tampered)
        branch["steps"].pop()
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            verify(self.tape, branch)

    def test_simultaneous_roles_and_next_tick_mail(self):
        with tempfile.TemporaryDirectory() as d:
            pilot = Path(d) / "pilot.py"
            pilot.write_text(
                "import json,sys\nfor line in sys.stdin:\n"
                " t=json.loads(line)\n"
                ' assert t["inbox"] == ("" if t["tick"]==100 else "ping")\n'
                ' print(json.dumps(dict(orders={},message="ping")), flush=True)\n'
            )
            cmd = f'{sys.executable} "{pilot}"'
            team = run(self.tape, {"works": cmd, "fleet": cmd}, "coast", tail=98)
            solo = run(self.tape, {"solo": "coast"}, "coast")
            self.assertEqual(solo["end"], team["end"])
            pilot.write_text(
                "import sys,json\nt=json.loads(input())\n"
                'print(json.dumps({"orders":{next(iter(t["factories"])):2}}),flush=True)'
            )
            with self.assertRaisesRegex(ValueError, "outside its seat"):
                run(self.tape, {"works": "coast", "fleet": cmd}, "coast")


if __name__ == "__main__":
    unittest.main()
