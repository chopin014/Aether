# Reverse proxy

The reverse proxy terminates TLS for the Matrix domain, the homeserver and the call backend's public entry. The
examples below do the same job in nginx and in Caddy; use one of them. Synapse's
[reverse proxy guide](https://element-hq.github.io/synapse/latest/reverse_proxy.html) is the base for both. This
page explains what they add for Aether, and what they must not do.

## nginx

Include this file inside the `http { }` block of `nginx.conf`. It needs nginx 1.25.1 or later, which introduced the
[`http2`](https://nginx.org/en/docs/http/ngx_http_v2_module.html#http2) directive.

<<< @/self-hosting/examples/nginx.conf{nginx}

## Caddy

Caddy gets and renews the certificates itself.

<<< @/self-hosting/examples/Caddyfile{txt}

## Never cache client API responses

Responses under `/_matrix/client` belong to one user and one moment. Synapse marks sync responses
`Cache-Control: no-cache, no-store, must-revalidate`, and the only response it lets proxies cache, the
unauthenticated `/_matrix/client/versions`, carries `Vary: Authorization` so a cache keeps signed-in answers apart.
nginx caches nothing unless told to ([`proxy_cache`](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_cache)
is `off` by default; the example says so explicitly), and Caddy has no cache without a plugin. Do not put a caching
CDN in front of `matrix.example.com`.

## Pass requests through unchanged

- **Authorization.** Aether sends its access token in the `Authorization` header. Both nginx and Caddy pass request
  headers on as they are; do not remove or rewrite this one, and do not write it to access logs.
- **The request URI.** Synapse's guide says the proxy "must not canonicalise or normalise the requested URI in any
  way". In nginx that means no path after the address in `proxy_pass`, as in the example.
- **The client's address.** The proxy sets `X-Forwarded-For`, and `x_forwarded: true` on Synapse's listener makes
  Synapse use it, so rate limits apply per client rather than to the proxy.
- **Upload size.** nginx refuses bodies over 1 MB by default; `client_max_body_size` must be at least Synapse's
  `max_upload_size` (50M by default). Caddy sets no limit of its own.

## Timeouts

Aether keeps one sliding sync request waiting on the server for up to 20 seconds
(`SLIDING_SYNC_TIMEOUT_MS` in [`SlidingSyncManager.ts`](../../apps/web/src/SlidingSyncManager.ts)). Synapse answers
when something happens, or with an empty response when the 20 seconds are up. The proxy must wait longer than that:

- nginx's [`proxy_read_timeout`](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_read_timeout)
  defaults to 60 seconds. The example states it so it is not lowered by accident.
- Caddy waits indefinitely by default. The example sets `response_header_timeout 60s` so a stuck upstream is still
  noticed.

Measured through each example proxy against Synapse 1.165:

| Request                                      | nginx            | Caddy           |
| -------------------------------------------- | ---------------- | --------------- |
| Sync request with nothing new for 20 seconds | `200` in 20.25 s | `200` in 20.1 s |
| Sync request woken by a message sent 3 s in  | `200` in 3.29 s  | `200` in 3.74 s |

A timeout of 20 seconds or less would turn every quiet poll into a `504` error, and Aether would retry instead of
receiving news.

## HTTP/2

With HTTP/1.1 a browser opens a separate connection for each request in flight, and Aether always has one sync
request waiting while it sends messages, loads media and joins calls. HTTP/2 carries them all over one connection.
nginx needs `http2 on;` on each server; Caddy serves HTTP/1.1, HTTP/2 and HTTP/3 by
[default](https://caddyserver.com/docs/caddyfile/options#protocols). Both examples were checked to answer over
HTTP/2.

## Compression

Sync responses are JSON and compress well. The examples turn off Synapse's own compression (`compress: false`, also
Synapse's default) and compress at the proxy instead: nginx with
[gzip](https://nginx.org/en/docs/http/ngx_http_gzip_module.html), whose `gzip_types` only covers `text/html` unless
told otherwise, and Caddy with [`encode zstd gzip`](https://caddyserver.com/docs/caddyfile/directives/encode).
`gzip_proxied any` keeps responses compressed for clients that reach nginx through another proxy.

Measured on a first sliding sync response for an account in 10 rooms of 20 messages each (one list of up to 50
rooms, the latest message and 6 state types per room, and the extensions Aether asks for):

| Encoding | nginx    | Caddy    |
| -------- | -------- | -------- |
| none     | 28,774 B | 28,737 B |
| gzip     | 5,228 B  | 4,877 B  |
| zstd     | n/a      | 4,564 B  |

That is 82–84% less to download. nginx has no built-in zstd. Browsers and Aether Desktop ask for compressed
responses on their own.

## CORS preflight cache

Before a browser sends a request that carries an access token, it asks the server whether it may (a CORS preflight).
Synapse answers but sends no `Access-Control-Max-Age`, so browsers remember the answer for only
[5 seconds](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Access-Control-Max-Age) and ask again
before most requests, one extra round trip each. Both examples add `Access-Control-Max-Age: 7200` to preflight
responses only. 7200 seconds is the most Chromium accepts; Firefox accepts up to 86400.

This helps Aether running in a browser, and other web clients. Aether Desktop already avoids the repeated preflights
by sending homeserver requests from its main process
([`homeserver-fetch.ts`](../../apps/desktop/src/homeserver-fetch.ts)). The proxy must keep Synapse's own CORS headers
as they are: a wildcard in `Access-Control-Allow-Headers` does not cover `Authorization`.

## Check your proxy

Replace the host name and run these from another machine:

```sh
# Sliding sync is advertised, over HTTP/2
curl -s --http2 -o /dev/null -w '%{http_version}\n' https://matrix.example.com/_matrix/client/versions
curl -s https://matrix.example.com/_matrix/client/versions | grep -o '"org.matrix.simplified_msc3575":[a-z]*'

# Preflights are cached and still allow Authorization
curl -s -o /dev/null -D - -X OPTIONS https://matrix.example.com/_matrix/client/v3/account/whoami \
    -H 'Origin: https://app.example.org' -H 'Access-Control-Request-Method: GET' \
    -H 'Access-Control-Request-Headers: authorization' | grep -i '^access-control-'

# Responses are compressed
curl -s -o /dev/null -D - -H 'Accept-Encoding: gzip' https://matrix.example.com/_matrix/client/versions \
    | grep -i '^content-encoding'

# A quiet sync request lasts its full 20 seconds and ends in 200, not 504 (needs an access token)
TOKEN=...
POS=$(curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"lists":{}}' \
    'https://matrix.example.com/_matrix/client/unstable/org.matrix.simplified_msc3575/sync?timeout=0' \
    | grep -o '"pos":"[^"]*"' | cut -d'"' -f4)
curl -s -o /dev/null -w '%{http_code} after %{time_total}s\n' -X POST -H "Authorization: Bearer $TOKEN" \
    -H 'Content-Type: application/json' -d '{"lists":{}}' \
    "https://matrix.example.com/_matrix/client/unstable/org.matrix.simplified_msc3575/sync?timeout=20000&pos=$POS"
```

The last command returns sooner if anything happens on the account meanwhile.
