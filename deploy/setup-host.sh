#!/usr/bin/env bash
# Prepares a Linux machine for the benchmark. Run it once per machine, whatever its role; running it again is safe.
# Needs root and systemd. It does not depend on a distribution, except to install missing packages (apt or dnf).
#
# Limits such as somaxconn and the port range are not set here: containers do not inherit them, so services.yml does it.
set -euo pipefail

INSTALLED_SCRIPT=/usr/local/sbin/benchmark-setup-host
SERVICE_NAME=benchmark-host.service
DAEMON_JSON=/etc/docker/daemon.json
# With slow-io, the target tracks about 24,000 connections from k6 and up to 64,000 to the slow service.
# Linux defaults to 65,536 on machines with up to 4 GB of memory.
CONNTRACK_MAX=262144
# Packets a CPU may queue. The default of 1,000 is small for thousands of connections that open at once.
NETDEV_BACKLOG=16384
# What the containers ask for, see services.yml.
OPEN_FILES=1048576
IPERF_PORT=5201
UPDATE_TIMEOUT_SECONDS=900
# 10/8, 172.16/12, 192.168/16, and 100.64/10, which some providers use inside their network.
PRIVATE_ADDRESS='^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)'
UPDATE_TIMERS="apt-daily.timer apt-daily-upgrade.timer dnf-makecache.timer dnf-automatic.timer
  dnf-automatic-install.timer dnf5-automatic.timer"

INTERFACE=
MTU=
APPLY_ONLY=

