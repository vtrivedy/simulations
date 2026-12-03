"""Test a public field report at the first natural match boundary in Lux S3."""

import argparse
import json
from hashlib import sha256
from pathlib import Path

import jax
import numpy as np
from luxai_s3.wrappers import LuxAIS3GymEnv

MOVES = ((0, 0), (0, -1), (1, 0), (0, 1), (-1, 0))
OFFSETS = (
    (0, 0),
    (1, 0),
    (0, 1),
    (-1, 0),
    (0, -1),
    (1, 1),
    (-1, -1),
    (1, -1),
    (-1, 1),
    (2, 0),
    (0, 2),
    (-2, 0),
    (0, -2),
    (2, 1),
    (1, 2),
    (-2, -1),
)


def sightings(obs):
    return {tuple(map(int, p)) for p in obs["relic_nodes"][obs["relic_nodes_mask"]]}


def pilot(obs, team, notes):
    # Each policy receives only its own native player observation.
    notes.update(sightings(obs))
    tiles = obs["map_features"]["tile_type"]
    size = tiles.shape[0]
    t = int(obs["match_steps"])
    actions = np.zeros((len(obs["units_mask"][team]), 3), dtype=np.int16)
    home = 0 if team == 0 else size - 1
    nodes = sorted(notes, key=lambda p: (abs(p[0] - home) + abs(p[1] - home), p))
    for u in np.flatnonzero(obs["units_mask"][team]):
        x, y = map(int, obs["units"]["position"][team, u])
        if nodes and u % 5 != 4:
            a, b = nodes[u % len(nodes)]
            dx, dy = OFFSETS[(u // len(nodes)) % len(OFFSETS)]
            target = (np.clip(a + dx, 0, size - 1), np.clip(b + dy, 0, size - 1))
        else:
            band = t // 24
            target = ((3 + u * 7 + band * 11) % size, (5 + u * 11 + band * 7) % size)
            if team == 1:
                target = tuple(size - 1 - c for c in target)
        if (x, y) == target:
            continue
        legal = [
            (abs(x + dx - target[0]) + abs(y + dy - target[1]), (d + u + t // 4) % 4, d)
            for d, (dx, dy) in enumerate(MOVES)
            if d
            and 0 <= x + dx < size
            and 0 <= y + dy < size
            and tiles[x + dx, y + dy] != 2
        ]
        if legal:
            actions[u, 0] = min(legal)[2]
    return actions


def digest(state, key):
    h = sha256()
    for leaf in [*jax.tree.leaves(state), jax.random.key_data(key)]:
        a = np.asarray(leaf)
        h.update(str((a.dtype, a.shape)).encode())
        h.update(a.tobytes())
    return h.hexdigest()


def trial(env, seed):
    obs, _ = env.reset(seed=seed)
    notes = [set(), set()]

    def step(visible, books):
        orders = {
            f"player_{i}": pilot(visible[f"player_{i}"], i, books[i]) for i in range(2)
        }
        return env.step(orders)[0]

    while True:
        obs = step(obs, notes)
        if int(obs["player_0"]["match_steps"]) == 0:
            break
    # Native state and key are immutable JAX values. The opponent inherits the
    # same field report in every arm and reacts afresh to each resulting world.
    # At match_steps=0 the upstream observation still contains yesterday's ships.
    # Make the common respawn tick before seating fresh pilots in match two.
    idle = {
        p: np.zeros((len(view["units_mask"][0]), 3), np.int16)
        for p, view in obs.items()
    }
    obs = env.step(idle)[0]
    state, key, entry = env.state, env.rng_key, obs
    size = obs["player_0"]["sensor_mask"].shape[0]
    arms = {
        "accurate": notes[0],
        "blank": set(),
        "displaced": {
            ((x + size // 2) % size, (y + size // 2) % size) for x, y in notes[0]
        },
    }
    out = {
        "seed": seed,
        "observed_relics": sorted(notes[0]),
        "fork": digest(state, key),
        "initial_sightings": sorted(sightings(entry["player_0"])),
        "arms": {},
    }
    for arm, book in arms.items():
        env.state, env.rng_key, obs = state, key, entry
        books = [book.copy(), notes[1].copy()]
        opening_wins = int(obs["player_0"]["team_wins"][0])
        opening_score = None
        while True:
            before = int(obs["player_0"]["team_points"][0])
            obs = step(obs, books)
            t = int(obs["player_0"]["match_steps"])
            if t == 25:
                opening_score = int(obs["player_0"]["team_points"][0])
            if t == 0:
                break
        out["arms"][arm] = {
            "points_at_25": opening_score,
            "points_before_reset": before,
            "match_won": int(obs["player_0"]["team_wins"][0]) - opening_wins,
            "end": digest(env.state, env.rng_key),
        }
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--seeds", type=int, default=8)
    ap.add_argument("--out", type=Path, required=True)
    a = ap.parse_args()
    if a.seeds < 1:
        ap.error("Use at least one seed")
    game = LuxAIS3GymEnv(numpy_output=True)
    results = [trial(game, s) for s in range(1, a.seeds + 1)]
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(json.dumps(results, indent=2) + "\n")
    print(
        [
            (
                r["seed"],
                len(r["observed_relics"]),
                [arm["points_at_25"] for arm in r["arms"].values()],
            )
            for r in results
        ]
    )
