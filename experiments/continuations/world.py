"""Run native Lux ticks. The host owns time, saved games and evaluation."""

import json
from hashlib import sha256

import numpy as np
from luxai_runner.utils import to_json
from luxai_s2.env import LuxAI_S2

PLAYERS = ("player_0", "player_1")


def world(seed):
    env = LuxAI_S2(verbose=0, collect_stats=True)
    env.reset(seed=seed)
    return env


def advance(env, orders):
    # The official runner turns each JSON array into an ndarray at this boundary.
    native = {
        p: {
            key: np.asarray(v) if isinstance(v, list) else v
            for key, v in orders[p].items()
        }
        for p in PLAYERS
    }
    _, rewards, terminated, truncated, _ = env.step(native)
    if any(
        value == -1000 and (env.state.real_env_steps < 0 or env.state.factories.get(p))
        for p, value in rewards.items()
    ):
        raise ValueError(f"Lux rejected an action at tick {env.env_steps}: {rewards}")
    return any(terminated.values()) or any(truncated.values())


def fingerprint(env):
    data = json.dumps(
        to_json(env.state.get_obs()), sort_keys=True, separators=(",", ":")
    )
    return sha256(data.encode()).hexdigest()


def metrics(env, player):
    state = env.state
    factories = state.factories[player]
    # Use every strain ever owned, exactly as the game's end score does.
    own = np.isin(state.board.lichen_strains, state.teams[player].factory_strains)
    return {
        "tick": state.real_env_steps,
        "factories": len(factories),
        "robots": len(state.units[player]),
        "lichen": int(state.board.lichen[own].sum()),
        "water": sum(int(f.cargo.water) for f in factories.values()),
        "ice_mined": int(
            state.stats[player]["generation"]["ice"]["HEAVY"]
            + state.stats[player]["generation"]["ice"]["LIGHT"]
        ),
    }
