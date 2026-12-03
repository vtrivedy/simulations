"""Hand control of an ongoing Lux match to a solo policy or two separate seats."""

import argparse
import gzip
import json
import select
import shlex
import subprocess
from contextlib import ExitStack
from dataclasses import asdict
from importlib.metadata import version
from pathlib import Path

from luxai_runner.utils import to_json
from sdk import Reply, Turn
from world import PLAYERS, advance, fingerprint, metrics, world

HERE = Path(__file__).resolve().parent


def read_tape(path):
    tape = json.loads(gzip.decompress(Path(path).read_bytes()))
    if tape["version"] != 1 or tape["engine"] != version("luxai-s2"):
        raise ValueError(
            "Replay requires the recorded Lux engine version and tape format"
        )
    return tape


def restore(tape):
    env = world(tape["seed"])
    for orders in tape["orders"][: tape["fork_step"]]:
        if advance(env, orders):
            raise ValueError("Match ended before handoff")
    check(env, tape["checks"]["fork"])
    return env


def check(env, expected):
    actual = fingerprint(env)
    if actual != expected:
        raise ValueError(
            f"State mismatch at tick {env.state.real_env_steps}: {actual} != {expected}"
        )


def verify(tape, branch=None):
    env = restore(tape)
    if branch is None:
        orders, expected = tape["orders"][tape["fork_step"] :], tape["checks"]["end"]
    else:
        if branch["start"] != tape["checks"]["fork"]:
            raise ValueError("Branch begins at a different handoff")
        if branch["initial"] != metrics(env, PLAYERS[0]):
            raise ValueError("Starting outcomes differ")
        orders, expected = [row["actions"] for row in branch["steps"]], branch["end"]
    for i, action in enumerate(orders):
        if advance(env, action) and i != len(orders) - 1:
            raise ValueError("Extra actions after episode ended")
        if (
            branch is not None
            and metrics(env, PLAYERS[0]) != branch["steps"][i]["outcome"]
        ):
            raise ValueError(f"Outcome differs at recorded action {i}")
    if env.agents and len(orders) != len(tape["orders"]) - tape["fork_step"]:
        raise ValueError("Incomplete continuation")
    check(env, expected)
    result = metrics(env, PLAYERS[0])
    recorded = tape["recorded_end"] if branch is None else branch["outcome"]
    if recorded != result:
        raise ValueError("Recomputed outcomes differ")
    return result


class Actor:
    def __init__(self, stack, argv, *, quiet=False):
        self.proc = stack.enter_context(
            subprocess.Popen(
                argv,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL if quiet else None,
                text=True,
                bufsize=1,
            )
        )
        stack.callback(self.proc.kill)

    def request(self, packet):
        self.proc.stdin.write(json.dumps(packet, separators=(",", ":")) + "\n")
        self.proc.stdin.flush()
        if not select.select([self.proc.stdout], [], [], 120)[0]:
            raise TimeoutError("Player missed its decision deadline")
        line = self.proc.stdout.readline()
        if not line:
            raise RuntimeError("Player exited before returning a decision")
        obj = json.loads(line)
        if not isinstance(obj, dict):
            raise TypeError("Player response must be a JSON object")
        return obj


class Incumbents:
    """Restore a stateful competitor's private history from observations only."""

    def __init__(self, stack, binary, seats, tape):
        self.bots = {
            p: Actor(stack, [str(binary.resolve())], quiet=True) for p in seats
        }
        env = world(tape["seed"])
        self.full = env.state.get_obs()
        self.delta = env.state.get_compressed_obs()
        for orders in tape["orders"][: tape["fork_step"]]:
            self.decide(env)
            advance(env, orders)
            self.observe(env)
        check(env, tape["checks"]["fork"])

    def observe(self, env):
        self.delta = env.state.get_change_obs(self.full)
        self.full = env.state.get_obs()

    def decide(self, env):
        obs = to_json(self.delta)
        return {
            p: bot.request(
                {
                    "obs": obs,
                    "step": env.env_steps,
                    "remainingOverageTime": 60,
                    "player": p,
                }
            )
            for p, bot in self.bots.items()
        }


def factory_panel(env):
    state = env.state
    result = {}
    for fid, fac in state.factories[PLAYERS[0]].items():
        # Compute the displayed estimate from the same public board at decision time.
        fac.cache_water_info(state.board, env.env_cfg)
        result[fid] = {
            "pos": fac.pos.pos.tolist(),
            "water": int(fac.cargo.water),
            "ice": int(fac.cargo.ice),
            "cost": int(fac.water_cost(env.env_cfg)),
            "watered_tiles": len(fac.grow_lichen_positions),
        }
    return result


def allowed(env, role):
    ids = set()
    if role in ("solo", "fleet"):
        ids.update(env.state.units[PLAYERS[0]])
    if role in ("solo", "works"):
        ids.update(env.state.factories[PLAYERS[0]])
    return ids


