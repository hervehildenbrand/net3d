#!/usr/bin/env bash
# Out-of-process scale run: gnmifake generates the load in its own process and
# netstatex serve is measured from outside with ps, so the figures contain
# nothing but netstatex. Prints peak RSS and CPU over the window.
#
#   DEVICES=100 INTERFACES=100 WINDOW=60 scripts/scale-rss.sh
set -euo pipefail

DEVICES=${DEVICES:-100}
INTERFACES=${INTERFACES:-100}
WINDOW=${WINDOW:-60}
FAKE_PORT=16060   # gnmifake serves one port per device from here up
API=127.0.0.1:18080

cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'kill $fake_pid $nsx_pid 2>/dev/null || true; rm -rf "$work"' EXIT

go build -o "$work/gnmifake" ./cmd/gnmifake
go build -o "$work/netstatex" ./cmd/netstatex

{
  printf 'server: { listen: "%s" }\n' "$API"
  printf 'telemetry: { interface_sample_interval: 1s, stale_after: 5s }\n'
  printf 'logging: { level: warn }\n'
  printf 'devices:\n'
  for ((d = 0; d < DEVICES; d++)); do
    printf '  - { name: dev%03d, address: 127.0.0.1, port: %d, platform: arista-eos, auth: { username: u, password_env: NSX_SCALE_PW }, tls: { enabled: false } }\n' "$d" $((FAKE_PORT + d))
  done
} > "$work/netstatex.yaml"

"$work/gnmifake" -listen "127.0.0.1:$FAKE_PORT" -ports "$DEVICES" -interfaces "$INTERFACES" > "$work/gnmifake.log" 2>&1 &
fake_pid=$!
sleep 1

NSX_SCALE_PW=x "$work/netstatex" serve -config "$work/netstatex.yaml" > "$work/netstatex.log" 2>&1 &
nsx_pid=$!
sleep 2
kill -0 "$nsx_pid" 2>/dev/null || { echo "netstatex exited early:"; cat "$work/netstatex.log"; exit 1; }

peak=0
for ((i = 0; i < WINDOW; i++)); do
  rss=$(ps -o rss= -p "$nsx_pid" | tr -d ' ')   # KiB on both darwin and linux
  (( rss > peak )) && peak=$rss
  sleep 1
done
cputime=$(ps -o time= -p "$nsx_pid" | tr -d ' ')  # [[hh:]mm:]ss[.cc]

metrics=$(curl -s --max-time 3 "http://$API/metrics" || true)
updates=$(printf '%s\n' "$metrics" | awk '/^netstatex_telemetry_updates_total/ {print $2}')
decode_errors=$(printf '%s\n' "$metrics" | awk '/^netstatex_telemetry_decode_errors_total/ {print $2}')
rss_self=$(printf '%s\n' "$metrics" | awk '/^process_resident_memory_bytes/ {printf "%d", $2/1048576}')
ifaces_live=$(printf '%s\n' "$metrics" | grep -c '^network_interface_rx_bits_per_second{' || true)

echo "scale-rss: $DEVICES devices x $INTERFACES interfaces, ${WINDOW}s window"
echo "  netstatex peak RSS (ps):            $((peak / 1024)) MiB"
echo "  netstatex RSS at end (self-report): ${rss_self:-?} MiB"
echo "  netstatex CPU time:                 ${cputime} over ${WINDOW}s"
echo "  updates received:                   ${updates:-?}  decode errors: ${decode_errors:-?}"
echo "  interfaces with a live rx rate:     ${ifaces_live} of $((DEVICES * INTERFACES))"
if grep -q '"level":"ERROR"\|level=ERROR' "$work/netstatex.log"; then
  echo "  netstatex logged errors:"; grep -i error "$work/netstatex.log" | head -5
fi
