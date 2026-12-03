"""Audit the published S2 pilot without a model login or champion binary."""

import gzip
import json

from arena import HERE, read_tape, verify

if __name__ == "__main__":
    branches = json.loads(
        gzip.decompress((HERE / "evidence/s2-branches.json.gz").read_bytes())
    )
    for p in sorted((HERE / "fixtures").glob("*.gz")):
        tape = read_tape(p)
        verify(tape)
        for name, branch in branches.items():
            if branch["seed"] == tape["seed"]:
                result = verify(tape, branch)
                print(
                    f"{name:26s} {result['factories']} factories  {result['lichen']:5} lichen"
                )
