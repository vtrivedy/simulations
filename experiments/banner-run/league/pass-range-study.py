"""Compare two throw ranges on the same committed team movements."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def main():
    runs, output = map(Path, sys.argv[1:])
    league = Path(__file__).resolve().parent
    pinned = runs / "rematch-runtime-r1"
    reports = []
    with tempfile.TemporaryDirectory() as work:
        for distance in [4, 6]:
            directory = Path(work) / str(distance)
            shutil.copytree(pinned, directory, symlinks=True)
            runtime = directory / "experiments/banner-run/league"
            engine = runtime / "engine.js"
            source = engine.read_text()
            expression = "d >= 2 && d <= 4 && tile.kind !== 'void' && clearThrow("
            if source.count(expression) != 1:
                raise ValueError("The pinned throw range must be uniquely identifiable")
            engine.write_text(source.replace(expression, expression.replace("<= 4", f"<= {distance}")))
            for match in ["luna-field-113", "rematch-base"]:
                path = directory / "comparison.json"
                subprocess.run(["node", str(league / "throw-review.js"), str(runs / match),
                                str(path), str(runtime), "--retrofit"], check=True, stdout=subprocess.DEVNULL)
                report = json.loads(path.read_text())
                reports.append({"match": match, "range": distance, **report})
    # Preserve each comparison and the individual two-player commands in one archive.
    import gzip
    output.write_bytes(gzip.compress(json.dumps(reports).encode(), mtime=0))
    for report in reports:
        print(report["match"], report["range"], report["decisionsWithCatchChangingNextState"])


if __name__ == "__main__":
    main()
