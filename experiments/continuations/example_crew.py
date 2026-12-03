"""Works can ask the fleet to unload adjacent ice cargo before spending on growth."""

from sdk import Turn, command, serve, transfer

DIRECTIONS = ((0, 0), (0, -1), (1, 0), (0, 1), (-1, 0))


def act(t: Turn):
    factories = {}
    queues = {}
    request = min(t.factories, key=lambda f: t.factories[f]["water"], default="")
    for fid, f in t.factories.items():
        if f["water"] >= 45 + f["cost"]:
            factories[fid] = 2
    target = request if t.role == "solo" else t.inbox
    if t.role != "works" and target in t.factories:
        fx, fy = t.factories[target]["pos"]
        for uid, unit in t.observation["units"]["player_0"].items():
            x, y = unit["pos"]
            ice = unit["cargo"]["ice"]
            if ice:
                for direction, (dx, dy) in enumerate(DIRECTIONS):
                    if max(abs(x + dx - fx), abs(y + dy - fy)) <= 1:
                        queues[uid] = [transfer(direction, 0, ice)]
                        break
    return command(t, factories, queues, request if t.role == "works" else "")


if __name__ == "__main__":
    serve(act)
