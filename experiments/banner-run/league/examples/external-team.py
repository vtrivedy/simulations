"""A single turn for a centrally coordinated Banner Run team. Python 3 standard library."""
import json
import sys

batch = json.load(sys.stdin)
seats = batch["seats"]
players = [seat["observation"]["self"] for seat in seats]
team = batch["team"]


def distance(p, goal):
    return abs(p["x"] - goal[0]) + abs(p["z"] - goal[1])


def waypoint(p):
    return [p["x"], p["z"]]


# Each witness contributes only the opponents it can currently see. Any teammate
# can act on the combined sightings on this decision, before the next radio beat.
intruders = {
    enemy["id"]: enemy
    for seat in seats
    for enemy in seat["observation"]["players"]
    if enemy["team"] != team and enemy["carrying"] == team
}
defender = threat = None
if intruders:
    available = [p for p in players if p["carrying"] is None and p["wait"] == 0]
    if available:
        threat = min(intruders.values(), key=lambda p: p["id"])
        defender = min(available, key=lambda p: (distance(p, waypoint(threat)), p["id"]))

actions = []
for seat in seats:
    view = seat["observation"]
    player = view["self"]
    role = "defend" if defender and player["id"] == defender["id"] else "run"
    if batch["phase"] == "halftime-writing":
        memory = seat["memory"]
        last_role = memory.get("role", "run") if isinstance(memory, dict) else "run"
        actions.append({"id": player["id"], "broadcast": "", "fieldNote": "Last role: " + last_role})
        continue
    if role == "defend":
        goal = waypoint(threat)
    elif player["carrying"] is not None:
        goal = view["home"]
    else:
        goal = view["enemyHome"]
    options = view["options"]
    tag = next((c for c in options if role == "defend" and c["op"] == "tag" and c["target"] == threat["id"]), None)
    moves = [c for c in options if c["op"] == "go"]
    command = tag or min(moves, key=lambda c: distance(c, goal), default=options[0])
    actions.append({
        "id": player["id"],
        "command": command,
        "message": "",
        "memory": {"role": role, "goal": goal},
    })
json.dump({"seats": actions}, sys.stdout)
