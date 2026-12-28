# Calls

Aether's voice channels, calls and screen sharing run on [MatrixRTC](https://github.com/matrix-org/matrix-spec-proposals/pull/4143)
with a [LiveKit](https://docs.livekit.io/) server (an SFU) carrying the media. Three pieces make up the backend:

- **LiveKit** forwards each person's audio and video to the others.
- **[lk-jwt-service](https://github.com/element-hq/lk-jwt-service)** checks that a caller really is a user of your
  homeserver and hands out the LiveKit token to join.
- **TURN**, built into LiveKit, relays media for networks that block everything but HTTPS.

Synapse tells clients where the backend is through `matrix_rtc` in `homeserver.yaml` (see [Synapse](./synapse.md)),
and `example.com/.well-known/matrix/client` says it again for clients that read it from there (see
[Reverse proxy](./reverse-proxy.md)).

The examples are for LiveKit 1.13 and lk-jwt-service 0.7, the versions Aether's call tests pin, with lk-jwt-service
in its standalone mode: clients send it a Matrix OpenID token and it checks that token with the homeserver.

## Placement

LiveKit needs a public IP address, and its media ports are reached directly, not through the reverse proxy. The
example puts LiveKit and lk-jwt-service on a call machine of their own, reached from the homeserver's reverse proxy
over a private network (`10.0.0.2` in the examples):

| Port               | On                         | For                                                                 |
| ------------------ | -------------------------- | ------------------------------------------------------------------- |
| 443/tcp            | homeserver (reverse proxy) | `rtc.example.com`: lk-jwt-service and LiveKit signalling, over TLS. |
| 7880/tcp (private) | call machine               | LiveKit signalling, from the reverse proxy only.                    |
| 8080/tcp (private) | call machine               | lk-jwt-service, from the reverse proxy and LiveKit's webhook only.  |
| 7881/tcp           | call machine               | Media over TCP, when UDP is blocked.                                |
| 7882-7889/udp      | call machine               | Media.                                                              |
| 443/tcp            | call machine               | `turn.example.com`: TURN/TLS, when only HTTPS gets out.             |
| 3478/udp           | call machine               | TURN over UDP.                                                      |

These follow LiveKit's [ports and firewall](https://docs.livekit.io/transport/self-hosting/ports-firewall/) guide:
signalling (7880) "should be placed behind a load balancer that can terminate SSL", while the media ports cannot
sit behind a proxy or TLS. Its [deployment guide](https://docs.livekit.io/transport/self-hosting/deployment) says
TURN needs "a separate TURN domain and SSL cert", and LiveKit's sample configuration says TURN/TLS "must be set to
443" when no load balancer sits in front of it.

TURN/TLS has to be reachable on port 443: LiveKit 1.13.8 always tells clients to use
`turns:turn.example.com:443`, whatever `turn.tls_port` says, so moving it to another port breaks TURN/TLS. It also
cannot share an address with a reverse proxy on 443. By default LiveKit listens for TURN on every address of its
machine; the top-level `bind_addresses` covers signalling only. If the call machine also runs the reverse proxy,
give it a second public IP address for `turn.example.com`, list that address under `turn.bind_addresses` in
`livekit.yaml`, and bind the reverse proxy's port 443 to the other address only (`listen 203.0.113.10:443` in nginx,
`bind 203.0.113.10` in the Caddy site block).

## LiveKit

<<< @/self-hosting/examples/livekit.yaml

- `rtc.udp_port: 7882-7889` sends all UDP media through a few known ports. LiveKit's sample configuration
  recommends "a range of ports greater or equal to the number of vCPUs on the machine"; size the range to yours,
  and open the same range in the firewall.
- `rtc.use_external_ip: true` makes LiveKit find its public address over STUN, which suits cloud machines whose
  public address is not on a network interface. If that address comes out wrong, set `use_external_ip: false` and
  `node_ip` to the public address.
- `room.auto_create: false` is required by lk-jwt-service's own warning: otherwise LiveKit creates a room for anyone
  with a token, whatever lk-jwt-service decides.
- The webhook tells lk-jwt-service when a participant drops off. LiveKit signs it with the named API key, which must
  be the one lk-jwt-service uses.
- TURN needs a certificate for `turn.example.com`. Restart LiveKit after renewing it.

Make the key file with `livekit-server generate-keys` and write it as one `name: secret` line, `aether: <secret>`
here, readable only by the services' user. Do not reuse a key from an example or a test setup.

## lk-jwt-service

<<< @/self-hosting/examples/lk-jwt-service.env{ini}

- `LIVEKIT_FULL_ACCESS_HOMESERVERS` names the homeservers whose users may start calls on your LiveKit. Users from
  other servers can still join calls that are already running. Aether's tests use `*`; on a public server that lets
  anyone use your LiveKit, so name only your own server.
- lk-jwt-service checks a caller's OpenID token over the homeserver's federation API, which is why Synapse's listener
  serves the `federation` resource and `example.com/.well-known/matrix/server` points at the homeserver. The check
  needs a trusted certificate; `LIVEKIT_INSECURE_SKIP_VERIFY_TLS`, which Aether's tests set, is for tests only.
- Without `LIVEKIT_REDIS_URL`, lk-jwt-service keeps its state in memory and forgets it on restart. Add Redis if you
  rely on lk-jwt-service sending leave events for dropped participants.

## Check your call backend

```sh
# Synapse lists the call backend (needs an access token)
curl -s -H "Authorization: Bearer $TOKEN" \
    https://matrix.example.com/_matrix/client/unstable/org.matrix.msc4143/rtc/transports

# lk-jwt-service is up
curl -s -o /dev/null -w '%{http_code}\n' https://rtc.example.com/livekit/jwt/healthz

# LiveKit's signalling answers through the proxy
curl -s -o /dev/null -w '%{http_code}\n' https://rtc.example.com/
```

Then start a call in Aether between two people on different networks. A successful signalling connection does not
prove that media flows: check that you hear each other, and try once from a network that blocks UDP to make sure
TURN works.

These checks are what the example was run through on one machine with throwaway names: Synapse listed the
transport, and lk-jwt-service turned an OpenID token into a LiveKit token, which made LiveKit create the room and
send its webhook. Media between real networks was not part of that run.
