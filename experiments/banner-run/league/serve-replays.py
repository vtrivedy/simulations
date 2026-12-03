"""Serve the local experiment recordings and their browser modules."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import socket


class ReplayServer(ThreadingHTTPServer):
    # A cold spectator opens several connections for modules and compressed tapes.
    request_queue_size = socket.SOMAXCONN


class ReplayHandler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=4191)
    args = parser.parse_args()
    directory = Path(__file__).resolve().parents[2]
    handler = partial(ReplayHandler, directory=str(directory))
    with ReplayServer(("127.0.0.1", args.port), handler) as server:
        print(f"http://127.0.0.1:{server.server_port}/banner-run/league/", flush=True)
        server.serve_forever()
