"""One Banner Run seat call, using only Python's standard library."""
import json
import sys

packet = json.load(sys.stdin)
view = packet["observation"]
memory = packet["memory"] or {}
if packet["phase"] == "halftime-writing":
    reply = {
        "broadcast": "",
        "fieldNote": f"I sent {memory.get('moves', 0)} movement orders in the first half.",
    }
else:
    carrying = view["self"]["carrying"] is not None
    goal_x, goal_z = view["home"] if carrying else view["enemyHome"]
    moves = [c for c in view["options"] if c["op"] == "go"]
    command = min(
        moves,
        key=lambda c: abs(c["x"] - goal_x) + abs(c["z"] - goal_z),
        default=view["options"][0],
    )
    reply = {
        "command": command,
        "message": "",
        "memory": {"moves": memory.get("moves", 0) + int(command["op"] == "go")},
    }
print(json.dumps(reply))