def dispatch(spec, turn, actor, incumbent):
    if spec == "coast":
        return Reply()
    if spec == "incumbent":
        return Reply(
            {
                k: v
                for k, v in incumbent.items()
                if turn.role == "solo"
                or k.startswith("factory_") == (turn.role == "works")
            }
        )
    if spec == "reserve":
        return Reply(
            {
                fid: 2
                for fid, f in turn.factories.items()
                if f["water"] >= 45 + f["cost"]
            }
            if turn.role != "fleet"
            else {}
        )
    return Reply(**actor.request(asdict(turn)))


def run(tape, seats, opponent, binary=None, tail=0, on_frame=None):
    horizon = len(tape["orders"]) - tape["fork_step"]
    if not 0 <= tail <= horizon:
        raise ValueError("tail is outside episode horizon")
    if set(seats) not in ({"solo"}, {"works", "fleet"}):
        raise ValueError("Use either one solo seat or the works and fleet pair")
    if opponent not in ("coast", "incumbent"):
        raise ValueError("Unknown opponent")
    native = [
        p
        for p, enabled in zip(
            PLAYERS, ("incumbent" in seats.values(), opponent == "incumbent")
        )
        if enabled
    ]
    if native and binary is None:
        raise ValueError("This arm needs --champion PATH")
    env = restore(tape)
    branch = {
        "start": tape["checks"]["fork"],
        "seed": tape["seed"],
        "roles": seats,
        "opponent": opponent,
        "tail": tail,
        "initial": metrics(env, PLAYERS[0]),
        "steps": [],
    }
    mail = {role: "" for role in seats}
    if on_frame:
        on_frame(env)
    with ExitStack() as stack:
        champs = Incumbents(stack, binary, native, tape) if native else None
        external = {
            r: Actor(stack, shlex.split(s))
            for r, s in seats.items()
            if s not in ("coast", "reserve", "incumbent")
        }
        for i in range(horizon):
            expert = champs.decide(env) if champs else {}
            panel = factory_panel(env)
            obs = to_json(env.state.get_obs()) if external else {}
            actions = {PLAYERS[0]: {}, PLAYERS[1]: expert.get(PLAYERS[1], {})}
            messages = {}
            for role, spec in seats.items():
                turn = Turn(env.state.real_env_steps, role, obs, panel, mail[role])
                reply = (
                    dispatch(spec, turn, external.get(role), expert.get(PLAYERS[0], {}))
                    if i < horizon - tail
                    else Reply()
                )
                if not isinstance(
                    reply.orders, dict
                ) or not reply.orders.keys() <= allowed(env, role):
                    raise ValueError(
                        f"{role} submitted orders outside its seat at tick {turn.tick}"
                    )
                if (
                    not isinstance(reply.message, str)
                    or len(reply.message.encode()) > 256
                ):
                    raise ValueError("Handoffs have a 256-byte limit")
                actions[PLAYERS[0]].update(reply.orders)
                messages[role] = reply.message
            if "fleet" in seats:
                mail = {"works": messages["fleet"], "fleet": messages["works"]}
            done = advance(env, actions)
            if champs:
                champs.observe(env)
            branch["steps"].append(
                {
                    "actions": actions,
                    "messages": messages,
                    "outcome": metrics(env, PLAYERS[0]),
                }
            )
            if on_frame:
                on_frame(env)
            if done:
                break
    branch.update(outcome=metrics(env, PLAYERS[0]), end=fingerprint(env))
    return branch


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("operation", choices=["play", "verify"])
    ap.add_argument("fixture", type=Path)
    ap.add_argument("--solo")
    ap.add_argument("--works")
    ap.add_argument("--fleet")
    ap.add_argument("--opponent", choices=["coast", "incumbent"], default="coast")
    ap.add_argument("--champion", type=Path)
    ap.add_argument("--tail", type=int, default=0)
    ap.add_argument("--trace", type=Path)
    args = ap.parse_args()
    tape = read_tape(args.fixture)
    if args.operation == "verify":
        branch = json.loads(args.trace.read_text()) if args.trace else None
        print(json.dumps(verify(tape, branch)))
        return
    if args.solo and (args.works or args.fleet) or bool(args.works) != bool(args.fleet):
        ap.error("Choose --solo or both --works and --fleet")
    seats = (
        {"works": args.works, "fleet": args.fleet}
        if args.works
        else {"solo": args.solo or "reserve"}
    )
    result = run(tape, seats, args.opponent, args.champion, args.tail)
    verify(tape, result)
    if args.trace:
        args.trace.parent.mkdir(parents=True, exist_ok=True)
        args.trace.write_text(json.dumps(result, separators=(",", ":")) + "\n")
    print(json.dumps(result["outcome"]))


if __name__ == "__main__":
    main()
