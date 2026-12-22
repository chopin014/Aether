#!/usr/bin/env bash
# Run Synapse as a plain process on a loopback port, with the configuration the Playwright Synapse container uses
# (playwright-common's DEFAULT_CONFIG): an in-memory SQLite database, so every start is empty, and rate limits high
# enough for seeding. It starts no container and creates no network interface.
#
#   apps/web/scripts/bench/local-synapse.sh <state dir> <port>
#
# Writes homeserver.yaml, log.config and a signing key into <state dir>, then runs Synapse in the foreground until it
# is stopped. Before starting it prints the value for AETHER_EXTERNAL_SYNAPSE, which points the Playwright tests at
# it; see docs/playwright.md.
#
# Environment:
#   SYNAPSE_PYTHON           Python that has Synapse installed, such as a virtualenv's bin/python. Default: python3.
#                            It needs SQLite with FTS4, which some distributions' Pythons (conda) lack.
#   AETHER_SYNAPSE_SECRET    The registration shared secret. Default: a new random one each start, also written to
#                            <state dir>/registration_shared_secret.
set -euo pipefail

if [[ $# -ne 2 ]]; then
    sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
    exit 2
fi

dir=$(realpath -m "$1")
port=$2
python=${SYNAPSE_PYTHON:-python3}

if ! [[ $port =~ ^[0-9]+$ ]] || ((port < 1024 || port > 65535)); then
    echo "port must be a number from 1024 to 65535" >&2
    exit 2
fi
if ! "$python" -c "import synapse" 2>/dev/null; then
    echo "$python cannot import synapse: set SYNAPSE_PYTHON to a Python with Synapse installed" >&2
    exit 1
fi
if ! "$python" -c "import socket; s = socket.socket(); s.bind(('127.0.0.1', $port)); s.close()" 2>/dev/null; then
    echo "127.0.0.1:$port is already in use" >&2
    exit 1
fi

random() { "$python" -c "import secrets; print(secrets.token_urlsafe($1))"; }

mkdir -p "$dir"
secret=${AETHER_SYNAPSE_SECRET:-$(random 24)}
(umask 077 && printf '%s\n' "$secret" > "$dir/registration_shared_secret")
rm -rf "$dir/media_store"
mkdir -p "$dir/media_store"
if [[ ! -s $dir/signing.key ]]; then
    (umask 077 && "$python" -c "
import base64, secrets
print('ed25519 x ' + base64.b64encode(secrets.token_bytes(32)).decode().rstrip('='))
" > "$dir/signing.key")
fi

cat > "$dir/log.config" << EOF
version: 1
formatters:
  precise:
    format: "%(asctime)s %(levelname)s %(name)s %(request)s %(message)s"
handlers:
  file:
    class: logging.FileHandler
    formatter: precise
    filename: "$dir/homeserver.log"
root:
  level: WARNING
  handlers: [file]
disable_existing_loggers: false
EOF

(umask 077 && cat > "$dir/homeserver.yaml" << EOF
# Written by local-synapse.sh: mirrors the Playwright Synapse container's configuration.
server_name: "localhost"
public_baseurl: "http://localhost:$port/"
pid_file: "$dir/homeserver.pid"
web_client: false
soft_file_limit: 0
log_config: "$dir/log.config"
listeners:
  - port: $port
    tls: false
    bind_addresses: ["127.0.0.1"]
    type: http
    x_forwarded: true
    resources:
      - names: [client]
        compress: false
database:
  name: sqlite3
  args:
    database: ":memory:"
media_store_path: "$dir/media_store"
max_upload_size: "50M"
max_image_pixels: "32M"
dynamic_thumbnails: false
bcrypt_rounds: 4
enable_registration: true
enable_registration_without_verification: true
disable_msisdn_registration: false
registrations_require_3pid: []
enable_metrics: false
report_stats: false
registration_shared_secret: "$secret"
macaroon_secret_key: "$(random 24)"
form_secret: "$(random 24)"
signing_key_path: "$dir/signing.key"
trusted_key_servers: []
suppress_key_server_warning: true
password_config:
  enabled: true
background_updates:
  min_batch_size: 100000
  sleep_duration_ms: 100000
enable_authenticated_media: true
allow_guest_access: false
experimental_features: {}
oidc_providers: []
serve_server_wellknown: true
presence:
  enabled: true
  include_offline_users_on_sync: true
room_list_publication_rules: [{ action: allow }]
modules: []
federation_sender_instances: []
rc_message: { per_second: 10000, burst_count: 10000 }
rc_registration: { per_second: 10000, burst_count: 10000 }
rc_joins:
  local: { per_second: 9999, burst_count: 9999 }
  remote: { per_second: 9999, burst_count: 9999 }
rc_joins_per_room: { per_second: 9999, burst_count: 9999 }
rc_3pid_validation: { per_second: 1000, burst_count: 1000 }
rc_invites:
  per_room: { per_second: 1000, burst_count: 1000 }
  per_user: { per_second: 1000, burst_count: 1000 }
rc_login:
  address: { per_second: 10000, burst_count: 10000 }
  account: { per_second: 10000, burst_count: 10000 }
  failed_attempts: { per_second: 10000, burst_count: 10000 }
rc_room_creation: { per_second: 1000, burst_count: 1000 }
EOF
)

# The secret allows registering admin users, so it is only written to its file, never to the output.
echo "Synapse on http://localhost:$port; its registration shared secret is in $dir/registration_shared_secret"
cd "$dir"
exec "$python" -m synapse.app.homeserver --config-path "$dir/homeserver.yaml"