usage() {
  cat <<USAGE
Usage: sudo ./deploy/setup-host.sh [options]

Options
  --interface=NAME   Network interface that the machines reach each other on
                     (default: the only one with a private IPv4 address)
  --mtu=N            MTU of that interface and of the containers (default: keep the interface's current one).
                     Set it when your provider asks for one, for example 1450 for a Vultr VPC
USAGE
}

fail() { echo "error: $*" >&2; exit 1; }
warn() { echo "warning: $*" >&2; }
log() { echo "==> $*" >&2; }
has() { command -v "$1" >/dev/null 2>&1; }

# "eth1 10.0.0.10" for every hardware interface with a private address. Bridges of Docker have no device.
private_interfaces() {
  local name address
  ip -o -4 addr show scope global | awk '{ print $2, $4 }' | while read -r name address; do
    [ -e "/sys/class/net/$name/device" ] || continue
    if [[ $address =~ $PRIVATE_ADDRESS ]]; then echo "$name ${address%/*}"; fi
  done
}

select_interface() {
  local candidates
  if [ -z "$INTERFACE" ]; then
    candidates=$(private_interfaces)
    [ -n "$candidates" ] || fail "no interface has a private IPv4 address. Attach a private network, or set --interface"
    if [ "$(cut -d' ' -f1 <<<"$candidates" | sort -u | wc -l)" -gt 1 ]; then
      fail "several interfaces have a private address, choose one with --interface:"$'\n'"$candidates"
    fi
    INTERFACE=$(head -1 <<<"$candidates" | cut -d' ' -f1)
  fi
  [ -e "/sys/class/net/$INTERFACE" ] || fail "no such interface: $INTERFACE"
  MTU=${MTU:-$(cat "/sys/class/net/$INTERFACE/mtu")}
}

# An interface can have a public address as well, which must never end up in BIND_ADDRESS.
select_address() {
  local addresses
  addresses=$(ip -o -4 addr show dev "$INTERFACE" scope global | awk '{ sub("/.*", "", $4); print $4 }')
  ADDRESS=$(grep -E -m 1 "$PRIVATE_ADDRESS" <<<"$addresses") || fail "$INTERFACE has no private IPv4 address"
}

# Hexadecimal mask of the first N CPUs, in groups of 32 as the kernel expects it.
cpu_mask() {
  local count=$1 groups=
  while [ "$count" -gt 32 ]; do groups=",ffffffff$groups" count=$((count - 32)); done
  printf '%x%s\n' $(((1 << count) - 1)) "$groups"
}

receive_queues() { find "/sys/class/net/$INTERFACE/queues" -name 'rx-*' | wc -l; }

# Settings that a reboot resets. The service runs this part again at boot.
apply_until_reboot() {
  local cpus queue
  ip link set dev "$INTERFACE" mtu "$MTU"

  # With fewer queues than CPUs, some CPUs would handle all packets while others are idle.
  cpus=$(getconf _NPROCESSORS_ONLN)
  if [ "$(receive_queues)" -lt "$cpus" ]; then
    for queue in "/sys/class/net/$INTERFACE"/queues/rx-*; do cpu_mask "$cpus" >"$queue/rps_cpus"; done
  fi

  # A service that runs out of memory should fail visibly, not slow down.
  swapoff -a
}

disable_updates() {
  local timer
  log "disabling automatic updates"
  for timer in $UPDATE_TIMERS; do
    if systemctl cat "$timer" >/dev/null 2>&1; then
      systemctl disable --now "$timer" >/dev/null 2>&1 || warn "could not disable $timer"
    fi
  done
  if has snap; then snap refresh --hold >/dev/null || warn "could not hold snap updates"; fi
}

# A new machine may still be installing updates, and apt does not wait for all of its locks.
wait_for_updates() {
  local unit status=0 deadline=$((SECONDS + UPDATE_TIMEOUT_SECONDS))
  # Do not wait when cloud-init itself started this script.
  if has cloud-init && ! grep -q /cloud-final /proc/self/cgroup; then
    log "waiting until cloud-init has finished"
    timeout "$UPDATE_TIMEOUT_SECONDS" cloud-init status --wait >/dev/null 2>&1 || status=$?
    # Other codes mean that cloud-init has finished with errors. timeout itself returns 124.
    [ "$status" -ne 124 ] || fail "cloud-init is still running, try again later"
  fi
  for unit in apt-daily.service apt-daily-upgrade.service; do
    while [ "$(systemctl is-active "$unit")" = activating ]; do
      [ "$SECONDS" -lt "$deadline" ] || fail "$unit is still running, try again later"
      log "waiting for $unit"
      sleep 5
    done
  done
}

install_packages() {
  local output="$TEMP_DIR/packages.log"
  if has apt-get; then
    { apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -yq "$@"; } >"$output" 2>&1
  elif has dnf; then
    dnf install -yq "$@" >"$output" 2>&1
  else
    echo "neither apt-get nor dnf exists" >"$output"
    false
  fi || { tail -20 "$output" >&2; return 1; }
}

install_tools() {
  local tool missing=()
  # bench needs curl, and this script needs jq.
  for tool in curl jq; do has "$tool" || missing+=("$tool"); done
  if [ ${#missing[@]} -gt 0 ]; then
    log "installing ${missing[*]}"
    install_packages "${missing[@]}" || fail "could not install ${missing[*]}, install them yourself and run this again"
  fi
  if ! has iperf3; then
    log "installing iperf3"
    install_packages iperf3 || warn "could not install iperf3, which is only needed to measure the network"
  fi
}

install_docker() {
  if ! has docker; then
    log "installing Docker with get.docker.com"
    curl -fsSL https://get.docker.com -o "$TEMP_DIR/get-docker.sh"
    sh "$TEMP_DIR/get-docker.sh" >"$TEMP_DIR/get-docker.log" 2>&1 || {
      tail -20 "$TEMP_DIR/get-docker.log" >&2
      fail "could not install Docker, install Docker Engine and Compose yourself and run this again"
    }
  fi
  docker compose version >/dev/null 2>&1 || fail "Docker has no Compose plugin, install docker-compose-plugin"
  systemctl cat docker.service >/dev/null 2>&1 || fail "docker.service does not exist, install Docker Engine"
  systemctl enable --now docker.service >/dev/null 2>&1 || fail "Docker does not start, see: journalctl -u docker"
}

# Containers default to an MTU of 1500. On a network with a smaller one, their packets would have to be resent.
configure_docker_mtu() {
  local current='{}' updated="$TEMP_DIR/daemon.json" output
  if [ -s "$DAEMON_JSON" ]; then current=$(cat "$DAEMON_JSON"); fi
  jq --arg mtu "$MTU" '.["default-network-opts"].bridge["com.docker.network.driver.mtu"] = $mtu' \
    <<<"$current" >"$updated" || fail "$DAEMON_JSON is not valid JSON"
  if [ "$(jq -S . <<<"$current")" = "$(jq -S . "$updated")" ]; then return; fi
  if [ -n "$(docker ps -q)" ]; then fail "Docker must restart, stop the running containers first (./bench down)"; fi
  output=$(dockerd --validate --config-file "$updated" 2>&1) || fail "Docker rejects the new $DAEMON_JSON: $output"
  log "setting the MTU of container networks to $MTU"
  mkdir -p "$(dirname "$DAEMON_JSON")"
  cat "$updated" >"$DAEMON_JSON"
  systemctl restart docker.service
}

# Raises a kernel setting, but never lowers one that is already higher.
at_least() {
  local current
  current=$(sysctl -n "$1")
  echo "$1 = $((current > $2 ? current : $2))"
}

configure_kernel() {
  log "raising kernel limits"
  # Without the module, its settings do not exist yet when the machine boots.
  mkdir -p /etc/modules-load.d /etc/sysctl.d
  echo nf_conntrack >/etc/modules-load.d/benchmark.conf
  modprobe nf_conntrack
  {
    at_least net.netfilter.nf_conntrack_max "$CONNTRACK_MAX"
    at_least net.core.netdev_max_backlog "$NETDEV_BACKLOG"
  } >"$TEMP_DIR/sysctl.conf"
  cat "$TEMP_DIR/sysctl.conf" >/etc/sysctl.d/99-benchmark.conf
  sysctl -q -p /etc/sysctl.d/99-benchmark.conf
}

install_service() {
  log "applying the MTU, packet steering and swap settings, now and at every boot"
  if [ "$(readlink -f "${BASH_SOURCE[0]}")" != "$INSTALLED_SCRIPT" ]; then
    install -m 755 "${BASH_SOURCE[0]}" "$INSTALLED_SCRIPT"
  fi
  cat >"/etc/systemd/system/$SERVICE_NAME" <<UNIT
[Unit]
Description=Network and swap settings for the framework benchmark
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$INSTALLED_SCRIPT --apply --interface=$INTERFACE --mtu=$MTU

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable "$SERVICE_NAME" >/dev/null 2>&1
  systemctl restart "$SERVICE_NAME" || fail "see: journalctl -u $SERVICE_NAME"
}

# The published ports of containers need no rule: Docker forwards them before these firewalls see them.
open_iperf_port() {
  local subnet zone rule
  subnet=$(ip -4 route show dev "$INTERFACE" scope link |
    awk -v source=" src $ADDRESS " '$1 ~ "/" && index($0 " ", source) { print $1; exit }')
  if has ufw && grep -q '^Status: active' <<<"$(LC_ALL=C ufw status)"; then
    [ -n "$subnet" ] || { warn "no subnet on $INTERFACE, open TCP port $IPERF_PORT in ufw yourself"; return; }
    log "allowing iperf3 from $subnet in ufw"
    ufw allow from "$subnet" to any port "$IPERF_PORT" proto tcp >/dev/null
  elif has firewall-cmd && firewall-cmd --state >/dev/null 2>&1; then
    [ -n "$subnet" ] || { warn "no subnet on $INTERFACE, open TCP port $IPERF_PORT in firewalld yourself"; return; }
    log "allowing iperf3 from $subnet in firewalld"
    zone=$(firewall-cmd --get-zone-of-interface="$INTERFACE" 2>/dev/null) || zone=$(firewall-cmd --get-default-zone)
    rule="rule family=\"ipv4\" source address=\"$subnet\" port port=\"$IPERF_PORT\" protocol=\"tcp\" accept"
    firewall-cmd -q --zone="$zone" --add-rich-rule="$rule"
    firewall-cmd -q --permanent --zone="$zone" --add-rich-rule="$rule"
  fi
}

report() {
  local open_files queues cpus steering=off
  open_files=$(sysctl -n fs.nr_open)
  queues=$(receive_queues) cpus=$(getconf _NPROCESSORS_ONLN)
  if [ "$queues" -lt "$cpus" ]; then steering="on, over $cpus CPUs"; fi
  # shellcheck source=/dev/null
  cat <<REPORT

System      $(. /etc/os-release && echo "$PRETTY_NAME"), Linux $(uname -r)
Docker      $(docker version --format '{{.Server.Version}}'), Compose $(docker compose version --short)
CPUs        $cpus, $(awk '/^cpu / { for (i = 2; i <= 9; i++) total += $i; printf "%.1f", 100 * $9 / total }' /proc/stat)% stolen by the host since boot
Memory      $(awk '/^MemTotal/ { printf "%.1f GB", $2 / 1024 / 1024 }' /proc/meminfo), swap $(awk '/^SwapTotal/ { print $2 ? "on" : "off" }' /proc/meminfo)
Network     $INTERFACE, $ADDRESS, MTU $(cat "/sys/class/net/$INTERFACE/mtu"), $queues receive queue(s), packet steering $steering
Kernel      $(sysctl -n net.netfilter.nf_conntrack_max) tracked connections, backlog $(sysctl -n net.core.netdev_max_backlog)
Open files  $open_files per process

Compare the first two lines between the machines: they should be the same.
Set BIND_ADDRESS=$ADDRESS for ./bench on this machine. The default publishes the ports on every interface, and a
firewall on this machine does not block them.
REPORT
  if [ "$open_files" -lt "$OPEN_FILES" ]; then
    warn "containers need fs.nr_open to be at least $OPEN_FILES, or they do not start"
  fi
}

for option in "$@"; do
  case "$option" in
    --interface=*) INTERFACE=${option#*=} ;;
    --mtu=*) MTU=${option#*=} ;;
    # Used by the service.
    --apply) APPLY_ONLY=1 ;;
    -h | --help) usage; exit ;;
    *) usage >&2; exit 2 ;;
  esac
done
if [ -n "$MTU" ]; then
  # 1280 is the smallest MTU that IPv6 allows.
  [[ $MTU =~ ^[1-9][0-9]{3,4}$ ]] && [ "$MTU" -ge 1280 ] || fail "--mtu must be a number from 1280, got: $MTU"
fi
[ "$(id -u)" -eq 0 ] || fail "run this as root, for example with sudo"
[ -d /run/systemd/system ] || fail "this needs a Linux machine that runs systemd"
has ip || fail "the ip command is missing, install iproute2"
select_interface

if [ -n "$APPLY_ONLY" ]; then
  apply_until_reboot
  exit
fi

select_address
TEMP_DIR=$(mktemp -d)
trap 'rm -rf "$TEMP_DIR"' EXIT

disable_updates
wait_for_updates
install_tools
install_docker
configure_docker_mtu
configure_kernel
install_service
open_iperf_port
report
