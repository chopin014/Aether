"""Helpers on the seeded account, using `seed.json` from seed.py.

    python3 -I account.py manifest --state <dir> --sentinel-body "<body>"
        Writes <dir>/manifest.json: joined room count, each target room's newest event as the server has it, and the
        sentinel (the newest event of the first encrypted target, which must decrypt to <body>).
    python3 -I account.py send-plain --state <dir> --count N --prefix P
        Sends N plain messages from `bot` into each unencrypted target room.
    python3 -I account.py login --state <dir> --device-id D
        Logs `spike` in as device D and prints the access token.
"""

import argparse
import json
import os
import sys
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from seed import call  # noqa: E402


def load(state):
    with open(os.path.join(state, "seed.json")) as f:
        return json.load(f)


def newest_event(hs, token, room_id):
    filter_ = json.dumps({"types": ["m.room.message", "m.room.encrypted"]})
    path = (
        f"/_matrix/client/v3/rooms/{urllib.parse.quote(room_id)}/messages?dir=b&limit=1&filter="
        + urllib.parse.quote(filter_)
    )
    chunk = call(hs, "GET", path, token)["chunk"]
    return chunk[0]["event_id"]


def manifest(args):
    seed = load(args.state)
    hs, token = seed["hs"], seed["bot"]["access_token"]
    targets = [
        {"room_id": room_id, "latest_event_id": newest_event(hs, token, room_id), "encrypted": encrypted}
        for room_id, encrypted in [(r, False) for r in seed["plain_targets"]]
        + [(r, True) for r in seed["encrypted_targets"]]
    ]
    sentinel_room = seed["encrypted_targets"][0]
    out = {
        "joined_rooms": len(seed["plain_rooms"]) + len(seed["encrypted_rooms"]),
        "targets": targets,
        "sentinel": {
            "room_id": sentinel_room,
            "event_id": newest_event(hs, token, sentinel_room),
            "body": args.sentinel_body,
        },
    }
    with open(os.path.join(args.state, "manifest.json"), "w") as f:
        json.dump(out, f, indent=2)
    print(json.dumps({"targets": len(targets), "sentinel": out["sentinel"]}))


def send_plain(args):
    seed = load(args.state)
    hs, token = seed["hs"], seed["bot"]["access_token"]
    for index, room_id in enumerate(seed["plain_targets"]):
        for m in range(args.count):
            txn = f"{args.prefix}-{index}-{m}".replace(" ", "_")
            call(
                hs,
                "PUT",
                f"/_matrix/client/v3/rooms/{urllib.parse.quote(room_id)}/send/m.room.message/{txn}",
                token,
                {"msgtype": "m.text", "body": f"{args.prefix} {m}"},
            )
    print(json.dumps({"sent": len(seed["plain_targets"]) * args.count}))


def login(args):
    seed = load(args.state)
    body = {
        "type": "m.login.password",
        "identifier": {"type": "m.id.user", "user": "spike"},
        "password": seed["password"],
        "device_id": args.device_id,
        "initial_device_display_name": "sync spike " + args.device_id,
    }
    response = call(seed["hs"], "POST", "/_matrix/client/v3/login", body=body)
    print(json.dumps({"user_id": response["user_id"], "device_id": response["device_id"],
                      "access_token": response["access_token"]}))


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("manifest")
    p.add_argument("--state", required=True)
    p.add_argument("--sentinel-body", required=True)
    p = sub.add_parser("send-plain")
    p.add_argument("--state", required=True)
    p.add_argument("--count", type=int, required=True)
    p.add_argument("--prefix", required=True)
    p = sub.add_parser("login")
    p.add_argument("--state", required=True)
    p.add_argument("--device-id", required=True)
    args = parser.parse_args()
    {"manifest": manifest, "send-plain": send_plain, "login": login}[args.command](args)


if __name__ == "__main__":
    main()
