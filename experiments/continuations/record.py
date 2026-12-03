"""Capture decisions of two live instances of a native Lux competition agent."""

import argparse
import gzip
import json
import subprocess
from contextlib import ExitStack
from importlib.metadata import version
from pathlib import Path

from luxai_runner.utils import to_json
from world import PLAYERS, advance, fingerprint, metrics, world


def record(binary, seed, fork, horizon, path, controller):
    env = world(seed)
    previous = env.state.get_obs()
    observation = env.state.get_compressed_obs()
    tape = {
        "version": 1,
        "engine": version("luxai-s2"),
        "seed": seed,
        "fork": fork,
        "controller": controller,
        "orders": [],
        "checks": {},
    }
    with ExitStack() as stack:
        bots = {}
        for player in PLAYERS:
            bot = stack.enter_context(
                subprocess.Popen(
                    [str(binary.resolve())],
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    text=True,
                    bufsize=1,
                )
            )
            stack.callback(bot.kill)
            bots[player] = bot
        while env.state.real_env_steps < fork + horizon:
            orders = {}
            for p, bot in bots.items():
                packet = {
                    "obs": to_json(observation),
                    "step": env.env_steps,
                    "player": p,
                    "remainingOverageTime": 60,
                }
                bot.stdin.write(json.dumps(packet) + "\n")
                bot.stdin.flush()
                line = bot.stdout.readline()
                if not line:
                    raise RuntimeError(f"{p} controller exited at step {env.env_steps}")
                orders[p] = json.loads(line)
            tape["orders"].append(orders)
            done = advance(env, orders)
            observation = env.state.get_change_obs(previous)
            previous = env.state.get_obs()
            if env.state.real_env_steps == fork:
                tape["fork_step"] = env.env_steps
                tape["checks"]["fork"] = fingerprint(env)
            if done:
                break
    if "fork_step" not in tape:
        raise ValueError("Match ended before the requested handoff")
    tape["checks"]["end"] = fingerprint(env)
    tape["recorded_end"] = metrics(env, PLAYERS[0])
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(
        gzip.compress(json.dumps(tape, separators=(",", ":")).encode(), mtime=0)
    )
    print(path, tape["recorded_end"], flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("binary", type=Path)
    ap.add_argument("path", type=Path)
    ap.add_argument(
        "--controller", required=True, help="Source and revision of the binary"
    )
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--fork", type=int, default=100)
    ap.add_argument("--horizon", type=int, default=100)
    args = ap.parse_args()
    if args.fork < 0 or args.horizon < 1:
        ap.error("fork >= 0 and horizon >= 1 required")
    record(**vars(args))
