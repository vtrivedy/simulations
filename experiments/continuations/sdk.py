"""Player SDK. All coordinates are [x,y]. Omitted robot orders keep running."""

from dataclasses import dataclass, field


@dataclass
class Turn:
    tick: int
    role: str
    observation: dict
    factories: dict
    inbox: str = ""


@dataclass
class Reply:
    orders: dict = field(default_factory=dict)
    message: str = ""


def move(direction, ticks=1):
    """Native queue instruction. Directions are 1 north, 2 east, 3 south, 4 west."""
    return [0, direction, 0, 0, 0, ticks]


def dig(ticks=1):
    return [3, 0, 0, 0, 0, ticks]


def transfer(direction, resource, amount):
    """Resource numbers are ice 0, ore 1, water 2, metal 3 and power 4."""
    return [1, direction, resource, amount, 0, 1]


def command(turn, factory_orders, robot_queues, message=""):
    orders = {}
    if turn.role in ("solo", "works"):
        orders.update(factory_orders)
    if turn.role in ("solo", "fleet"):
        orders.update(robot_queues)
    return Reply(orders, message)


def serve(policy):
    """Run a stateful callable in one seat; keep its stdout for protocol replies."""
    import json
    import sys
    from dataclasses import asdict

    for line in sys.stdin:
        reply = policy(Turn(**json.loads(line)))
        print(json.dumps(asdict(reply), separators=(",", ":")), flush=True)
