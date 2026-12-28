"""Seeds a test homeserver with the benchmark account and writes what the runs need to know about it.

    python3 -I seed.py --hs http://127.0.0.1:18760 --secret <registration shared secret> --out <state dir> \
        [--rooms 500] [--encrypted 50] [--messages 15]

Users: `spike` (the measured account; each arm logs in as its own device) and `bot` (sends everything). `spike`
creates every room and invites `bot`; `bot` joins and sends plain messages into the unencrypted rooms. Encrypted rooms
get their messages from a real crypto device afterwards (`sync-spike send`), so they hold real m.room.encrypted events.

Writes `<out>/seed.json`: credentials, plain and encrypted room IDs, and the 20 target rooms (10 of each).
"""

import argparse
import concurrent.futures
import hashlib
import hmac
import json
import os
import urllib.error
import urllib.parse
import urllib.request

PASSWORD = "spike-password"


def call(hs, method, path, token=None, body=None):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(hs + path, data=data, method=method)
    request.add_header("content-type", "application/json")
    if token:
        request.add_header("authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            return json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"{method} {path}: {error.code} {error.read()[:300]!r}") from None


def register(hs, secret, user):
    nonce = call(hs, "GET", "/_synapse/admin/v1/register")["nonce"]
    mac = hmac.new(secret.encode(), digestmod=hashlib.sha1)
    mac.update(b"\x00".join([nonce.encode(), user.encode(), PASSWORD.encode(), b"notadmin"]))
    body = {"nonce": nonce, "username": user, "password": PASSWORD, "admin": False, "mac": mac.hexdigest()}
    return call(hs, "POST", "/_synapse/admin/v1/register", body=body)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--hs", required=True)
    parser.add_argument("--secret", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--rooms", type=int, default=500)
    parser.add_argument("--encrypted", type=int, default=50)
    parser.add_argument("--messages", type=int, default=15)
    args = parser.parse_args()
    hs = args.hs.rstrip("/")
    os.makedirs(args.out, exist_ok=True)

    spike = register(hs, args.secret, "spike")
    bot = register(hs, args.secret, "bot")
    spike_token, bot_token = spike["access_token"], bot["access_token"]
    bot_id = bot["user_id"]

    def make_room(i):
        encrypted = i < args.encrypted
        body = {
            "name": f"{'secret' if encrypted else 'room'} {i:03d}",
            "preset": "private_chat",
            "invite": [bot_id],
        }
        if encrypted:
            body["initial_state"] = [
                {"type": "m.room.encryption", "state_key": "", "content": {"algorithm": "m.megolm.v1.aes-sha2"}}
            ]
        room_id = call(hs, "POST", "/_matrix/client/v3/createRoom", spike_token, body)["room_id"]
        call(hs, "POST", f"/_matrix/client/v3/rooms/{urllib.parse.quote(room_id)}/join", bot_token, {})
        return i, room_id, encrypted

    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        rooms = sorted(pool.map(make_room, range(args.rooms)))
    encrypted_rooms = [r for _, r, e in rooms if e]
    plain_rooms = [r for _, r, e in rooms if not e]
    print(f"created {len(rooms)} rooms ({len(encrypted_rooms)} encrypted)", flush=True)

    def fill(room_index):
        index, room_id = room_index
        for m in range(args.messages):
            txn = f"seed-{index}-{m}"
            call(
                hs,
                "PUT",
                f"/_matrix/client/v3/rooms/{urllib.parse.quote(room_id)}/send/m.room.message/{txn}",
                bot_token,
                {"msgtype": "m.text", "body": f"seed message {m} in room {index}"},
            )

    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        list(pool.map(fill, enumerate(plain_rooms)))
    print(f"sent {len(plain_rooms) * args.messages} plain messages", flush=True)

    seed = {
        "hs": hs,
        "password": PASSWORD,
        "spike": {"user_id": spike["user_id"]},
        "bot": {"user_id": bot_id, "access_token": bot_token},
        "plain_rooms": plain_rooms,
        "encrypted_rooms": encrypted_rooms,
        # Spread the targets over the account, not only its newest rooms.
        "plain_targets": plain_rooms[:: max(1, len(plain_rooms) // 10)][:10],
        "encrypted_targets": encrypted_rooms[:: max(1, len(encrypted_rooms) // 10)][:10],
    }
    with open(os.path.join(args.out, "seed.json"), "w") as f:
        json.dump(seed, f, indent=2)
    with open(os.path.join(args.out, "encrypted_rooms.json"), "w") as f:
        json.dump(encrypted_rooms, f)
    with open(os.path.join(args.out, "encrypted_targets.json"), "w") as f:
        json.dump(seed["encrypted_targets"], f)
    print("seed written", flush=True)


if __name__ == "__main__":
    main()
