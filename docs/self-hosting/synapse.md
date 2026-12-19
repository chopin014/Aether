# Synapse

This page explains each setting in the example `homeserver.yaml`. Settings it leaves out keep Synapse's defaults on
purpose. The reference for all of them is Synapse's
[configuration manual](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html).

<<< @/self-hosting/examples/homeserver.yaml

The secret files named at the top must exist before Synapse starts. Make the signing key with Synapse's
`generate_signing_key` script, and fill the other two with a long random string each, readable only by Synapse's
user.

## PostgreSQL

Synapse's manual says the default SQLite database
["is not recommended for production usage"](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html#database).
Create the database as Synapse's
[PostgreSQL guide](https://element-hq.github.io/synapse/latest/postgres.html#set-up-database) requires, with UTF-8
encoding and the C locale:

```sh
createdb --encoding=UTF8 --locale=C --template=template0 --owner=synapse synapse
```

The example connects over PostgreSQL's Unix socket as the `synapse` system user, so no password is stored anywhere.
`cp_min: 5` and `cp_max: 10` are the values in the manual's own examples; it gives no other guidance on them.

For PostgreSQL's own settings, the guide says "the default settings should be fine for most deployments" and points
to the PostgreSQL wiki for `shared_buffers` and the like. Leave durability settings such as `synchronous_commit`
alone: neither Synapse's documentation nor any measurement of ours supports trading crash safety for speed.

## Sliding sync

Aether starts up with simplified sliding sync
([MSC4186](https://github.com/matrix-org/matrix-spec-proposals/pull/4186)) when the server lists
`org.matrix.simplified_msc3575` in `/_matrix/client/versions`, and falls back to regular `/sync` otherwise
([`SlidingSyncManager.ts`](../../apps/web/src/SlidingSyncManager.ts)). Synapse serves it natively and turns it on by
default (`msc3575_enabled` defaults to `true` in Synapse's
[`experimental.py`](https://github.com/element-hq/synapse/blob/develop/synapse/config/experimental.py)), so there
is nothing to configure and no separate sliding sync proxy to run. Check it is on with:

```sh
curl -s https://matrix.example.com/_matrix/client/versions | grep -o '"org.matrix.simplified_msc3575":[a-z]*'
```

Aether keeps one sync request waiting on the server for up to 20 seconds at a time. The reverse proxy must allow
that; see [Reverse proxy](./reverse-proxy.md#timeouts).

## Calls: delayed events and call discovery

A call member's client schedules its own "leave" with the homeserver as a delayed event
([MSC4140](https://github.com/matrix-org/matrix-spec-proposals/pull/4140)): it fires 8 seconds after the client
stops renewing it, and the client renews it every 5 seconds (the Matrix JS SDK's `MembershipManager`). If the
app crashes or the network drops, the other members see the person leave within seconds.

Synapse only allows delayed events when
[`max_event_delay_duration`](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html#max_event_delay_duration)
is set; unset, "sending of delayed events is disallowed". The example uses `24h`, the value in Element Call's
[self-hosting guide](https://github.com/element-hq/element-call/blob/main/docs/self_hosting.md) and in
lk-jwt-service's deployment guide. Without it the client carries on without a scheduled leave, and someone whose app
dies stays listed in the call until their membership expires, which Aether sets to 5 minutes (the SDK's default is
4 hours). This is what happens on matrix.org, which does not offer delayed events.

The `experimental_features` in the example are the ones Aether's call tests run against
(`apps/web/playwright/testcontainers/matrix-rtc.ts`):

| Setting           | What it enables                                                                                     | Source                                            |
| ----------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `msc3266_enabled` | The room summary API.                                                                               | Element Call's guide; Aether's call tests.        |
| `msc4143_enabled` | `/rtc/transports`, where clients find the call backend.                                             | Element Call's guide; Aether's call tests.        |
| `msc4222_enabled` | `state_after` in sync responses.                                                                    | Element Call's guide; Aether's call tests.        |
| `msc4354_enabled` | Sticky events, which call memberships use. Events sent before it is turned on do not become sticky. | Aether's call tests; Synapse's `experimental.py`. |

[`matrix_rtc`](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html#matrix_rtc)
tells clients where the call backend is. The example uses the `livekit` transport with `livekit_service_url`, which
is what Element Call's guide shows and what Aether's call tests use. Synapse's manual marks this form deprecated in
favour of an `m.livekit` transport, where clients ask Synapse for call tokens and Synapse forwards the request to
lk-jwt-service running as an application service. That mode was not tested here. [Calls](./calls.md) sets up the
backend itself.

## Rate limits

Keep Synapse's rate limits on. The example changes two of them, to the values Element Call's self-hosting guide
gives:

- `rc_message` (default 0.2 per second, burst 10) to 0.5 per second, burst 30. Element Call's guide sizes this for
  call traffic. Aether sends call encryption keys as to-device messages, which this limit does not count, but each
  call membership update is a room event, and Synapse counts scheduling a delayed event here too.
- [`rc_delayed_event_mgmt`](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html#rc_delayed_event_mgmt)
  (default 1 per second, burst 5) to burst 20. Renewing the scheduled leave every 5 seconds is 0.2 requests per
  second per person in a call.

One default you may notice: [`rc_joins`](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html#rc_joins)
lets a user join 10 rooms at once, then one every 10 seconds. When someone joins a server with many channels, Aether
joins them a few at a time and waits for as long as Synapse asks when it refuses one
([`serverChannels.ts`](../../apps/web/src/utils/servers/serverChannels.ts)), so every channel is joined, but a
30-channel server takes about 200 seconds to join completely. Raising `rc_joins.local` shortens that, at the cost of
less protection against join spam. The example keeps the default.

## Profile fields

Aether stores profile details such as status, pronouns, bio and time zone as custom profile fields, which became
part of the Matrix specification in v1.16. Synapse 1.165 advertises v1.16 and serves them without any setting.

Synapse can also push other people's profile changes down sync with
[`include_profile_updates_in_sync`](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html#include_profile_updates_in_sync):
MSC4429 for regular sync and MSC4262 for sliding sync. Leave it off. The manual says the feature is "under
development and should be used with caution on busy servers", and it would not help Aether today: Aether asks for
these updates only over regular sync (`unstableMSC4429SyncUserProfileFields` in
[`MatrixClientPeg.ts`](../../apps/web/src/MatrixClientPeg.ts)), and its sliding sync does not request the MSC4262
extension.

## Media

Keep the defaults:
[`max_upload_size`](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html#max_upload_size)
is 50M, and
[`enable_authenticated_media`](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html#enable_authenticated_media)
is on. Aether handles authenticated media. If you raise the upload limit, raise the reverse proxy's limit with it.

## Caches

Leave the cache settings at their defaults. Synapse's
[`caches`](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html#caches)
documentation describes `global_factor` (0.5 by default), per-cache factors and `cache_autotuning`, which needs
jemalloc, but gives no sizing rule, and we have no measurement that a change helps Aether. If Synapse's
[metrics](https://element-hq.github.io/synapse/latest/metrics-howto.html) show a cache missing often while the
machine has memory to spare, raise that cache's factor and compare.

## Workers

Run Synapse as a single process. Synapse's
[workers guide](https://element-hq.github.io/synapse/latest/workers.html) says "for small instances it is
recommended to run Synapse in the default monolith mode", and gives no size at which to switch. Workers also need
Redis, and the guide's list of endpoints a generic worker can serve does not include the sliding sync endpoint
Aether uses, so splitting sync off is not a documented setup. We publish no threshold because neither Synapse's
documentation nor a measurement of ours gives one; measure your own main process first.

## Reloading

After editing `homeserver.yaml`, check it before restarting Synapse:

```sh
python -m synapse.config -c /etc/synapse/homeserver.yaml
```

It prints `Config parses OK!` or the setting at fault.
