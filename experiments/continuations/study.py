"""Factor the two control rights while the opposing champion remains live."""

import argparse
import json
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from arena import HERE, read_tape, run, verify

ARMS = {
    "incumbent": {"solo": "incumbent"},
    "works_only": {"works": "incumbent", "fleet": "coast"},
    "fleet_only": {"works": "coast", "fleet": "incumbent"},
    "coast": {"solo": "coast"},
    "reserve": {"solo": "reserve"},
    "reserve_with_fleet": {"works": "reserve", "fleet": "incumbent"},
}


def evaluate(job):
    fixture, name, champion, dest = job
    tape = read_tape(fixture)
    verify(tape)
    branch = run(tape, ARMS[name], "incumbent", champion)
    verify(tape, branch)
    (dest / f"{fixture.name.split('.')[0]}-{name}.json").write_text(
        json.dumps(branch, separators=(",", ":"))
    )
    return {
        "seed": tape["seed"],
        "arm": name,
        "start": branch["initial"],
        "end": branch["outcome"],
        "final_sha256": branch["end"],
    }


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--champion", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--workers", type=int, default=2)
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    jobs = [
        (p, a, args.champion, args.out)
        for p in sorted((HERE / "fixtures").glob("*.json.gz"))
        for a in ARMS
    ]
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        data = list(pool.map(evaluate, jobs))
    (args.out / "results.json").write_text(json.dumps(data, indent=2) + "\n")
    print(f"{len(data)} counterfactual continuations replayed and verified")
