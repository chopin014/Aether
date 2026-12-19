# Self-hosting a homeserver for Aether

Aether works with any Matrix homeserver, but it leans on a few server features more than most clients do: sliding
sync for a fast start and channel list, delayed events so a dropped caller leaves the call, and a LiveKit backend for
voice, video and screen sharing. This guide sets up [Synapse](https://element-hq.github.io/synapse/latest/) for that
use, with a reverse proxy in front and a call backend beside it.

The guide has three parts:

- [Synapse](./synapse.md): database, sliding sync, delayed events, rate limits, profile fields, caches and workers.
- [Reverse proxy](./reverse-proxy.md): nginx and Caddy in front of Synapse, and what not to change.
- [Calls](./calls.md): LiveKit, lk-jwt-service and TURN, and where each runs.

Each page shows a complete example file. Every setting in those files has a source: the upstream project's
documentation, the configuration Aether's own tests run against, or a measurement described on the page. A setting
with none of those is not in the examples.

## Layout

```mermaid
flowchart LR
    client["Aether"]
    subgraph home["Homeserver machine"]
        proxy["Reverse proxy :443<br/>example.com<br/>matrix.example.com<br/>rtc.example.com"]
        synapse["Synapse :8008"]
        pg[("PostgreSQL")]
    end
    subgraph rtc["Call machine"]
        jwt["lk-jwt-service :8080"]
        lk["LiveKit :7880<br/>ICE 7881/tcp, 7882-7889/udp"]
        turn["TURN/TLS :443<br/>turn.example.com"]
    end
    client -- HTTPS --> proxy
    proxy --> synapse
    synapse --> pg
    proxy -- private network --> jwt
    proxy -- private network --> lk
    client -- media --> lk
    client -- media when UDP is blocked --> turn
    jwt -- checks the caller --> proxy
    lk -- webhook --> jwt
```

The examples use these names. Replace them with your own:

| Name                 | Points at    | Serves                                                                  |
| -------------------- | ------------ | ----------------------------------------------------------------------- |
| `example.com`        | homeserver   | The Matrix domain (`@user:example.com`) and its `.well-known` files.    |
| `matrix.example.com` | homeserver   | Synapse, through the reverse proxy.                                     |
| `rtc.example.com`    | homeserver   | lk-jwt-service and LiveKit signalling, through the same reverse proxy.  |
| `turn.example.com`   | call machine | LiveKit's TURN/TLS on port 443, for networks that only allow HTTPS out. |

[Calls](./calls.md#placement) explains why TURN needs a machine or address of its own, and the one-machine
alternative.

## What was checked

The example files were rendered with throwaway host names, ports, secrets and a self-signed certificate, and run
together on one machine with no containers:

| Component      | Version tested |
| -------------- | -------------- |
| Synapse        | 1.165.0        |
| PostgreSQL     | 19.0           |
| nginx          | 1.31.11        |
| Caddy          | 2.11.9         |
| LiveKit        | 1.13.8         |
| lk-jwt-service | 0.7.0          |

LiveKit 1.13.8 and lk-jwt-service 0.7.0 are the versions Aether's own call tests pin. Through both proxies the run
checked that:

- `python -m synapse.config -c homeserver.yaml` reports `Config parses OK!`, and Synapse starts on PostgreSQL with it.
- `nginx -t` and `caddy validate` accept the proxy files.
- `/_matrix/client/versions` arrives over HTTP/2 and advertises sliding sync, delayed events, call transports and
  sticky events.
- An access token passes through the proxy (`/account/whoami` answers for the right user).
- A CORS preflight is answered with `Access-Control-Max-Age: 7200` and still names `Authorization` as allowed.
- A sliding sync request that waits for news holds for its full 20 seconds and returns `200`, and one woken by a new
  message 3 seconds in returns at once.
- A delayed event can be scheduled, restarted, and fires on time.
- `/rtc/transports` lists the call backend, and lk-jwt-service turns a Matrix OpenID token into a LiveKit token, which
  makes LiveKit create the call's room and send its webhook.

Measured numbers are on the pages they belong to. Not checked: call media (ICE, UDP and TURN) between real networks,
behaviour under load, and Synapse workers. These need machines with public addresses and are left to a later test.

## Test-only settings

Aether's test suites start servers with settings that make tests fast and repeatable. **They are unsafe on a public
server and are not in these examples**:

- an in-memory SQLite database;
- rate limits of 10,000 requests per second, including for delayed events;
- `LIVEKIT_FULL_ACCESS_HOMESERVERS: "*"`, which lets anyone start calls on your LiveKit;
- `LIVEKIT_INSECURE_SKIP_VERIFY_TLS`, which turns off certificate checks;
- the LiveKit key `devkey` with secret `secret`, and a LiveKit that only advertises `127.0.0.1`.

Do not turn off rate limits or authenticated media on a public server, whatever a test setup does.
