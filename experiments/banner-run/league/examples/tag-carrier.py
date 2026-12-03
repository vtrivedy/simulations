"""A simple control policy that can play a full fixture through the jersey SDK."""
import json
import sys

packet = json.load(sys.stdin)
if packet["phase"] == "halftime-writing":
    reply = {"broadcast": "", "fieldNote": ""}
else:
    view = packet["observation"]
    options = view["options"]
    carrier = next((p["id"] for p in view["players"] if p["carrying"] == view["team"]), None)
    tag = next((c for c in options if c["op"] == "tag" and c["target"] == carrier), None)
    home = view["home"] if view["self"]["carrying"] is not None else view["enemyHome"]
    move = min((c for c in options if c["op"] == "go"),
               key=lambda c: abs(c["x"] - home[0]) + abs(c["z"] - home[1]), default=options[0])
    reply = {"command": tag or move, "message": "", "memory": packet["memory"]}
print(json.dumps(reply))
