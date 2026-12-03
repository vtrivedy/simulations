"""Play and resume the published fixture schedule on a single account."""
import argparse
import fcntl
import gzip
import json
import os
from pathlib import Path
import shutil
import subprocess
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runner", type=Path, default=HERE / "match-runner.js")
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--source", choices=["luna", "scripted"], default="luna")
    parser.add_argument("--transport", choices=["minecraft", "direct"], default="minecraft")
    parser.add_argument("--concurrency", type=int, default=3)
    parser.add_argument("--half-ticks", type=int, default=1200)
    parser.add_argument("--after-pid", type=int)
    return parser.parse_args()


def brief_event(log, kind, fixture, **fields):
    event = {"time": int(time.time()), "kind": kind, "fixture": fixture, **fields}
    with log.open("a") as stream:
        print(json.dumps(event), file=stream)
    print(json.dumps(event), flush=True)


def play(runs, name, command, log):
    directory = runs / ("rematch-" + name)
    tape = directory.with_suffix(".log")
    child_env = os.environ.copy()
    if "--source=luna" in command:
        cli = shutil.which("codex")
        if not cli:
            raise RuntimeError("Codex executable is unavailable")
        child_env.update(BANNER_REAL_CODEX=os.path.abspath(cli),
                         BANNER_RECORDING_DIR=str(directory),
                         PATH=str(HERE / "capture-stdin") + os.pathsep + child_env["PATH"])
    for attempt in range(1, 7):
        brief_event(log, "start", name, attempt=attempt)
        with tape.open("ab") as out:
            offset = out.tell()
            result = subprocess.run(command + ["--out=" + str(directory)], stdout=out,
                                    stderr=subprocess.STDOUT, cwd=ROOT, env=child_env, check=False)
        if result.returncode == 0:
            with gzip.open(directory / "match.json.gz") as stream:
                match = json.load(stream)
            if not match["complete"]:
                raise RuntimeError("Fixture ended before full time in " + name)
            brief_event(log, "complete", name, end=match["final"]["tick"], score=match["final"]["score"])
            return
        with tape.open("rb") as stream:
            stream.seek(offset)
            message = stream.read().decode(errors="replace")
        transient = any(s in message.lower() for s in
                        ("timed out", "connection reset", "502 bad gateway", "503 service unavailable",
                         "connection closed before", "stream disconnected", "server is currently overloaded"))
        if not transient or attempt == 6:
            brief_event(log, "needs_diagnosis", name, code=result.returncode, path=str(tape))
            raise RuntimeError("Fixture failed. Its committed states and individual receipts remain in " + str(directory))
        wait = min(300, 20 * 2 ** (attempt - 1))
        brief_event(log, "retry_after", name, seconds=wait)
        time.sleep(wait)


def main():
    args = parse_args()
    runs = args.runs.resolve()
    runs.mkdir(parents=True, exist_ok=True)
    with (runs / ".rematch-schedule.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        log = runs / "rematch-schedule.jsonl"
        if args.after_pid:
            while True:
                row = subprocess.run(["ps", "-p", str(args.after_pid), "-o", "command="],
                                     capture_output=True, text=True, check=False)
                if row.returncode or "match-runner.js" not in row.stdout or "rematch-base" not in row.stdout:
                    break
                time.sleep(10)
        shared = ["node", str(args.runner.resolve()), "--source=" + args.source,
                  "--transport=" + args.transport, "--concurrency=" + str(args.concurrency),
                  "--speed=0", "--controls=field", "--briefing=detailed", "--effort=medium"]
        for name, seed in [("base", 7141), ("lead", 7141), ("ladder", 7147)]:
            play(runs, name, shared + ["--series=yes", "--halfTicks=" + str(args.half_ticks),
                 "--seed=" + str(seed), "--leadPass=" + ("yes" if name == "lead" else "no"),
                 "--ladder=" + ("yes" if name == "ladder" else "no")], log)
        restart = "--fork=" + str(runs / "rematch-base/halftime.gz")
        donor = "--donor=" + str(runs / "rematch-ladder/halftime.gz")
        play(runs, "forget", shared + [restart, "--history=pregame", "--historyTeam=ember"], log)
        for arm in ["returning", "own", "none", "unrelated"]:
            treatment = [restart, "--subSeat=3", "--subArm=" + arm]
            if arm in ["own", "unrelated"]:
                treatment.append(donor)
            play(runs, "sub-" + arm, shared + treatment, log)


if __name__ == "__main__":
    main()
