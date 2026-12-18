#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Copyright 2025-2026 Lucas Albers <lucas.b.albers@gmail.com>
#
# WAN zone logging helpers for ubus fwlive (logging_status / enable / disable).
#
# Sourced library (rpcd plugin, package prerm). Do not `set -euo pipefail`
# here: prerm is best-effort (`restore ... || logger`; exit 0) and callers
# expect soft failures. The rpcd entry point enables strict mode; critical
# paths use explicit `|| return 1` / `|| true`.

NF_LOG_IPV4="${FWLIVE_NF_LOG_IPV4_PATH:-/proc/sys/net/netfilter/nf_log/2}"
NF_LOG_IPV6="${FWLIVE_NF_LOG_IPV6_PATH:-/proc/sys/net/netfilter/nf_log/10}"
# /proc/sys/net/netfilter/nf_log/10 is a backend selector, not an IPv6
# availability probe.  A missing or empty /proc/net/if_inet6 means the IPv6
# stack is absent (compiled out or ipv6.disable=1), so an IPv6 backend is
# not required.  Any content, including loopback ::1, means the IPv6 stack
# is present and the IPv6 logger is required.  This is not a WAN-address
# probe: stock OpenWrt with CONFIG_IPV6 still has lo ::1 on an IPv4-only WAN.
NF_LOG_IPV6_AVAILABLE_PATH="${FWLIVE_IPV6_AVAILABLE_PATH:-/proc/net/if_inet6}"

NF_LOG_STATE_COMPUTED=0
NF_LOG_IPV4_READY=false
NF_LOG_IPV6_READY=false

# Serialize the WAN logging read->compute->set->commit window across
# concurrent ubus write-ACL callers: each toggle re-reads the current
# firewall.<zone>.log bit, computes a target, then uci set + uci commit. Two
# concurrent callers could otherwise interleave and last-commit-wins.
#
# BusyBox flock has no -w timeout, so acquire with `flock -n 9` and poll for
# WAN_LOG_LOCK_WAIT_SEC one-second retry intervals. In ash/dash, `>>` clears
# close-on-exec, so a live child can keep fd 9 after this holder dies; callers
# fail closed when that stale lock outlives the wait budget. The critical
# section MUST stay SHORT (a few uci commands). Do NOT hold the lock across
# the /etc/init.d/firewall reload (can take seconds); the lock is released
# before reload. Reload-failure rollback re-acquires the lock and checks the
# volatile commit generation so an intervening off->on write is not mistaken
# for an unchanged value; do not drop that re-acquire or generation check.
# The lock path can be overridden for tests/containers (default is root-only
# /etc/fwlive); generation tests use the analogous FWLIVE_WAN_LOG_GENERATION_FILE.
WAN_LOG_LOCK_FILE="${FWLIVE_WAN_LOG_LOCK_FILE:-/etc/fwlive/logging.lock}"
WAN_LOG_BASELINE_FILE="${FWLIVE_WAN_LOG_BASELINE_FILE:-/etc/fwlive/wan-log-baseline-v2}"
WAN_LOG_LEGACY_BASELINE_FILE=/etc/fwlive/wan-log-baseline
if [ -n "${FWLIVE_WAN_LOG_BASELINE_FILE:-}" ]; then
	WAN_LOG_LEGACY_BASELINE_FILE="${FWLIVE_WAN_LOG_BASELINE_FILE}.legacy"
fi
WAN_LOG_GENERATION_FILE="${FWLIVE_WAN_LOG_GENERATION_FILE:-/var/run/fwlive/wan-log-generation}"
WAN_LOG_LOCK_WAIT_SEC=5
# Unsupported `uci show` encodings use a conservative per-option resolver.
# Cap that path so a large firewall cannot hold the WAN lock for one UCI
# process per zone. An over-limit lookup fails closed.
WAN_LOG_FALLBACK_ZONE_LIMIT=8
WAN_LOG_COMMIT_GENERATION='unavailable'
WAN_ZONE_DIAGNOSTIC_JSON=''
WAN_ZONE_FOUND=''
WAN_ZONE_LOOKUP_ERROR='no_wan_zone'

weak_device_detected() {
	# Path overrides are test hooks; production defaults stay in procfs.
	_meminfo=${FWLIVE_MEMINFO_PATH:-/proc/meminfo}
	_cpuinfo=${FWLIVE_CPUINFO_PATH:-/proc/cpuinfo}
	_mem_total=
	if [ -r "$_meminfo" ]; then
		while IFS= read -r _line; do
			case "$_line" in
				MemTotal:*)
					_mem_total=${_line#MemTotal:}
					while :; do
						case "$_mem_total" in
							[[:space:]]*) _mem_total=${_mem_total#?} ;;
							*) break ;;
						esac
					done
					_mem_total=${_mem_total%%[[:space:]]*}
					break
					;;
			esac
		done <"$_meminfo" || :
	fi

	_cores=0
	_cpu_valid=0
	if [ -r "$_cpuinfo" ]; then
		while IFS= read -r _line; do
			case "$_line" in
				processor[[:space:]]*:*)
					_cores=$((_cores + 1))
					_cpu_valid=1
					;;
			esac
		done <"$_cpuinfo" || :
	fi

	case "$_mem_total" in
		''|*[!0-9]*) printf 'false\n'; return 0 ;;
	esac
	[ "$_cpu_valid" = 1 ] || { printf 'false\n'; return 0; }
	# MemTotal is reported in KiB; 256 MiB is 262144 KiB.
	if [ "$_mem_total" -lt 262144 ] || [ "$_cores" -le 1 ]; then
		printf 'true\n'
	else
		printf 'false\n'
	fi
}

# RFC 8259 string escape. Lives here so prerm can source this file
# standalone. rpcd sources us and must not redefine this.
json_escape() {
	# Escape for JSON string content per RFC 8259 (including remaining C0 controls).
	# Slurp stdin as one string. Default awk RS is newline — RS="" is
	# paragraph mode and drops blank-line separators (a\n\nb → ab). A
	# sentinel is appended so a leading, trailing, or lone newline is kept.
	{ cat; printf '%s' '_'; } | awk '
	BEGIN {
		ORS = ""
		for (n = 1; n < 128; n++)
			ord[sprintf("%c", n)] = n
	}
	{
		if (NR > 1) buf = buf "\n"
		buf = buf $0
	}
	END {
		if (length(buf) > 0)
			buf = substr(buf, 1, length(buf) - 1)
		for (i = 1; i <= length(buf); i++) {
			c = substr(buf, i, 1)
			if (c == "\\") printf "\\\\"
			else if (c == "\"") printf "\\\""
			else if (c == "\t") printf "\\t"
			else if (c == "\r") printf "\\r"
			else if (c == "\n") printf "\\n"
			else {
				o = ord[c] + 0
				if (o > 0 && o < 32)
					printf "\\u%04x", o
				else if (o == 127)
					printf "\\u007f"
				else
					printf "%s", c
			}
		}
	}'
}

# Production lock dir must be owned by euid with no group/other write.
# Avoid GNU/BusyBox `stat -c` — stock OpenWrt omits FEATURE_STAT_FORMAT.
wan_log_lock_dir_safe() {
	dir="$1"
	[ -n "$dir" ] || return 1
	[ -L "$dir" ] && return 1
	[ -d "$dir" ] || return 1
	# POSIX -O: true when the effective uid owns the directory (rpcd → root).
	# shellcheck disable=SC3067 # BusyBox/dash implement -O; SC3067 is overly strict
	[ -O "$dir" ] || return 1
	# Fail closed if group or other write is set. find -perm is on BusyBox;
	# -prune limits the walk to this directory only.
	_writable=$(find "$dir" -prune \( -perm -020 -o -perm -002 \) -print 2>/dev/null) || return 1
	[ -z "$_writable" ]
}

# Acquire the exclusive logging lock on fd 9. Polls non-blocking flock for a
# bounded retry budget; fails closed if the lock file cannot be opened, flock is
# unavailable, or the lock stays busy for WAN_LOG_LOCK_WAIT_SEC intervals.
# Create/tighten the lock to 0600 so unprivileged UIDs cannot take LOCK_EX on
# a world-readable fd (flock(2) allows exclusive locks on O_RDONLY).
acquire_wan_log_lock() {
	# Fail closed on symlinks: chmod/chown/exec O_TRUNC follow the target as root
	# Default lock lives under /etc/fwlive (root-only), not world-writable
	# /var/lock. Re-check after create/tighten (TOCTOU).
	lock_dir="$(dirname "$WAN_LOG_LOCK_FILE")"
	[ -L "$lock_dir" ] && return 1
	[ -L "$WAN_LOG_LOCK_FILE" ] && return 1
	( umask 077; mkdir -p "$lock_dir" ) 2>/dev/null || return 1
	[ -L "$lock_dir" ] && return 1
	if [ -z "${FWLIVE_WAN_LOG_LOCK_FILE:-}" ]; then
		wan_log_lock_dir_safe "$lock_dir" || return 1
	fi
	# An existing FIFO would block even the create/tighten append below.
	# Permit an absent path so normal first-use creation still works.
	if [ -e "$WAN_LOG_LOCK_FILE" ] && [ ! -f "$WAN_LOG_LOCK_FILE" ]; then
		return 1
	fi
	( umask 077; : >> "$WAN_LOG_LOCK_FILE" ) 2>/dev/null || return 1
	[ -f "$WAN_LOG_LOCK_FILE" ] || return 1
	[ -L "$WAN_LOG_LOCK_FILE" ] && return 1
	chmod 0600 "$WAN_LOG_LOCK_FILE" 2>/dev/null || true
	chown 0:0 "$WAN_LOG_LOCK_FILE" 2>/dev/null || true
	[ -L "$WAN_LOG_LOCK_FILE" ] && return 1
	[ -f "$WAN_LOG_LOCK_FILE" ] || return 1
	# Probe in a subshell first: a failed `exec` redirection aborts a POSIX
	# non-interactive shell outright, so `|| return 1` on the real exec would
	# never run — and `2>/dev/null` on the same exec would permanently
	# silence this process's stderr on the success path.
	( exec 9>>"$WAN_LOG_LOCK_FILE" ) 2>/dev/null || return 1
	exec 9>>"$WAN_LOG_LOCK_FILE"
	_waited=0
	while :; do
		if flock -n 9 2>/dev/null; then
			return 0
		else
			_flock_rc=$?
		fi
		# BusyBox and util-linux both use status 1 for lock contention. Other
		# failures (including a missing flock command) are setup errors.
		if [ "$_flock_rc" -ne 1 ]; then
			exec 9>&-
			return 1
		fi
		[ "$_waited" -ge "$WAN_LOG_LOCK_WAIT_SEC" ] && break
		sleep 1
		_waited=$((_waited + 1))
	done
	exec 9>&-
	return 1
}

# Release the logging lock (explicit unlock, then close fd 9).
release_wan_log_lock() {
	flock -u 9 2>/dev/null || true
	exec 9>&-
}

# WAN_LOG_GENERATION_FILE is under a root-only volatile directory. Each
# fwlive writer increments it while holding fd 9, before staging/committing
# the UCI update. Atomic replacement keeps a killed writer from leaving a
# truncated token; a token write that succeeds but is followed by a failed
# commit is conservative (it can only suppress a later rollback).
wan_log_generation_read() {
	_generation_dir="$(dirname "$WAN_LOG_GENERATION_FILE")"
	[ -L "$_generation_dir" ] && return 1
	wan_log_lock_dir_safe "$_generation_dir" || return 1
	[ -L "$WAN_LOG_GENERATION_FILE" ] && return 1
	if [ ! -e "$WAN_LOG_GENERATION_FILE" ]; then
		printf '0'
		return 0
	fi
	[ -f "$WAN_LOG_GENERATION_FILE" ] || return 1
	_generation_value=$(cat "$WAN_LOG_GENERATION_FILE" 2>/dev/null) || return 1
	case "$_generation_value" in
		''|*[!0-9]*|0[0-9]*) return 1 ;;
	esac
	printf '%s' "$_generation_value"
}

wan_log_generation_bump() {
	_generation_dir="$(dirname "$WAN_LOG_GENERATION_FILE")"
	[ -L "$_generation_dir" ] && return 1
	( umask 077; mkdir -p "$_generation_dir" ) 2>/dev/null || return 1
	[ -L "$_generation_dir" ] && return 1
	wan_log_lock_dir_safe "$_generation_dir" || return 1
	[ -L "$WAN_LOG_GENERATION_FILE" ] && return 1
	_generation_value=$(wan_log_generation_read) || return 1
	# Keep below signed 32-bit ash arithmetic bounds. Exhaustion fails closed;
	# it must never wrap and let an old rollback token compare equal again.
	[ "$_generation_value" -lt 2147483646 ] || return 1
	_generation_next=$((_generation_value + 1))
	_generation_tmp=$(mktemp "${WAN_LOG_GENERATION_FILE}.XXXXXX") || return 1
	if ! printf '%s\n' "$_generation_next" >"$_generation_tmp"; then
		rm -f "$_generation_tmp"
		return 1
	fi
	chmod 0600 "$_generation_tmp" 2>/dev/null || {
		rm -f "$_generation_tmp"
		return 1
	}
	[ -L "$WAN_LOG_GENERATION_FILE" ] && {
		rm -f "$_generation_tmp"
		return 1
	}
	mv -f "$_generation_tmp" "$WAN_LOG_GENERATION_FILE" 2>/dev/null || {
		rm -f "$_generation_tmp"
		return 1
	}
	printf '%s' "$_generation_next"
}

wan_log_error_json() {
	printf '{"ok":false,"changed":false,"wan_zone":%s,"error":"%s"}' "$1" "$2"
}

wan_log_tracking_failed_json() {
	_zone_json="$1"
	logger -t fwlive "WAN log toggle aborted: commit generation unavailable" 2>/dev/null || true
	wan_log_error_json "$_zone_json" rollback_tracking_failed
}

# Decode complete, single-line `uci show` records, including libuci's native
# escaped apostrophe (`'a'\''b'`). Never evaluate shell quoting or accept a
# line-spanning value: an unfinished record could contain forged zone lines.
# Each output record is section|name|network; those fields cannot contain |.
wan_log_scan_firewall() {
	WAN_LOG_SCAN=$(printf '%s\n' "$1" | awk -v q="'" '
		function value_decode(s,    p, out) {
			out = ""
			while (length(s)) {
				if (substr(s, 1, 1) != q) { bad = 1; return "" }
				s = substr(s, 2)
				while (1) {
					p = index(s, q)
					if (!p) { bad = 1; return "" }
					out = out substr(s, 1, p - 1)
					s = substr(s, p + 1)
					if (substr(s, 1, 3) == "\\" q q) {
						out = out q; s = substr(s, 4)
						continue
					}
					break
				}
				if (length(s)) {
					if (substr(s, 1, 1) != " ") { bad = 1; return "" }
					s = substr(s, 2)
					if (!length(s)) { bad = 1; return "" }
					out = out " "
				}
			}
			return out
		}
		{
			p = index($0, "=")
			if (!p) { bad = 1; next }
			key = substr($0, 1, p - 1); raw = substr($0, p + 1)
			n = split(key, a, "[.]")
			if ((n != 2 && n != 3) || a[1] != "firewall" ||
			    (a[2] !~ /^[A-Za-z0-9_]+$/ && a[2] !~ /^@[A-Za-z0-9_]+\[[0-9]+\]$/) ||
			    (n == 3 && a[3] !~ /^[A-Za-z0-9_]+$/)) { bad = 1; next }
			if (n == 2) {
				if (raw !~ /^[A-Za-z0-9_]+$/ || seen[a[2]]++) { bad = 1; next }
				current_section = a[2]
				if (raw == "zone") { zones[++count] = a[2]; iszone[a[2]] = 1 }
				next
			}
			if (a[2] != current_section) { bad = 1; next }
			if (option_seen[key]++) { bad = 1; next }
			v = value_decode(raw)
			if (!length(raw) || (a[3] == "name" || a[3] == "network") && v ~ /[|\t\r]/) { bad = 1; next }
			if (a[3] == "name") names[a[2]] = v
			if (a[3] == "network") networks[a[2]] = v
		}
		END {
			if (bad) exit 2
			for (i = 1; i <= count; i++) {
				z = zones[i]
				print z "|" names[z] "|" networks[z]
			}
		}' ) || return 1
	return 0
}

# Decode a single UCI section without starting another parser process. Native
# escaped apostrophes are accepted; ambiguous output uses the bounded
# per-option fallback. The section id must match the requested name
# or be a canonical anonymous cfg id.
wan_log_scan_section() {
	_section_selector="$1"
	_section_header=''
	_section_seen='|'
	WAN_LOG_SECTION_NAME=''
	WAN_LOG_SECTION_NETWORK=''
	WAN_LOG_SECTION_DEVICE=''
	WAN_LOG_SECTION_LOG=''
	WAN_LOG_SECTION_LOG_PRESENT=0
	_section_quote="'"
	_section_escape="\\${_section_quote}${_section_quote}"
	while IFS= read -r _section_line || [ -n "$_section_line" ]; do
		if [ -z "$_section_header" ]; then
			case "$_section_line" in firewall.*=zone) ;; *) return 1 ;; esac
			_section_header=${_section_line#firewall.}
			_section_header=${_section_header%=zone}
			case "$_section_selector" in
				@zone\[*\])
					case "$_section_header" in cfg*) ;; *) return 1 ;; esac
					_section_suffix=${_section_header#cfg}
					case "$_section_suffix" in ''|*[!0-9a-f]*) return 1 ;; esac ;;
				*) [ "$_section_header" = "$_section_selector" ] || return 1 ;;
			esac
			continue
		fi
		case "$_section_line" in "firewall.${_section_header}."*=*) ;; *) return 1 ;; esac
		_section_record=${_section_line#"firewall.${_section_header}."}
		_section_key=${_section_record%%=*}
		case "$_section_key" in ''|*[!A-Za-z0-9_]*) return 1 ;; esac
		case "$_section_seen" in *"|${_section_key}|"*) return 1 ;; esac
		_section_seen="${_section_seen}${_section_key}|"
		_section_raw=${_section_record#*=}
		[ -n "$_section_raw" ] || return 1
		_section_value=''
		while [ -n "$_section_raw" ]; do
			case "$_section_raw" in "$_section_quote"*) ;; *) return 1 ;; esac
			_section_raw=${_section_raw#?}
			while :; do
				case "$_section_raw" in *"$_section_quote"*) ;; *) return 1 ;; esac
				_section_part=${_section_raw%%"$_section_quote"*}
				_section_value="${_section_value}${_section_part}"
				_section_raw=${_section_raw#*"$_section_quote"}
				case "$_section_raw" in
					"$_section_escape"*)
						_section_value="${_section_value}${_section_quote}"
						_section_raw=${_section_raw#???}
						continue ;;
				esac
				break
			done
			if [ -n "$_section_raw" ]; then
				case "$_section_raw" in ' '*) _section_raw=${_section_raw#?} ;; *) return 1 ;; esac
				[ -n "$_section_raw" ] || return 1
				_section_value="${_section_value} "
			fi
		done
		case "$_section_key" in
			name) WAN_LOG_SECTION_NAME="$_section_value" ;;
			network) WAN_LOG_SECTION_NETWORK="$_section_value" ;;
			device) WAN_LOG_SECTION_DEVICE="$_section_value" ;;
			log) WAN_LOG_SECTION_LOG="$_section_value"; WAN_LOG_SECTION_LOG_PRESENT=1 ;;
		esac
	done <<EOF
$2
EOF
	[ -n "$_section_header" ]
}

wan_log_append_zone_diagnostic() {
	_wan_diagnostic_name=$(printf '%s' "$1" | json_escape)
	[ -z "$WAN_ZONE_DIAGNOSTIC_JSON" ] || WAN_ZONE_DIAGNOSTIC_JSON="${WAN_ZONE_DIAGNOSTIC_JSON},"
	WAN_ZONE_DIAGNOSTIC_JSON="${WAN_ZONE_DIAGNOSTIC_JSON}\"${_wan_diagnostic_name}\""
}

find_wan_zone_section_state() {
	# Match the first zone whose name is 'wan' or whose effective network list
	# contains 'wan'/'wan6'. UCI defaults an omitted network option to the
	# section name, so a renamed zone such as internet with network=wan is
	# supported while a fully renamed zone remains an explicit no-WAN result.
	# The diagnostic list is reset on every lookup and records zone names for
	# no_wan_zone callers. Selection-only lookups skip JSON formatting.
	# uci missing / no wan zone is empty, not fatal. pipefail + set -e
	# cannot apply to this pipeline.
	WAN_ZONE_DIAGNOSTIC_JSON=''
	WAN_ZONE_FOUND=''
	WAN_ZONE_LOOKUP_ERROR='no_wan_zone'
	WAN_ZONE_FOUND_NAME=''
	WAN_ZONE_SELECTION_FAST=0
	_firewall_show=$(uci -q show firewall 2>/dev/null) || _firewall_show=''
	if wan_log_scan_firewall "$_firewall_show"; then
		_scan_stale=0
		while IFS='|' read -r zone _name _network || [ -n "$zone" ]; do
			[ -n "$zone" ] || continue
			_scan_name="$_name"
			_scan_network="$_network"
			[ -n "$_name" ] || _name="$zone"
			if [ "${1-}" != selection_only ]; then
				wan_log_append_zone_diagnostic "$_name"
			fi
			[ -n "$_network" ] || _network="$_name"
			_is_wan=0
			[ "$_name" = wan ] && _is_wan=1
			case " ${_network} " in
				*' wan '*|*' wan6 '*) _is_wan=1 ;;
			esac
			if [ "$_is_wan" = 1 ]; then
				_type=$(uci -q get "firewall.${zone}" 2>/dev/null || true)
				if [ "$_type" != zone ]; then
					_scan_stale=1
					break
				fi
				_fresh_name=$(uci -q get "firewall.${zone}.name" 2>/dev/null || true)
				_fresh_network=$(uci -q get "firewall.${zone}.network" 2>/dev/null || true)
				if [ "$_fresh_name" != "$_scan_name" ] || [ "$_fresh_network" != "$_scan_network" ]; then
					_scan_stale=1
					break
				fi
				WAN_ZONE_FOUND="$zone"
				WAN_ZONE_FOUND_NAME="$_name"
				WAN_ZONE_SELECTION_FAST=1
				return 0
			fi
		done <<EOF
$WAN_LOG_SCAN
EOF
		[ "$_scan_stale" = 1 ] || return 0
		# The ordinal or its bindings changed since the snapshot. Start the
		# original per-option lookup from a fresh enumeration.
		WAN_ZONE_DIAGNOSTIC_JSON=''
		_firewall_show=$(uci -q show firewall 2>/dev/null) || _firewall_show=''
	fi
	_zones=$(printf '%s\n' "$_firewall_show" \
		| sed -n 's/^firewall\.\([^.=]*\)=zone$/\1/p')
	_fallback_count=$(printf '%s\n' "$_zones" | wc -l) || return 0
	if ! [ "$_fallback_count" -le "$WAN_LOG_FALLBACK_ZONE_LIMIT" ]; then
		WAN_ZONE_LOOKUP_ERROR=wan_zone_limit_exceeded
		return 0
	fi
	# Line-wise here-doc (not an unquoted for-loop): @zone[N] is a glob
	# character class and would expand when cwd contains @zoneN. The
	# while-read stays in the current shell (here-doc, not a pipeline)
	# so WAN_ZONE_* mutations and return reach the caller.
	while IFS= read -r zone || [ -n "$zone" ]; do
		[ -n "$zone" ] || continue
		_name=$(uci -q get "firewall.${zone}.name" 2>/dev/null || true)
		if [ -z "$_name" ]; then
			_name=$(printf '%s\n' "$_firewall_show" \
				| awk -v key="firewall.${zone}.name=" \
					'index($0, key) == 1 {
						value = substr($0, length(key) + 1)
						sub(/^'\''/, "", value)
						sub(/'\''$/, "", value)
						print value
						exit
					}')
		fi
		# UCI permits a zone section without an explicit name. In that case
		# the section id is the effective zone name for omitted network lists.
		[ -n "$_name" ] || _name="$zone"
		if [ "${1-}" != selection_only ]; then
			wan_log_append_zone_diagnostic "$_name"
		fi

		# uci -q get exits 1 on a missing section. Capture with || true so
		# set -e cannot abort inside "$(…)" before || continue.
		_type=$(uci -q get "firewall.${zone}" 2>/dev/null || true)
		[ "$_type" = "zone" ] || continue
		_network=$(uci -q get "firewall.${zone}.network" 2>/dev/null || true)
		[ -n "$_network" ] || _network="$_name"
		_is_wan=0
		[ "$_name" = wan ] && _is_wan=1
		case " ${_network} " in
			*' wan '*|*' wan6 '*) _is_wan=1 ;;
		esac
		if [ "$_is_wan" = 1 ]; then
			WAN_ZONE_FOUND="$zone"
			WAN_ZONE_FOUND_NAME="$_name"
			return 0
		fi
	done <<EOF
$_zones
EOF
	return 0
}

find_wan_zone_section() {
	find_wan_zone_section_state
	printf '%s' "$WAN_ZONE_FOUND"
}

wan_zone_diagnostic_json() {
	printf '[%s]' "${WAN_ZONE_DIAGNOSTIC_JSON:-}"
}

no_wan_zone_error_json() {
	_candidates=$(wan_zone_diagnostic_json)
	printf '{"ok":false,"changed":false,"wan_zone":null,"error":"%s","wan_zone_candidates":%s}' \
		"$WAN_ZONE_LOOKUP_ERROR" "$_candidates"
}

firewall_changes_pending() {
	# uci miss is "no pending changes". set -e cannot apply.
	pending="$(uci -q changes firewall 2>/dev/null || true)"
	[ -n "$pending" ]
}

wan_zone_log_value() {
	zone="$1"
	[ -n "$zone" ] || return 1
	# Unset option is a valid empty value; uci -q get exits 1.
	uci -q get "firewall.${zone}.log" 2>/dev/null || true
}

# Resolve a firewall section id to its canonical cfgXXXX form.
# `uci -X show` disables @type[N] aliases so @zone[0] and
# cfgXXXX for the same anonymous section compare equal. Empty on failure.
uci_canonical_firewall_section() {
	_sid="$1"
	[ -n "$_sid" ] || return 1
	uci -q -X show "firewall.${_sid}" 2>/dev/null \
		| sed -n '1s/^firewall\.\([^=.]*\)=.*/\1/p'
}

# True when two firewall section ids refer to the same WAN zone.
# Compare canonical cfg ids — do NOT treat every name=wan zone as identical
# (duplicate wan sections would under-match foreign .log deltas as ours).
wan_firewall_zone_same() {
	_a="$1"
	_b="$2"
	[ -n "$_a" ] && [ -n "$_b" ] || return 1
	[ "$_a" = "$_b" ] && return 0
	_ca=$(uci_canonical_firewall_section "$_a") || return 1
	_cb=$(uci_canonical_firewall_section "$_b") || return 1
	[ -n "$_ca" ] && [ -n "$_cb" ] && [ "$_ca" = "$_cb" ]
}

wan_log_staged_line_section() {
	_line="$1"
	case "$_line" in
		firewall.*.log+=*|firewall.*.log-=*)
			_rest=${_line#firewall.}
			printf '%s' "${_rest%%.log*}"
			;;
		firewall.*.log=*)
			_rest=${_line#firewall.}
			printf '%s' "${_rest%%.log=*}"
			;;
		-firewall.*.log)
			_rest=${_line#-firewall.}
			printf '%s' "${_rest%.log}"
			;;
		"- firewall."*.log)
			_rest=${_line#- firewall.}
			printf '%s' "${_rest%.log}"
			;;
	esac
}

# Zone ids that may appear in `uci changes` for firewall.<id>.log.
wan_log_staged_zone_ids() {
	_zone="$1"
	_staged="$2"
	_seen="|${_zone}|"
	printf '%s\n' "$_zone"
	while IFS= read -r _line || [ -n "$_line" ]; do
		[ -n "$_line" ] || continue
		_sid=$(wan_log_staged_line_section "$_line")
		[ -n "$_sid" ] || continue
		case "$_seen" in *"|${_sid}|"*) continue ;; esac
		wan_firewall_zone_same "$_zone" "$_sid" || continue
		_seen="${_seen}${_sid}|"
		printf '%s\n' "$_sid"
	done <<EOF
$_staged
EOF
}

# Match only firewall.<zone>.log deltas in `uci changes` — not log_limit.
wan_log_foreign_staged_lines() {
	_zone="$1"
	_staged="$2"
	_ids=$(wan_log_staged_zone_ids "$_zone" "$_staged")
	printf '%s\n' "$_staged" | awk -v ids="$_ids" '
		BEGIN {
			n = split(ids, id, "\n")
			for (i = 1; i <= n; i++) {
				if (id[i] == "") continue
				np++
				p[np] = "firewall." id[i] ".log="
				d[np] = "-firewall." id[i] ".log"
				ds[np] = "- firewall." id[i] ".log"
			}
		}
		NF == 0 { next }
		{
			ours = 0
			for (i = 1; i <= np; i++) {
				if (index($0, p[i]) == 1) { ours = 1; break }
				if ($0 == d[i] || $0 == ds[i]) { ours = 1; break }
			}
			if (!ours) print
		}
	'
}

wan_log_count_our_staged_lines() {
	_zone="$1"
	_staged="$2"
	_ids=$(wan_log_staged_zone_ids "$_zone" "$_staged")
	printf '%s\n' "$_staged" | awk -v ids="$_ids" '
		BEGIN {
			n = split(ids, id, "\n")
			for (i = 1; i <= n; i++) {
				if (id[i] == "") continue
				np++
				p[np] = "firewall." id[i] ".log="
				la[np] = "firewall." id[i] ".log+="
				ld[np] = "firewall." id[i] ".log-="
				d[np] = "-firewall." id[i] ".log"
				ds[np] = "- firewall." id[i] ".log"
			}
		}
		NF == 0 { next }
		{
			for (i = 1; i <= np; i++) {
				if (index($0, p[i]) == 1 || index($0, la[i]) == 1 || index($0, ld[i]) == 1) { c++; break }
				if ($0 == d[i] || $0 == ds[i]) { c++; break }
			}
		}
		END { print c+0 }
	'
}

# Revert only a single staged log delta that still has the value this call
# requested. Repeated or changed same-option entries may belong to a competing
# UCI writer; preserve them rather than reverting an indistinguishable edit.
wan_log_staged_option_matches_target() {
	_zone="$1"
	_target="$2"
	_staged="$3"
	_ids=$(wan_log_staged_zone_ids "$_zone" "$_staged")
	printf '%s\n' "$_staged" | awk -v ids="$_ids" -v target="$_target" '
		BEGIN {
			n = split(ids, id, "\n")
			for (i = 1; i <= n; i++) {
				if (id[i] == "") continue
				p[i] = "firewall." id[i] ".log="
				la[i] = "firewall." id[i] ".log+="
				ld[i] = "firewall." id[i] ".log-="
				d[i] = "-firewall." id[i] ".log"
				ds[i] = "- firewall." id[i] ".log"
			}
		}
		NF == 0 { next }
		{
			for (i = 1; i <= n; i++) {
				if (p[i] != "" && index($0, p[i]) == 1) {
					count++
					value = substr($0, length(p[i]) + 1)
					if (value == target || value == sprintf("%c%s%c", 39, target, 39)) matched = 1
					break
				}
				if (index($0, la[i]) == 1 || index($0, ld[i]) == 1) {
					count++
					break
				}
				if ($0 == d[i] || $0 == ds[i]) {
					count++
					if (target == "") matched = 1
					break
				}
			}
		}
		END { exit !(count == 1 && matched) }
	'
}

wan_log_revert_staged_option_if_ours() {
	_zone="$1"
	_target="$2"
	_staged="$3"
	if ! _before_revert=$(uci -q changes firewall 2>/dev/null); then
		logger -t fwlive "WAN log option-scoped revert could not re-read staged changes" 2>/dev/null || true
		return 1
	fi
	if [ "$_before_revert" != "$_staged" ] \
		|| ! wan_log_staged_option_matches_target "$_zone" "$_target" "$_before_revert"; then
		logger -t fwlive "WAN log option-scoped revert skipped: staged changes changed before cleanup" 2>/dev/null || true
		return 1
	fi
	# UCI's CLI has no atomic compare-and-revert: a non-cooperating writer
	# can still stage the same option after this read and before revert (tracked separately).
	uci -q revert "firewall.${_zone}.log" 2>/dev/null || {
		logger -t fwlive "WAN log option-scoped revert failed for firewall.${_zone}.log" 2>/dev/null || true
		return 1
	}
	# OpenWrt 24.10/25.12 UCI can return success even when its internal
	# revert operation fails. Confirm through a fresh delta read that no log
	# option changes remain before reporting cleanup success.
	if ! _after_revert=$(uci -q changes firewall 2>/dev/null); then
		logger -t fwlive "WAN log option-scoped revert could not be verified" 2>/dev/null || true
		return 1
	fi
	if [ "$(wan_log_count_our_staged_lines "$_zone" "$_after_revert")" -ne 0 ]; then
		logger -t fwlive "WAN log option-scoped revert left a staged delta" 2>/dev/null || true
		return 1
	fi
	return 0
}

wan_log_baseline_path() {
	printf '%s' "$WAN_LOG_BASELINE_FILE"
}

WAN_LOG_BASELINE_FORMAT='FWLIVE_WAN_LOG_BASELINE_V2'

# Older packages read the legacy path as a single UCI value. Keep the
# versioned record separate and leave unbound state for manual recovery.
wan_log_legacy_baseline_exists() {
	[ -e "$WAN_LOG_LEGACY_BASELINE_FILE" ] || [ -L "$WAN_LOG_LEGACY_BASELINE_FILE" ]
}

# Values in the identity record are compared as data, but must remain on one
# line so a partial or hostile UCI value cannot change the record structure.
wan_log_identity_field_safe() {
	case "$1" in
		*'
'*) return 1 ;;
	esac
	return 0
}

# Capture the stable identity of a firewall zone. Anonymous UCI selectors are
# deliberately omitted: @zone[N] is an ordinal and changes when sections move.
# A named UCI id is retained in addition to the effective firewall name and
# the network/device bindings, so a renamed or reassigned named section fails
# closed. WAN_LOG_ZONE_* are set on success.
wan_log_zone_identity_capture() {
	_identity_zone="$1"
	WAN_LOG_ZONE_IDENTITY_NAME=''
	WAN_LOG_ZONE_IDENTITY_NETWORK=''
	WAN_LOG_ZONE_IDENTITY_DEVICE=''
	WAN_LOG_ZONE_IDENTITY_SECTION=''
	WAN_LOG_ZONE_IDENTITY_CLASS_PROVED=0
	[ -n "$_identity_zone" ] || return 1
	_identity_type=$(uci -q get "firewall.${_identity_zone}" 2>/dev/null) || return 1
	[ "$_identity_type" = zone ] || return 1
	_identity_name_failed=0
	_identity_network_failed=0
	_identity_device_failed=0
	_identity_name=$(uci -q get "firewall.${_identity_zone}.name" 2>/dev/null) || _identity_name_failed=1
	case "$_identity_zone" in
		@zone\[*\])
			# An anonymous zone without an explicit name has no stable key.
			[ -n "$_identity_name" ] || return 1
			;;
		*) [ -n "$_identity_name" ] || _identity_name="$_identity_zone" ;;
	esac
	[ -n "$_identity_name" ] || return 1
	wan_log_identity_field_safe "$_identity_name" || return 1
	wan_log_identity_field_safe "$WAN_LOG_ZONE_IDENTITY_SECTION" || return 1
	_identity_network=$(uci -q get "firewall.${_identity_zone}.network" 2>/dev/null) || _identity_network_failed=1
	_identity_device=$(uci -q get "firewall.${_identity_zone}.device" 2>/dev/null) || _identity_device_failed=1
	wan_log_identity_field_safe "$_identity_network" || return 1
	wan_log_identity_field_safe "$_identity_device" || return 1
	wan_log_zone_name_unique "$_identity_name" || return 1
	# A selector's spelling is not its section type: @zone[N] can resolve a
	# named section, and a cfg id can resolve an anonymous one. Use the same
	# validated whole-firewall view that proved name uniqueness to distinguish
	# them. On unsupported output preserve the legacy baseline binding, but
	# mark its class unproved so compensation cannot follow an ordinal.
	if [ "${WAN_LOG_UNIQUE_SCAN_OK:-0}" = 1 ]; then
		_identity_canonical=$(uci_canonical_firewall_section "$_identity_zone") || return 1
		[ -n "$_identity_canonical" ] || return 1
		while IFS='|' read -r _identity_candidate _identity_candidate_name _identity_candidate_network \
			|| [ -n "$_identity_candidate" ]; do
			[ "$_identity_candidate" != "$_identity_canonical" ] \
				|| WAN_LOG_ZONE_IDENTITY_SECTION="$_identity_canonical"
		done <<EOF
$WAN_LOG_SCAN
EOF
		_identity_again=$(uci_canonical_firewall_section "$_identity_zone") || return 1
		[ "$_identity_again" = "$_identity_canonical" ] || return 1
		WAN_LOG_ZONE_IDENTITY_CLASS_PROVED=1
	else
		case "$_identity_zone" in @zone\[*\]) ;; *) WAN_LOG_ZONE_IDENTITY_SECTION="$_identity_zone" ;; esac
	fi
	wan_log_identity_field_safe "$WAN_LOG_ZONE_IDENTITY_SECTION" || return 1
	WAN_LOG_ZONE_IDENTITY_NAME="$_identity_name"
	WAN_LOG_ZONE_IDENTITY_NETWORK="$_identity_network"
	WAN_LOG_ZONE_IDENTITY_DEVICE="$_identity_device"
	return 0
}

# Compare the whole selected section except the log option that this helper
# changes. A named UCI id can be deleted and reused with the same WAN name and
# bindings; those fields alone do not prove that rollback still owns it.
wan_log_operation_nonlog_snapshot() {
	_op_snapshot_id="$1"
	_op_snapshot_show=$(uci -q -X show "firewall.${_op_snapshot_id}" 2>/dev/null) || return 1
	case "$_op_snapshot_show" in
		"firewall.${_op_snapshot_id}=zone"*) ;;
		*) return 1 ;;
	esac
	# Reject multiline or duplicate UCI records before removing the one log
	# record. Otherwise a continuation inside another option could masquerade
	# as a log line and disappear from the ownership comparison.
	wan_log_scan_section "$_op_snapshot_id" "$_op_snapshot_show" || return 1
	printf '%s\n' "$_op_snapshot_show" \
		| awk -v logline="firewall.${_op_snapshot_id}.log=" 'index($0, logline) != 1'
}

# Only used when reporting a mismatch: distinguish an absent optional field
# from a failed read of a configured field. UCI resolves anonymous selectors to
# a cfg id in section show output; require every record to use that exact id.
wan_log_identity_failed_fields_absent() {
	[ "$_identity_name_failed$_identity_network_failed$_identity_device_failed" = 000 ] && return 0
	[ "$_identity_name_failed" = 0 ] || [ -z "$_identity_name" ] || [ "$_identity_name" = "$_identity_zone" ] || return 1
	[ "$_identity_network_failed" = 0 ] || [ -z "$_identity_network" ] || return 1
	[ "$_identity_device_failed" = 0 ] || [ -z "$_identity_device" ] || return 1
	_identity_show=$(uci -q show "firewall.${_identity_zone}" 2>/dev/null) || return 1
	_identity_header=''
	while IFS= read -r _identity_line || [ -n "$_identity_line" ]; do
		if [ -z "$_identity_header" ]; then
			case "$_identity_line" in firewall.*=zone) ;; *) return 1 ;; esac
			_identity_header=${_identity_line#firewall.}
			_identity_header=${_identity_header%=zone}
			case "$_identity_zone" in
				@zone\[*\])
					case "$_identity_header" in cfg*) ;; *) return 1 ;; esac
					_identity_cfg_suffix=${_identity_header#cfg}
					case "$_identity_cfg_suffix" in ''|*[!0-9a-f]*) return 1 ;; esac
					;;
				*) [ "$_identity_header" = "$_identity_zone" ] || return 1 ;;
			esac
			continue
		fi
		case "$_identity_line" in
			"firewall.${_identity_header}.name="*) [ "$_identity_name_failed" = 0 ] || return 1 ;;
			"firewall.${_identity_header}.network="*) [ "$_identity_network_failed" = 0 ] || return 1 ;;
			"firewall.${_identity_header}.device="*) [ "$_identity_device_failed" = 0 ] || return 1 ;;
			"firewall.${_identity_header}."*=*) ;;
			*) return 1 ;;
		esac
	done <<EOF
$_identity_show
EOF
	[ -n "$_identity_header" ]
}

# Both toggles pin the forward write independently of the uninstall marker.
# Rollback additionally requires a framed non-log snapshot.
wan_log_operation_capture() {
	WAN_LOG_OPERATION_READY=0
	WAN_LOG_OPERATION_RACED=0
	WAN_LOG_OPERATION_SELECTOR="$1"
	wan_log_zone_identity_capture "$1" || return 1
	wan_log_identity_failed_fields_absent || return 1
	WAN_LOG_OPERATION_NAME="$WAN_LOG_ZONE_IDENTITY_NAME"
	WAN_LOG_OPERATION_NETWORK="$WAN_LOG_ZONE_IDENTITY_NETWORK"
	WAN_LOG_OPERATION_DEVICE="$WAN_LOG_ZONE_IDENTITY_DEVICE"
	WAN_LOG_OPERATION_SECTION="$WAN_LOG_ZONE_IDENTITY_SECTION"
	WAN_LOG_OPERATION_CLASS_PROVED="$WAN_LOG_ZONE_IDENTITY_CLASS_PROVED"
	if [ "$WAN_LOG_OPERATION_CLASS_PROVED" = 1 ]; then
		WAN_LOG_OPERATION_WRITE_ID="$_identity_canonical"
	else
		WAN_LOG_OPERATION_WRITE_ID=$(uci_canonical_firewall_section "$1") || return 1
	fi
	[ -n "$WAN_LOG_OPERATION_WRITE_ID" ] || return 1
	WAN_LOG_OPERATION_SNAPSHOT_READY=0
	WAN_LOG_OPERATION_NONLOG_SNAPSHOT=''
	if WAN_LOG_OPERATION_NONLOG_SNAPSHOT=$(wan_log_operation_nonlog_snapshot "$WAN_LOG_OPERATION_WRITE_ID"); then
		WAN_LOG_OPERATION_SNAPSHOT_READY=1
	fi
	WAN_LOG_OPERATION_READY=1
	return 0
}

wan_log_operation_matches() {
	[ "${WAN_LOG_OPERATION_READY:-0}" = 1 ] || return 1
	wan_log_zone_identity_capture "$1" || return 1
	wan_log_identity_failed_fields_absent || return 1
	[ "$WAN_LOG_ZONE_IDENTITY_NAME" = "$WAN_LOG_OPERATION_NAME" ] \
		&& [ "$WAN_LOG_ZONE_IDENTITY_NETWORK" = "$WAN_LOG_OPERATION_NETWORK" ] \
		&& [ "$WAN_LOG_ZONE_IDENTITY_DEVICE" = "$WAN_LOG_OPERATION_DEVICE" ] \
		&& { [ "${WAN_LOG_OPERATION_CLASS_PROVED:-0}" != 1 ] \
			|| { [ "$WAN_LOG_ZONE_IDENTITY_CLASS_PROVED" = 1 ] \
				&& [ "$WAN_LOG_ZONE_IDENTITY_SECTION" = "$WAN_LOG_OPERATION_SECTION" ]; }; }
}

wan_log_operation_nonlog_matches() {
	[ "${WAN_LOG_OPERATION_SNAPSHOT_READY:-0}" != 1 ] \
		|| [ "$(wan_log_operation_nonlog_snapshot "$WAN_LOG_OPERATION_WRITE_ID")" = "$WAN_LOG_OPERATION_NONLOG_SNAPSHOT" ]
}

# Bind the compensation ticket to the section used by the forward write. If
# an independently committed edit changes identity during the operation,
# retain existing staging behavior but never authorize later compensation.
wan_log_operation_attest() {
	if [ "${WAN_LOG_OPERATION_READY:-0}" = 1 ] \
		&& { ! wan_log_operation_matches "$1" || ! wan_log_operation_nonlog_matches; }; then
		WAN_LOG_OPERATION_READY=0
		WAN_LOG_OPERATION_RACED=1
	fi
	return 0
}

# Do not follow a moved ordinal during rollback. For anonymous zones pin a
# fresh cfg id and verify both it and the selector around the mapping read.
wan_log_operation_rollback_id() {
	[ "${WAN_LOG_OPERATION_READY:-0}" = 1 ] || return 1
	# Without a framed whole-section snapshot, a named id can be recycled
	# with identical WAN identity fields. Keep the forward toggle available,
	# but never compensate a section whose ownership cannot be proved.
	[ "${WAN_LOG_OPERATION_SNAPSHOT_READY:-0}" = 1 ] || return 1
	wan_log_operation_nonlog_matches || return 1
	_selector="$WAN_LOG_OPERATION_SELECTOR"
	wan_log_operation_matches "$_selector" || return 1
	case "$_selector" in
		@zone\[*\])
			[ "${WAN_LOG_OPERATION_CLASS_PROVED:-0}" = 1 ] || return 1
			_op_id=$(uci_canonical_firewall_section "$_selector") || return 1
			[ -n "$_op_id" ] || return 1
			wan_log_operation_matches "$_op_id" || return 1
			wan_log_operation_matches "$_selector" || return 1
			_op_again=$(uci_canonical_firewall_section "$_selector") || return 1
			[ "$_op_again" = "$_op_id" ] || return 1
			;;
		*) _op_id="$_selector" ;;
	esac
	printf '%s' "$_op_id"
}

# Zone names must be unique across the firewall config for name-based
# anonymous identity to be meaningful. If UCI cannot enumerate the sections,
# fail closed instead of guessing.
wan_log_zone_name_unique() {
	_unique_name="$1"
	_unique_show=$(uci -q show firewall 2>/dev/null) || return 1
	WAN_LOG_UNIQUE_SCAN_OK=0
	if wan_log_scan_firewall "$_unique_show"; then
		WAN_LOG_UNIQUE_SCAN_OK=1
		_unique_count=0
		while IFS='|' read -r _unique_zone _unique_candidate _unique_network || [ -n "$_unique_zone" ]; do
			[ -n "$_unique_zone" ] || continue
			if [ -z "$_unique_candidate" ]; then
				case "$_unique_zone" in
					@zone\[*\]) continue ;;
					*) _unique_candidate="$_unique_zone" ;;
				esac
			fi
			[ "$_unique_candidate" != "$_unique_name" ] || _unique_count=$((_unique_count + 1))
		done <<EOF
$WAN_LOG_SCAN
EOF
		[ "$_unique_count" -eq 1 ]
		return $?
	fi
	_unique_zones=$(printf '%s\n' "$_unique_show" \
		| sed -n 's/^firewall\.\([^.=]*\)=zone$/\1/p')
	_fallback_count=$(printf '%s\n' "$_unique_zones" | wc -l) || return 1
	[ "$_fallback_count" -le "$WAN_LOG_FALLBACK_ZONE_LIMIT" ] || return 1
	_unique_count=0
	while IFS= read -r _unique_zone || [ -n "$_unique_zone" ]; do
		[ -n "$_unique_zone" ] || continue
		_unique_type=$(uci -q get "firewall.${_unique_zone}" 2>/dev/null || true)
		[ "$_unique_type" = zone ] || continue
		_unique_candidate=$(uci -q get "firewall.${_unique_zone}.name" 2>/dev/null || true)
		if [ -z "$_unique_candidate" ]; then
			case "$_unique_zone" in
				@zone\[*\]) continue ;;
				*) _unique_candidate="$_unique_zone" ;;
			esac
		fi
		if [ "$_unique_candidate" = "$_unique_name" ]; then
			_unique_count=$((_unique_count + 1))
		fi
	done <<EOF
$_unique_zones
EOF
	[ "$_unique_count" -eq 1 ]
}

# Read the versioned marker into WAN_LOG_BASELINE_* globals. An unbound
# legacy marker makes the active baseline ambiguous.
wan_log_baseline_read() {
	_read_path="$1"
	wan_log_legacy_baseline_exists && return 1
	[ -f "$_read_path" ] && [ ! -L "$_read_path" ] || return 1
	# A failed redirection on the special builtin exec can exit the shell,
	# bypassing prerm's best-effort error handling. Keep the reads in this
	# shell while letting a compound command report an open failure normally.
	{
		IFS= read -r _read_format <&8 || return 1
		IFS= read -r _read_name <&8 || return 1
		IFS= read -r _read_network <&8 || return 1
		IFS= read -r _read_device <&8 || return 1
		IFS= read -r _read_section <&8 || return 1
		IFS= read -r _read_value <&8 || return 1
		if IFS= read -r _read_extra <&8; then
			_read_extra_rc=0
		else
			_read_extra_rc=$?
		fi
	} 8<"$_read_path" || return 1
	if [ "$_read_extra_rc" -eq 0 ] || [ -n "$_read_extra" ]; then
		return 1
	fi
	[ "$_read_format" = "$WAN_LOG_BASELINE_FORMAT" ] || return 1
	[ -n "$_read_name" ] || return 1
	wan_log_identity_field_safe "$_read_name" || return 1
	wan_log_identity_field_safe "$_read_network" || return 1
	wan_log_identity_field_safe "$_read_device" || return 1
	case "$_read_section" in
		-) ;;
		'') return 1 ;;
	esac
	wan_log_identity_field_safe "$_read_section" || return 1
	case "$_read_value" in
		*[!0-9]*) return 1 ;;
	esac
	WAN_LOG_BASELINE_NAME="$_read_name"
	WAN_LOG_BASELINE_NETWORK="$_read_network"
	WAN_LOG_BASELINE_DEVICE="$_read_device"
	[ "$_read_section" = - ] && _read_section=''
	WAN_LOG_BASELINE_SECTION="$_read_section"
	WAN_LOG_BASELINE_VALUE="$_read_value"
	return 0
}

wan_log_baseline_identity_matches_zone() {
	_baseline_zone="$1"
	wan_log_zone_identity_capture "$_baseline_zone" || return 1
	wan_log_baseline_identity_matches_capture "${2:-0}"
}

wan_log_baseline_identity_matches_capture() {
	_ignore_section="${1:-0}"
	[ "$WAN_LOG_ZONE_IDENTITY_NAME" = "$WAN_LOG_BASELINE_NAME" ] \
		&& [ "$WAN_LOG_ZONE_IDENTITY_NETWORK" = "$WAN_LOG_BASELINE_NETWORK" ] \
		&& [ "$WAN_LOG_ZONE_IDENTITY_DEVICE" = "$WAN_LOG_BASELINE_DEVICE" ] \
		&& { [ "$_ignore_section" = 1 ] \
			|| [ "$WAN_LOG_ZONE_IDENTITY_SECTION" = "$WAN_LOG_BASELINE_SECTION" ]; }
}

wan_log_resolve_baseline_restore_zone() {
	find_wan_zone_section_state selection_only
	_baseline_zone="$WAN_ZONE_FOUND"
	[ -n "$_baseline_zone" ] || return 1
	wan_log_baseline_identity_matches_zone "$_baseline_zone" || return 1
	case "$_baseline_zone" in
		@zone\[*\])
			# Pin the anonymous section before any read or write. The cfg id is
			# runtime-only: it can change when sections move or are replaced,
			# so post-commit/reload paths resolve identity again.
			_baseline_write_id=$(uci_canonical_firewall_section "$_baseline_zone") || return 1
			# Verify the resolved cfg id itself. If @zone[N] moved between the
			# selector lookup and `uci -X show`, this catches a cfg id for a
			# different zone before any read or write can use it.
			wan_log_baseline_identity_matches_zone "$_baseline_write_id" 1 || return 1
			find_wan_zone_section_state selection_only
			_baseline_after_zone="$WAN_ZONE_FOUND"
			[ -n "$_baseline_after_zone" ] || return 1
			wan_log_baseline_identity_matches_zone "$_baseline_after_zone" || return 1
			_baseline_after_id=$(uci_canonical_firewall_section "$_baseline_after_zone") || return 1
			[ "$_baseline_after_id" = "$_baseline_write_id" ] || return 1
			;;
		*) _baseline_write_id="$_baseline_zone" ;;
	esac
	[ -n "$_baseline_write_id" ] || return 1
	WAN_LOG_BASELINE_RESTORE_SECTION="$_baseline_zone"
	WAN_LOG_BASELINE_RESTORE_WRITE_ID="$_baseline_write_id"
	return 0
}

# Read through a runtime section id only while it still names the validated
# zone. If the anonymous ordinal moves around the read, retry with a fresh id;
# after three changes fail closed.
wan_log_baseline_read_current_value() {
	_read_attempt=0
	while [ "$_read_attempt" -lt 3 ]; do
		wan_log_resolve_baseline_restore_zone || return 1
		_read_before_section="$WAN_LOG_BASELINE_RESTORE_SECTION"
		_read_before_id="$WAN_LOG_BASELINE_RESTORE_WRITE_ID"
		_read_value=$(wan_zone_log_value "$_read_before_id")
		wan_log_resolve_baseline_restore_zone || return 1
		_read_after_id="$WAN_LOG_BASELINE_RESTORE_WRITE_ID"
		if [ "$_read_before_id" = "$_read_after_id" ]; then
			WAN_LOG_BASELINE_CURRENT_SELECTOR="$_read_before_section"
			WAN_LOG_BASELINE_CURRENT_WRITE_ID="$_read_before_id"
			WAN_LOG_BASELINE_CURRENT_VALUE="$_read_value"
			return 0
		fi
		_read_attempt=$((_read_attempt + 1))
	done
	return 1
}

# A failed `uci get` and an absent option both read as empty. Confirm absence
# from the freshly pinned section before treating unset as numeric zero.
wan_log_baseline_current_log_absent() {
	_unset_id="$WAN_LOG_BASELINE_CURRENT_WRITE_ID"
	_unset_show=$(uci -q show "firewall.${_unset_id}" 2>/dev/null) || return 1
	_unset_header=0
	while IFS= read -r _unset_line || [ -n "$_unset_line" ]; do
		if [ "$_unset_header" = 0 ]; then
			[ "$_unset_line" = "firewall.${_unset_id}=zone" ] || return 1
			_unset_header=1
			continue
		fi
		case "$_unset_line" in
			"firewall.${_unset_id}.log="*) return 1 ;;
			"firewall.${_unset_id}."*=*) ;;
			*) return 1 ;;
		esac
	done <<EOF
$_unset_show
EOF
	[ "$_unset_header" = 1 ]
}

wan_log_baseline_marker_matches_expected() {
	_marker_path="$1"
	wan_log_baseline_read "$_marker_path" || return 1
	[ "$WAN_LOG_BASELINE_NAME" = "$WAN_LOG_RESTORE_EXPECTED_NAME" ] \
		&& [ "$WAN_LOG_BASELINE_NETWORK" = "$WAN_LOG_RESTORE_EXPECTED_NETWORK" ] \
		&& [ "$WAN_LOG_BASELINE_DEVICE" = "$WAN_LOG_RESTORE_EXPECTED_DEVICE" ] \
		&& [ "$WAN_LOG_BASELINE_SECTION" = "$WAN_LOG_RESTORE_EXPECTED_SECTION" ] \
		&& [ "$WAN_LOG_BASELINE_VALUE" = "$WAN_LOG_RESTORE_EXPECTED_VALUE" ]
}

# Capture one whole-firewall selection/uniqueness view and its selected
# section, then verify that both describe the expected identity. Unsupported
# encodings or any inconsistency fall back to the conservative resolver.
wan_log_snapshot_fast_read() {
	_fast_selector="$1"
	_fast_show=$(uci -q show firewall 2>/dev/null) || return 1
	wan_log_scan_firewall "$_fast_show" || return 1
	_fast_selected=''
	_fast_count=0
	while IFS='|' read -r _fast_zone _fast_name _fast_network || [ -n "$_fast_zone" ]; do
		[ -n "$_fast_zone" ] || continue
		_fast_effective="$_fast_name"
		[ -n "$_fast_effective" ] || _fast_effective="$_fast_zone"
		case "$_fast_zone:$_fast_name" in
			@zone\[*\]:) ;;
			*) [ "$_fast_effective" != "$WAN_LOG_BASELINE_NAME" ] || _fast_count=$((_fast_count + 1)) ;;
		esac
		_fast_raw_network="$_fast_network"
		[ -n "$_fast_network" ] || _fast_network="$_fast_effective"
		if [ -z "$_fast_selected" ]; then
			case " $_fast_network " in
				*' wan '*|*' wan6 '*) _fast_selected="$_fast_zone" ;;
				*) [ "$_fast_effective" != wan ] || _fast_selected="$_fast_zone" ;;
			esac
			if [ -n "$_fast_selected" ]; then
				_fast_selected_name="$_fast_name"
				_fast_selected_network="$_fast_raw_network"
			fi
		fi
	done <<EOF
$WAN_LOG_SCAN
EOF
	[ "$_fast_count" -eq 1 ] && [ "$_fast_selected" = "$_fast_selector" ] || return 1
	_fast_section=$(uci -q show "firewall.${_fast_selector}" 2>/dev/null) || return 1
	wan_log_scan_section "$_fast_selector" "$_fast_section" || return 1
	[ "$WAN_LOG_SECTION_NAME" = "$_fast_selected_name" ] \
		&& [ "$WAN_LOG_SECTION_NETWORK" = "$_fast_selected_network" ] || return 1
	_fast_name="$WAN_LOG_SECTION_NAME"
	_fast_section_id="$_section_header"
	case "$_fast_selector" in
		@zone\[*\]) [ -n "$_fast_name" ] || return 1; _fast_named='' ;;
		*) [ -n "$_fast_name" ] || _fast_name="$_fast_selector"; _fast_named="$_fast_selector" ;;
	esac
	[ "$_fast_name" = "$WAN_LOG_BASELINE_NAME" ] \
		&& [ "$WAN_LOG_SECTION_NETWORK" = "$WAN_LOG_BASELINE_NETWORK" ] \
		&& [ "$WAN_LOG_SECTION_DEVICE" = "$WAN_LOG_BASELINE_DEVICE" ] \
		&& [ "$_fast_named" = "$WAN_LOG_BASELINE_SECTION" ] || return 1
	# A configured empty option is not proof of an absent option.
	[ -n "$WAN_LOG_SECTION_LOG" ] || [ "$WAN_LOG_SECTION_LOG_PRESENT" = 0 ] || return 1
	case "$WAN_LOG_SECTION_LOG" in *[!0-9]*) return 1 ;; esac
	return 0
}

wan_log_snapshot_fast_current() {
	_fast_original_selector="$1"
	wan_log_snapshot_fast_read "$_fast_original_selector" || return 1
	_fast_first_id="$_fast_section_id"
	_fast_first_value="$WAN_LOG_SECTION_LOG"
	_fast_first_present="$WAN_LOG_SECTION_LOG_PRESENT"
	wan_log_snapshot_fast_read "$_fast_original_selector" || return 1
	[ "$_fast_first_id" = "$_fast_section_id" ] \
		&& [ "$_fast_first_value" = "$WAN_LOG_SECTION_LOG" ] \
		&& [ "$_fast_first_present" = "$WAN_LOG_SECTION_LOG_PRESENT" ] || return 1
	WAN_LOG_BASELINE_CURRENT_SELECTOR="$_fast_original_selector"
	WAN_LOG_BASELINE_CURRENT_WRITE_ID="$_fast_section_id"
	WAN_LOG_BASELINE_CURRENT_VALUE="$WAN_LOG_SECTION_LOG"
	current="$WAN_LOG_SECTION_LOG"
	return 0
}

# Read the current value only from the captured WAN identity. A failed
# get must not be mistaken for an unset option, which also reads as empty.
wan_log_snapshot_read_current() {
	_snapshot_selector="$1"
	wan_log_identity_failed_fields_absent || return 1
	WAN_LOG_BASELINE_NAME="$WAN_LOG_ZONE_IDENTITY_NAME"
	WAN_LOG_BASELINE_NETWORK="$WAN_LOG_ZONE_IDENTITY_NETWORK"
	WAN_LOG_BASELINE_DEVICE="$WAN_LOG_ZONE_IDENTITY_DEVICE"
	WAN_LOG_BASELINE_SECTION="$WAN_LOG_ZONE_IDENTITY_SECTION"
	if wan_log_snapshot_fast_current "$_snapshot_selector"; then
		return 0
	fi
	wan_log_baseline_read_current_value || return 1
	[ "$WAN_LOG_BASELINE_CURRENT_SELECTOR" = "$_snapshot_selector" ] || return 1
	wan_log_identity_failed_fields_absent || return 1
	_snapshot_current="$WAN_LOG_BASELINE_CURRENT_VALUE"
	if [ -z "$_snapshot_current" ]; then
		_snapshot_id="$WAN_LOG_BASELINE_CURRENT_WRITE_ID"
		wan_log_baseline_current_log_absent || return 1
		wan_log_baseline_read_current_value || return 1
		[ "$WAN_LOG_BASELINE_CURRENT_SELECTOR" = "$_snapshot_selector" ] || return 1
		[ "$WAN_LOG_BASELINE_CURRENT_WRITE_ID" = "$_snapshot_id" ] || return 1
		[ -z "$WAN_LOG_BASELINE_CURRENT_VALUE" ] || return 1
		wan_log_identity_failed_fields_absent || return 1
	fi
	current="$_snapshot_current"
}

# Snapshot firewall.<wan>.log once before the first enable changes UCI.
# An empty value in the versioned marker means the option was unset. Skipped
# when a matching, zone-bound baseline already exists.
# Return 2 for an unbound legacy marker, 3 for a confirmed identity
# mismatch, 4 for a stale value on mutating Enable, and 1 for other failures.
# Disable does not snapshot: a pre-existing/foreign log bit is an operator
# request to turn logging off; uninstall must not put that bit back.
maybe_snapshot_wan_log_baseline() {
	zone="$1"
	path="$(wan_log_baseline_path)"
	[ -n "$zone" ] || return 1
	wan_log_legacy_baseline_exists && return 2
	[ -L "$path" ] && return 1
	if [ -e "$path" ]; then
		# A mutating Enable requires a baseline that belongs to this zone.
		# Preserve malformed versioned markers for manual recovery.
		wan_log_baseline_read "$path" || return 1
		wan_log_zone_identity_capture "$zone" || return 1
		if ! wan_log_baseline_identity_matches_capture; then
			wan_log_identity_failed_fields_absent || return 1
			return 3
		fi
		# A mutating Enable cannot reuse a baseline from an earlier disable
		# after the operator changed the already-off mask.
		if [ "$#" -eq 1 ]; then
			wan_log_snapshot_read_current "$zone" || return 1
			_baseline_mask=$(wan_filter_log_decimal "${WAN_LOG_BASELINE_VALUE:-0}") || return 4
			_current_mask=$(wan_filter_log_decimal "${current:-0}") || return 4
			[ "$_baseline_mask" = "$_current_mask" ] || return 4
		fi
		return 0
	fi
	_dir=$(dirname "$path")
	[ -n "$_dir" ] || return 1
	[ -L "$_dir" ] && return 1
	mkdir -p "$_dir" 2>/dev/null || return 1
	[ -L "$_dir" ] && return 1
	[ -L "$path" ] && return 1
	# Production path only: tests relocate WAN_LOG_BASELINE_FILE.
	if [ -z "${FWLIVE_WAN_LOG_BASELINE_FILE:-}" ] && [ "$path" = /etc/fwlive/wan-log-baseline-v2 ]; then
		wan_log_lock_dir_safe "$_dir" || return 1
	fi
	wan_log_zone_identity_capture "$zone" || return 1
	if [ -n "${WAN_LOG_EXPECTED_WRITE_ID:-}" ]; then
		[ "$WAN_LOG_ZONE_IDENTITY_NAME" = "$WAN_LOG_OPERATION_NAME" ] \
			&& [ "$WAN_LOG_ZONE_IDENTITY_NETWORK" = "$WAN_LOG_OPERATION_NETWORK" ] \
			&& [ "$WAN_LOG_ZONE_IDENTITY_DEVICE" = "$WAN_LOG_OPERATION_DEVICE" ] \
			&& [ "$WAN_LOG_ZONE_IDENTITY_SECTION" = "$WAN_LOG_OPERATION_SECTION" ] || return 1
		wan_log_operation_nonlog_matches || return 1
		_snapshot_pinned_id=$(uci_canonical_firewall_section "$zone") || return 1
		[ "$_snapshot_pinned_id" = "$WAN_LOG_EXPECTED_WRITE_ID" ] || return 1
	fi
	if [ "$#" -ge 2 ]; then
		current="$2"
	else
		wan_log_snapshot_read_current "$zone" || return 1
	fi
	case "$current" in
		*[!0-9]*) return 1 ;;
	esac
	_tmp=$(mktemp "${path}.XXXXXX") || return 1
	if ! printf '%s\n%s\n%s\n%s\n%s\n%s\n' \
		"$WAN_LOG_BASELINE_FORMAT" \
		"$WAN_LOG_ZONE_IDENTITY_NAME" \
		"$WAN_LOG_ZONE_IDENTITY_NETWORK" \
		"$WAN_LOG_ZONE_IDENTITY_DEVICE" \
		"${WAN_LOG_ZONE_IDENTITY_SECTION:--}" \
		"$current" >"$_tmp"; then
		rm -f "$_tmp"
		return 1
	fi
	chmod 0600 "$_tmp" 2>/dev/null || {
		rm -f "$_tmp"
		return 1
	}
	[ -L "$path" ] && {
		rm -f "$_tmp"
		return 1
	}
	if ! mv -f "$_tmp" "$path" 2>/dev/null; then
		rm -f "$_tmp"
		return 1
	fi
	return 0
}

# Restore WAN zone log from the install-time baseline (package prerm).
# No-op when baseline is missing. Returns 1 on failure; baseline file is
# kept until restore commits and the post-restore firewall reload succeeds.
#
# Hold the logging lock across the current-value read, equality check,
# and commit — otherwise a concurrent enable can snapshot the old baseline
# (or race the unlink) and lose the only restore value. Reload runs
# without the lock (BusyBox flock has no -w); unlink after a successful
# reload.
restore_wan_log_baseline() {
	path="$(wan_log_baseline_path)"
	[ -L "$path" ] && {
		logger -t fwlive "WAN log baseline restore skipped: baseline is a symlink" 2>/dev/null || true
		return 1
	}
	if [ ! -e "$path" ] && ! wan_log_legacy_baseline_exists; then
		return 0
	fi
	if ! acquire_wan_log_lock; then
		logger -t fwlive "WAN log baseline restore skipped: lock unavailable" 2>/dev/null || true
		return 1
	fi
	if wan_log_legacy_baseline_exists; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore skipped: legacy marker has no zone identity" 2>/dev/null || true
		return 1
	fi
	if ! wan_log_baseline_read "$path"; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore skipped: baseline read or format failed" 2>/dev/null || true
		return 1
	fi
	if ! wan_log_resolve_baseline_restore_zone; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore skipped: WAN zone identity unavailable or changed" 2>/dev/null || true
		return 1
	fi
	zone="$WAN_LOG_BASELINE_RESTORE_SECTION"
	write_zone="$WAN_LOG_BASELINE_RESTORE_WRITE_ID"
	zone_json=$(json_null_or_string "$zone")
	baseline="$WAN_LOG_BASELINE_VALUE"
	WAN_LOG_RESTORE_EXPECTED_NAME="$WAN_LOG_BASELINE_NAME"
	WAN_LOG_RESTORE_EXPECTED_NETWORK="$WAN_LOG_BASELINE_NETWORK"
	WAN_LOG_RESTORE_EXPECTED_DEVICE="$WAN_LOG_BASELINE_DEVICE"
	WAN_LOG_RESTORE_EXPECTED_SECTION="$WAN_LOG_BASELINE_SECTION"
	WAN_LOG_RESTORE_EXPECTED_VALUE="$WAN_LOG_BASELINE_VALUE"
	if firewall_changes_pending; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore skipped: firewall changes pending" 2>/dev/null || true
		return 1
	fi
	if ! wan_log_baseline_read_current_value; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore skipped: zone changed during read" 2>/dev/null || true
		return 1
	fi
	zone="$WAN_LOG_BASELINE_CURRENT_SELECTOR"
	write_zone="$WAN_LOG_BASELINE_CURRENT_WRITE_ID"
	current="$WAN_LOG_BASELINE_CURRENT_VALUE"
	# Matching values can retry a failed reload without rewriting UCI.
	# Compare numeric masks only when the raw forms differ, and retain the
	# current spelling for the checks after reload.
	_same_mask=0
	if [ "$current" = "$baseline" ]; then
		_same_mask=1
	elif _current_mask=$(wan_filter_log_decimal "${current:-0}") \
		&& _baseline_mask=$(wan_filter_log_decimal "${baseline:-0}") \
		&& [ "$_current_mask" = "$_baseline_mask" ] \
		&& ! wan_filter_log_enabled "$_current_mask"; then
		_same_mask=1
	fi
	if [ "$_same_mask" = 1 ]; then
		_check_absent=0
		if [ -z "$current" ]; then
			if ! wan_log_baseline_current_log_absent; then
				release_wan_log_lock
				logger -t fwlive "WAN log baseline restore skipped: unset value not confirmed" 2>/dev/null || true
				return 1
			fi
			_check_absent=1
		fi
		release_wan_log_lock
		if ! restore_wan_log_after_reload "$path" "$zone" "$baseline" "$current" "$_check_absent"; then
			return 1
		fi
		return 0
	fi
	# A different already-off mask is an operator change, not our enabled
	# value. Never restore a stale baseline over it.
	if ! wan_filter_log_enabled "$current"; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore skipped: disabled value differs from baseline" 2>/dev/null || true
		return 1
	fi
	# The marker owns only the filter-log bit. A later operator change to any
	# other bit must not be replaced by the older saved mask on uninstall.
	# Compare decimal values so raw spellings such as 002 and 2 agree. Empty
	# denotes an unset/zero baseline; malformed or oversized masks fail closed.
	_baseline_off=$(wan_filter_log_decimal "${baseline:-0}") || _baseline_off=''
	_current_off=$(wan_filter_log_clear_value "$current")
	_current_off=$(wan_filter_log_decimal "${_current_off:-0}") || _current_off=''
	if [ -z "$_baseline_off" ] || [ -z "$_current_off" ] \
		|| [ "$_current_off" != "$_baseline_off" ]; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore skipped: enabled mask differs from saved baseline; marker retained for review" 2>/dev/null || true
		return 1
	fi
	_commit_rc=0
	commit_wan_log_change "$zone" "$zone_json" "$baseline" \
		"$write_zone" baseline_identity "$current" || _commit_rc=$?
	if [ "$_commit_rc" -eq 2 ]; then
		# Commit landed; live fw4 still needs a reload. Baseline file
		# stays so a later restore can retry — read-back was not ours.
		release_wan_log_lock
		reload_firewall || logger -t fwlive "WAN log baseline restore: firewall reload failed after raced commit" 2>/dev/null || true
		logger -t fwlive "WAN log baseline restore: post-commit verify raced" 2>/dev/null || true
		return 1
	fi
	if [ "$_commit_rc" -ne 0 ]; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore: commit gate failed" 2>/dev/null || true
		return 1
	fi
	release_wan_log_lock
	if ! restore_wan_log_after_reload "$path" "$zone" "$baseline"; then
		return 1
	fi
	return 0
}

# Reload without the logging lock (BusyBox flock has no -w). Re-acquire
# before unlinking so a concurrent enable cannot snapshot-skip then leave
# UCI off the saved baseline while this path still deletes the marker.
restore_wan_log_after_reload() {
	path="$1"
	zone="$2"
	baseline="$3"
	_restore_expected_current="${4-$baseline}"
	_restore_check_absent="${5:-0}"
	if ! reload_firewall; then
		logger -t fwlive "WAN log baseline restored; firewall reload failed" 2>/dev/null || true
		return 1
	fi
	if ! acquire_wan_log_lock; then
		logger -t fwlive "WAN log baseline restore: lock unavailable after reload" 2>/dev/null || true
		return 1
	fi
	if ! wan_log_baseline_marker_matches_expected "$path"; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore: marker changed during reload" 2>/dev/null || true
		return 1
	fi
	if ! wan_log_baseline_read_current_value; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore: zone identity changed after reload" 2>/dev/null || true
		return 1
	fi
	zone="$WAN_LOG_BASELINE_CURRENT_WRITE_ID"
	current="$WAN_LOG_BASELINE_CURRENT_VALUE"
	if [ "${current:-}" != "${_restore_expected_current:-}" ] \
		|| { [ "$_restore_check_absent" = 1 ] && ! wan_log_baseline_current_log_absent; }; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore: post-reload verify raced" 2>/dev/null || true
		return 1
	fi
	# Re-resolve once more around the final read and unlink. Anonymous section
	# ordinals can move while firewall reload runs, so each read is pinned to
	# the identity-derived runtime cfg id, never the earlier @zone[N].
	if ! wan_log_baseline_read_current_value; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore: zone identity changed during verification" 2>/dev/null || true
		return 1
	fi
	zone="$WAN_LOG_BASELINE_CURRENT_WRITE_ID"
	current="$WAN_LOG_BASELINE_CURRENT_VALUE"
	if [ "${current:-}" != "${_restore_expected_current:-}" ] \
		|| { [ "$_restore_check_absent" = 1 ] && ! wan_log_baseline_current_log_absent; } \
		|| ! wan_log_baseline_marker_matches_expected "$path"; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore: marker or zone changed before retirement" 2>/dev/null || true
		return 1
	fi
	[ -L "$path" ] && {
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore: marker became a symlink" 2>/dev/null || true
		return 1
	}
	if ! rm -f "$path"; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore: marker removal failed" 2>/dev/null || true
		return 1
	fi
	release_wan_log_lock
	return 0
}

wan_filter_log_enabled() {
	log_val=$(wan_filter_log_decimal "$1") || return 1
	[ $((log_val & 1)) -ne 0 ]
}

wan_filter_log_decimal() {
	_log_val="$1"
	case "$_log_val" in
		''|*[!0-9]*) return 1 ;;
	esac
	# Bitmask option. Reject oversized digit runs before $(( )) so a
	# 20-digit UCI value cannot kill dash or wrap on BusyBox.
	if [ "${#_log_val}" -gt 10 ]; then
		return 1
	fi
	while [ "${_log_val#0}" != "$_log_val" ]; do
		_log_val=${_log_val#0}
	done
	[ -n "$_log_val" ] || _log_val=0
	printf '%s' "$_log_val"
}

wan_filter_log_target_value() {
	current=$(wan_filter_log_decimal "$1") || {
		printf '1'
		return 0
	}
	if wan_filter_log_enabled "$current"; then
		printf '%s' "$current"
		return 0
	fi
	printf '%d' $((current | 1))
}

# Clear filter-log bit 0 only. Prints remaining value, or empty when the option
# should be deleted (no bits left / non-numeric / already empty).
wan_filter_log_clear_value() {
	current=$(wan_filter_log_decimal "$1") || {
		printf ''
		return 0
	}
	cleared=$((current & ~1))
	if [ "$cleared" -eq 0 ]; then
		printf ''
	else
		printf '%d' "$cleared"
	fi
}

read_nf_log_backend() {
	path="$1"
	[ -f "$path" ] || return 1
	val=$(cat "$path" 2>/dev/null) || return 1
	# Sysctl values are single-line, but trim surrounding whitespace before
	# interpreting the no-backend sentinel. This keeps a malformed `NONE `
	# value from becoming a fail-open logger.
	while case "$val" in [[:space:]]*) true ;; *) false ;; esac; do
		val=${val#?}
	done
	while case "$val" in *[[:space:]]) true ;; *) false ;; esac; do
		val=${val%?}
	done
	[ -n "$val" ] || return 1
	case "$val" in
		[Nn][Oo][Nn][Ee]) return 1 ;;
	esac
	return 0
}

nf_log_family_available() {
	family="$1"
	case "$family" in
		ipv4)
			# Supported fwlive deployments require IPv4 for the WAN path.
			return 0
			;;
		ipv6)
			# Content probe: missing/empty => stack absent; any row
			# (including lo ::1) => stack present. Not a WAN check.
			path="${FWLIVE_IPV6_AVAILABLE_PATH:-$NF_LOG_IPV6_AVAILABLE_PATH}"
			[ -r "$path" ] || return 1
			grep -q '[^[:space:]]' "$path" 2>/dev/null
			;;
		*)
			return 1
			;;
	esac
}

check_nf_log_ipv4() {
	read_nf_log_backend "$NF_LOG_IPV4"
}

check_nf_log_ipv6() {
	# Effective readiness: an absent IPv6 stack is not a blocker.  When
	# if_inet6 has any address, including lo, the IPv6 logger is required.
	nf_log_family_available ipv6 || return 0
	read_nf_log_backend "$NF_LOG_IPV6"
}

compute_nf_log_state() {
	NF_LOG_IPV4_READY=false
	check_nf_log_ipv4 && NF_LOG_IPV4_READY=true
	NF_LOG_IPV6_READY=false
	check_nf_log_ipv6 && NF_LOG_IPV6_READY=true
	NF_LOG_STATE_COMPUTED=1
}

logging_blockers_append() {
	blocker="$1"
	[ -n "$blocker" ] || return 0
	esc=$(printf '%s' "$blocker" | json_escape)
	if [ -n "$LOGGING_BLOCKERS" ]; then
		LOGGING_BLOCKERS="${LOGGING_BLOCKERS},"
	fi
	LOGGING_BLOCKERS="${LOGGING_BLOCKERS}\"${esc}\""
}

logging_warnings_append() {
	warning="$1"
	[ -n "$warning" ] || return 0
	esc=$(printf '%s' "$warning" | json_escape)
	if [ -n "$LOGGING_WARNINGS" ]; then
		LOGGING_WARNINGS="${LOGGING_WARNINGS},"
	fi
	LOGGING_WARNINGS="${LOGGING_WARNINGS}\"${esc}\""
}

collect_logging_blockers() {
	zone="$1"
	LOGGING_BLOCKERS=''
	[ "$NF_LOG_STATE_COMPUTED" = 1 ] || compute_nf_log_state

	[ -n "$zone" ] || logging_blockers_append "$WAN_ZONE_LOOKUP_ERROR"
	[ "$NF_LOG_IPV4_READY" = true ] || logging_blockers_append 'nf_log_ipv4_missing'
	[ "$NF_LOG_IPV6_READY" = true ] || logging_blockers_append 'nf_log_ipv6_missing'

	# Report via LOGGING_BLOCKERS, not exit status: return 1 would abort
	# build_logging_status_json under set -e.
	return 0
}

legacy_iptables_active() {
	for _path in \
		"${FWLIVE_IP_TABLES_NAMES_PATH:-/proc/net/ip_tables_names}" \
		"${FWLIVE_IP6_TABLES_NAMES_PATH:-/proc/net/ip6_tables_names}"; do
		if [ -r "$_path" ] && grep -q '[^[:space:]]' "$_path" 2>/dev/null; then
			return 0
		fi
	done
	return 1
}

collect_logging_warnings() {
	LOGGING_WARNINGS=''

	# Diagnostic only: supported releases use nftables, but a registered legacy
	# iptables table can still exist in the namespace visible to rpcd. LuCI
	# surfaces this warning in the backend label; it must not affect readiness
	# or the enable gate. A registered table can come from a loaded module even
	# when it has no rules, so this is inventory evidence, not proof of traffic.
	legacy_iptables_active && logging_warnings_append 'legacy_iptables_detected'

	# Report via LOGGING_WARNINGS, not exit status.
	return 0
}

json_null_or_string() {
	val="$1"
	if [ -z "$val" ]; then
		printf 'null'
	else
		esc=$(printf '%s' "$val" | json_escape)
		printf '"%s"' "$esc"
	fi
}

build_logging_status_json() {
	find_wan_zone_section_state
	zone=$WAN_ZONE_FOUND
	candidates=$(wan_zone_diagnostic_json)
	NF_LOG_STATE_COMPUTED=0
	compute_nf_log_state
	# Empty zone / unset log bit are valid; set -e cannot apply.
	log_val=$(wan_zone_log_value "$zone") || log_val=
	# Unset log_limit is a valid empty value; uci -q get exits 1.
	limit_val=
	if [ -n "$zone" ]; then
		limit_val=$(uci -q get "firewall.${zone}.log_limit" 2>/dev/null || true)
	fi
	wan_log=false
	if wan_filter_log_enabled "$log_val"; then
		wan_log=true
	fi

	nf4=$NF_LOG_IPV4_READY
	nf6=$NF_LOG_IPV6_READY

	collect_logging_blockers "$zone"
	blockers="[${LOGGING_BLOCKERS:-}]"
	collect_logging_warnings
	warnings="[${LOGGING_WARNINGS:-}]"

	ready=false
	if [ -n "$zone" ] && [ "$wan_log" = true ] && [ "$nf4" = true ] && [ "$nf6" = true ]; then
		ready=true
	fi
	weak_device=false
	[ "$(weak_device_detected)" = true ] && weak_device=true

	zone_json=$(json_null_or_string "$zone")
	limit_json=$(json_null_or_string "$limit_val")

	printf '{"wan_zone":%s,"wan_zone_candidates":%s,"wan_log":%s,"wan_log_limit":%s,"nf_log_ipv4":%s,"nf_log_ipv6":%s,"ready":%s,"weak_device":%s,"blockers":%s,"warnings":%s}' \
		"$zone_json" "$candidates" "$wan_log" "$limit_json" "$nf4" "$nf6" "$ready" "$weak_device" "$blockers" "$warnings"
}

reload_firewall() {
	if [ -x /etc/init.d/firewall ]; then
		/etc/init.d/firewall reload >/dev/null 2>&1
		return $?
	fi
	return 1
}

# Best-effort UCI rollback when firewall reload fails after commit.
restore_wan_zone_log() {
	zone="$1"
	previous="$2"
	_rollback_operation="${3:-0}"
	_rollback_write_zone="$zone"
	[ -n "$zone" ] || return 1
	if [ "$_rollback_operation" = 1 ]; then
		_rollback_checked=$(wan_log_operation_rollback_id) || return 1
		[ "$_rollback_checked" = "$_rollback_write_zone" ] || return 1
	fi
	# Refuse to publish unrelated staged firewall deltas.
	if firewall_changes_pending; then
		logger -t fwlive "WAN log rollback skipped: firewall changes pending" 2>/dev/null || true
		return 1
	fi
	# Record this write before touching UCI. If generation tracking is
	# unavailable, do not commit an untracked rollback over another caller.
	wan_log_generation_bump >/dev/null || {
		logger -t fwlive "WAN log rollback skipped: commit generation unavailable" 2>/dev/null || true
		return 1
	}
	# If another writer stages a firewall delta after this point, the
	# post-stage guard may revert our option only when its staged log
	# delta is still uniquely identifiable; otherwise it preserves the
	# ambiguous same-option change.
	# Fail closed if set/delete never staged. Swallowed rc plus an empty
	# changes list would make `uci commit` succeed as a no-op.
	if [ -z "$previous" ]; then
		if ! uci -q delete "firewall.${zone}.log" 2>/dev/null; then
			return 1
		fi
	else
		if ! uci -q set "firewall.${zone}.log=${previous}" 2>/dev/null; then
			return 1
		fi
	fi
	if [ "$_rollback_operation" = 1 ]; then
		_rollback_checked=$(wan_log_operation_rollback_id) || _rollback_checked=''
		if [ "$_rollback_checked" != "$_rollback_write_zone" ]; then
			# A recycled runtime id cannot prove who owns even a matching delta.
			# Preserve all staging for inspection rather than revert by that id.
			logger -t fwlive "WAN log rollback skipped: zone identity changed after staging; inspect firewall staged changes" 2>/dev/null || true
			return 1
		fi
	fi
	_staged=$(uci -q changes firewall 2>/dev/null || true)
	_foreign=$(wan_log_foreign_staged_lines "$zone" "$_staged")
	_our_count=$(wan_log_count_our_staged_lines "$zone" "$_staged")
	if [ -n "$_foreign" ] || [ "$_our_count" -ne 1 ] \
		|| ! wan_log_staged_option_matches_target "$zone" "$previous" "$_staged"; then
		if ! wan_log_revert_staged_option_if_ours "$zone" "$previous" "$_staged"; then
			logger -t fwlive "WAN log rollback left staged log option after foreign or ambiguous change" 2>/dev/null || true
		fi
		logger -t fwlive "WAN log rollback skipped after stage: firewall changes staged by another writer" 2>/dev/null || true
		return 1
	fi
	if ! uci commit firewall 2>/dev/null; then
		# Remove only a uniquely identifiable staged rollback option. A
		# config-wide revert could discard unrelated or competing UCI writes.
		_staged=$(uci -q changes firewall 2>/dev/null || true)
		if ! wan_log_revert_staged_option_if_ours "$zone" "$previous" "$_staged"; then
			logger -t fwlive "WAN log rollback cleanup failed; staged option may remain" 2>/dev/null || true
		fi
		return 1
	fi
	if [ "$_rollback_operation" = 1 ]; then
		_rollback_checked=$(wan_log_operation_rollback_id) || return 1
		verify_wan_log_commit "$_rollback_checked" "$previous" || return 1
	fi
	return 0
}

# Stage + commit the WAN log bit. Caller MUST hold the logging lock; this
# closes the read->compute->set->commit window so a concurrent toggle cannot
# commit between our read and our write (no lost update / no stale overwrite).
#
# TOCTOU hardening: UCI staging is global per config file, so a
# non-cooperating writer (another admin's `uci set`, the LuCI firewall page)
# can stage a delta AFTER the toggle's early firewall_changes_pending check.
# Staging and committing therefore live INSIDE this function, gated by:
#   1. a pending re-check BEFORE our own delta exists in staging (foreign-only);
#   2. a post-stage re-check AFTER our set/delete: if anything besides our
#      log option is staged, revert only a single exact log delta and abort;
#      preserve ambiguous same-option changes and all foreign staging.
# The reload-failure rollback has its own pre/post-stage guard for the same
# reason; it must not bypass this invariant merely because it is compensating
# for a failed reload.
# Residual window: a writer that stages between the post-stage check and
# `uci commit` can still ride along; post-commit verification detects a
# mismatched log bit and reports firewall_commit_raced (no blind-revert).
# Same-option races (another writer also staging firewall.<wan>.log) are
# not distinguishable in the changes list. Pre-stage races report
# firewall_changes_pending: the LuCI view already maps it to the accurate
# "another change is staged" notice.
#
# target: value to stage; EMPTY means delete the option (bit fully cleared).
# Prints the failure JSON and returns 1 on abort or failure.
verify_wan_log_commit() {
	zone="$1"
	expected="$2"
	readback="$(uci -q get "firewall.${zone}.log" 2>/dev/null || true)"
	if [ -n "$expected" ]; then
		[ "$readback" = "$expected" ] && return 0
		return 1
	fi
	[ -z "$readback" ] && return 0
	return 1
}

commit_wan_log_change() {
	zone="$1"
	zone_json="$2"
	target="$3"
	write_zone="${4:-$zone}"
	verify_mode="${5:-}"
	WAN_LOG_COMMIT_GENERATION='unavailable'
	# The caller must provide the exact raw mask used to compute the target;
	# an empty sixth argument is a meaningful, unset value.
	if [ "$#" -lt 6 ]; then
		wan_log_error_json "$zone_json" wan_zone_identity_changed
		return 1
	fi
	_gate_expected="$6"

	# Last-moment guard: runs before OUR delta is staged, so a
	# non-empty changes list here can only be a foreign writer's race.
	if firewall_changes_pending; then
		logger -t fwlive "WAN log toggle aborted at commit gate: firewall changes staged by another writer" 2>/dev/null || true
		wan_log_error_json "$zone_json" firewall_changes_pending
		return 1
	fi

	# Refuse a mask changed since the caller computed its target. In particular,
	# an external commit is invisible to the pending-changes check above.
	previous=$(wan_zone_log_value "$write_zone")
	if [ -z "$previous" ] && [ "$verify_mode" = operation_identity ]; then
		if ! wan_log_snapshot_read_current "$zone"; then
			wan_log_error_json "$zone_json" wan_zone_identity_changed
			return 1
		fi
		previous="$current"
	fi
	if [ "$previous" != "$_gate_expected" ]; then
		logger -t fwlive "WAN log toggle aborted: current log value changed before staging" 2>/dev/null || true
		wan_log_error_json "$zone_json" wan_zone_identity_changed
		return 1
	fi
	if [ "$verify_mode" = operation_identity ]; then
		wan_log_operation_attest "$write_zone"
		if [ "${WAN_LOG_OPERATION_RACED:-0}" = 1 ]; then
			logger -t fwlive "WAN log toggle aborted: operation zone identity changed" 2>/dev/null || true
			wan_log_error_json "$zone_json" wan_zone_identity_changed
			return 1
		fi
	fi
	if [ "$verify_mode" = baseline_identity ]; then
		if ! wan_log_resolve_baseline_restore_zone \
			|| [ "$WAN_LOG_BASELINE_RESTORE_WRITE_ID" != "$write_zone" ]; then
			wan_log_error_json "$zone_json" baseline_identity_changed
			return 1
		fi
	fi

	# Advance the revision only after the pre-stage checks have succeeded.
	_generation=$(wan_log_generation_bump) || {
		wan_log_tracking_failed_json "$zone_json"
		return 1
	}
	WAN_LOG_COMMIT_GENERATION="$_generation"

	if [ -n "$target" ]; then
		if ! uci set "firewall.${write_zone}.log=${target}"; then
			wan_log_error_json "$zone_json" uci_set_failed
			return 1
		fi
	else
		if ! uci delete "firewall.${write_zone}.log"; then
			wan_log_error_json "$zone_json" uci_delete_failed
			return 1
		fi
	fi
	_stage_zone="$write_zone"
	if [ "$verify_mode" = operation_identity ]; then
		wan_log_operation_attest "$write_zone"
		if [ "${WAN_LOG_OPERATION_RACED:-0}" = 1 ]; then
			# The ordinal may now name another zone. Even one exact delta can
			# have been replaced by another writer, so do not revert it here.
			logger -t fwlive "WAN log toggle: operation zone identity changed after staging; inspect firewall staged changes" 2>/dev/null || true
			logger -t fwlive "WAN log toggle aborted after staging: operation zone identity changed" 2>/dev/null || true
			wan_log_error_json "$zone_json" wan_zone_identity_changed
			return 1
		fi
	fi
	if [ "$verify_mode" = baseline_identity ]; then
		if ! wan_log_resolve_baseline_restore_zone \
			|| [ "$WAN_LOG_BASELINE_RESTORE_WRITE_ID" != "$write_zone" ]; then
			_staged=$(uci -q changes firewall 2>/dev/null || true)
			# The exact selector passed to uci set/delete is the only safe
			# cleanup target when libuci has reassigned an anonymous cfg id.
			if ! wan_log_revert_staged_option_if_ours "$write_zone" "$target" "$_staged"; then
				logger -t fwlive "WAN log baseline restore left staged state after zone identity changed" 2>/dev/null || true
			fi
			wan_log_error_json "$zone_json" baseline_identity_changed
			return 1
		fi
	fi

	# Post-stage guard: anything besides our log option is foreign. Revert the
	# single expected log delta without touching other options; if the staged
	# log state is ambiguous, preserve it rather than discard a same-option edit.
	_staged=$(uci -q changes firewall 2>/dev/null || true)
	_foreign=$(wan_log_foreign_staged_lines "$_stage_zone" "$_staged")
	_our_count=$(wan_log_count_our_staged_lines "$_stage_zone" "$_staged")
	if [ -n "$_foreign" ] || [ "$_our_count" -ne 1 ] \
		|| ! wan_log_staged_option_matches_target "$_stage_zone" "$target" "$_staged"; then
		if ! wan_log_revert_staged_option_if_ours "$_stage_zone" "$target" "$_staged"; then
			logger -t fwlive "WAN log toggle left staged log option after foreign or ambiguous change" 2>/dev/null || true
		fi
		logger -t fwlive "WAN log toggle aborted after stage: firewall changes staged by another writer" 2>/dev/null || true
		wan_log_error_json "$zone_json" firewall_changes_pending
		return 1
	fi

	if ! uci commit firewall; then
		# UCI option-scoped revert clears our exact delta without discarding
		# unrelated staging. If a competing same-option write makes ownership
		# ambiguous, preserve it and leave a diagnostic instead.
		_staged=$(uci -q changes firewall 2>/dev/null || true)
		if ! wan_log_revert_staged_option_if_ours "$_stage_zone" "$target" "$_staged"; then
			logger -t fwlive "WAN log commit failed with ambiguous or foreign changes staged — not reverting (uci_commit_failed)" 2>/dev/null || true
		fi
		wan_log_error_json "$zone_json" uci_commit_failed
		return 1
	fi

	# Post-commit verification: confirm the committed config really
	# carries what we wrote (empty target = option must now be gone/empty).
	# A mismatch means another writer overtook the commit: warn loudly but do
	# NOT blind-revert (that would destroy unrelated committed data). Return 2
	# so the caller still reloads (live fw4 must track committed UCI) and then
	# reports firewall_commit_raced instead of ok:true. Do not print JSON here:
	# reload may still fail. Return 1 is reserved for pre-commit aborts that
	# already printed an error body.
	verify_zone="$write_zone"
	if [ "$verify_mode" = operation_identity ]; then
		wan_log_operation_attest "$write_zone"
		if [ "${WAN_LOG_OPERATION_RACED:-0}" = 1 ]; then
			logger -t fwlive "WAN log post-commit verify skipped: operation zone identity changed" 2>/dev/null || true
			return 2
		fi
	fi
	if [ "$verify_mode" = baseline_identity ]; then
		if ! wan_log_resolve_baseline_restore_zone; then
			logger -t fwlive "WAN log baseline post-commit verify skipped: zone identity changed" 2>/dev/null || true
			return 2
		fi
		verify_zone="$WAN_LOG_BASELINE_RESTORE_WRITE_ID"
	fi
	if ! verify_wan_log_commit "$verify_zone" "$target"; then
		logger -t fwlive "WAN log post-commit verify FAILED: wrote '${target:-<deleted>}', read back differs" 2>/dev/null || true
		return 2
	fi
	return 0
}

# Caller MUST have released the logging lock. rc from commit_wan_log_change:
# 0 — our target is committed; reload and report success.
# 1 — abort JSON already printed; no commit, skip reload.
# 2 — commit succeeded but verify raced; still reload, then report
#     firewall_commit_raced (or firewall_reload_failed). Do not use
#     reload_and_report_wan_log: a reload failure must not restore
#     `previous` over a foreign committed value.
report_wan_log_after_commit() {
	_rc="$1"
	zone_json="$2"
	_drop_baseline=0
	# The optional eighth argument opts in only when its value is exactly 1.
	# Argument count alone must never authorize deleting recovery state.
	if [ "${8:-0}" = 1 ]; then
		_drop_baseline=1
	fi
	if [ "$_rc" -eq 1 ]; then
		return 0
	fi
	if [ "$_rc" -eq 2 ]; then
		if ! reload_firewall; then
			logger -t fwlive "Firewall reload failed after raced WAN log commit" 2>/dev/null || true
			wan_log_error_json "$zone_json" firewall_reload_failed
			return 0
		fi
		if [ "$_drop_baseline" -eq 1 ]; then
			if ! drop_wan_log_baseline_after_disable "$3" "$WAN_LOG_COMMIT_GENERATION"; then
				logger -t fwlive "WAN log baseline cleanup failed after raced commit" 2>/dev/null || true
			fi
		fi
		wan_log_error_json "$zone_json" firewall_commit_raced
		return 0
	fi
	# Forward only the five documented operation fields plus an explicit flag;
	# unrelated trailing caller arguments must not shift into the flag position.
	reload_and_report_wan_log "$3" "$4" "$5" "$6" "$7" \
		"$zone_json" "$WAN_LOG_COMMIT_GENERATION" "$_drop_baseline"
}

# Firewall reload + best-effort UCI rollback on reload failure. The reload
# itself runs WITHOUT the logging lock (it can take seconds and a held lock
# makes concurrent toggles poll across WAN_LOG_LOCK_WAIT_SEC one-second
# intervals, plus command and scheduling overhead).
#
# The ROLLBACK re-acquires the lock and checks the generation captured at
# commit time. Value equality alone misses an off->on ABA while reload runs.
# All fwlive writers advance the same generation under the lock before UCI
# changes, so rollback proceeds only when no later writer has intervened.
# The lock is held only for the few uci commands of the restore (short
# critical section), never across the reload. If reacquisition or generation
# verification fails, skip rollback and report the reload failure.
reload_and_report_wan_log() {
	zone="$1"
	previous="$2"
	committed="$3"
	fail_msg="$4"
	success_msg="$5"
	zone_json="$6"
	committed_generation="$7"
	_drop_baseline=0
	if [ "${8:-0}" = 1 ]; then
		_drop_baseline=1
	fi

	if ! reload_firewall; then
		# Re-acquire the logging lock so the rollback decision is atomic
		# against concurrent toggles and check for an intervening ABA.
		if acquire_wan_log_lock; then
			current_generation=$(wan_log_generation_read 2>/dev/null || true)
			_rollback_id=$(wan_log_operation_rollback_id) || _rollback_id=''
			now=''
			[ -z "$_rollback_id" ] || now="$(wan_zone_log_value "$_rollback_id")"
			if [ -n "$committed_generation" ] \
				&& [ "$committed_generation" != unavailable ] \
				&& [ "$current_generation" = "$committed_generation" ] \
				&& [ -n "$_rollback_id" ] \
				&& [ "$now" = "$committed" ]; then
				# No later fwlive commit attempt advanced the generation, and
				# UCI still carries this caller's committed value.
				if restore_wan_zone_log "$_rollback_id" "$previous" 1; then
					logger -t fwlive "$fail_msg" 2>/dev/null || true
				else
					logger -t fwlive "Firewall reload failed; WAN log rollback skipped (pending changes or restore failed)" 2>/dev/null || true
				fi
			elif [ -z "$_rollback_id" ]; then
				logger -t fwlive "Firewall reload failed; WAN zone identity changed or unavailable — rollback skipped" 2>/dev/null || true
			else
				# A later writer may have left the same value (ABA), or the
				# revision may be unavailable. Do not clobber that intent.
				logger -t fwlive "Firewall reload failed; WAN log changed concurrently or revision unavailable — rollback skipped" 2>/dev/null || true
			fi
			release_wan_log_lock
		else
			# Cannot re-acquire the lock: skip the rollback, report the
			# reload failure. The next toggle self-corrects the state.
			logger -t fwlive "Firewall reload failed; rollback lock unavailable — skipped" 2>/dev/null || true
		fi
		wan_log_error_json "$zone_json" firewall_reload_failed
		return 0
	fi
	if [ "$_drop_baseline" -eq 1 ] && ! drop_wan_log_baseline_after_disable "$zone" "$committed_generation"; then
		printf '{"ok":false,"changed":true,"wan_zone":%s,"error":"baseline_cleanup_failed"}' "$zone_json"
		return 0
	fi
	logger -t fwlive "$success_msg" 2>/dev/null || true
	printf '{"ok":true,"changed":true,"wan_zone":%s}' "$zone_json"
	return 0
}

# After a successful disable/reload, discard the uninstall marker unless a
# later fwlive toggle has taken ownership again. Pending external UCI edits
# are preserved by retiring the stale marker too; a valid `uci show` confirms
# the config is readable before unlinking it.
drop_wan_log_baseline_after_disable() {
	drop_zone="$1"
	drop_generation="$2"
	_drop_path="$(wan_log_baseline_path)"
	[ -f "$_drop_path" ] && [ ! -L "$_drop_path" ] || return 0
	if ! acquire_wan_log_lock; then
		return 0
	fi
	if ! uci -q show "firewall.${drop_zone}" >/dev/null 2>&1; then
		release_wan_log_lock
		return 0
	fi
	_drop_current_generation=$(wan_log_generation_read 2>/dev/null) || {
		release_wan_log_lock
		return 0
	}
	if [ -z "$drop_generation" ] || [ "$drop_generation" = unavailable ] \
		|| [ "$_drop_current_generation" != "$drop_generation" ]; then
		release_wan_log_lock
		return 0
	fi
	if ! wan_log_baseline_read "$_drop_path"; then
		# Keep unreadable, malformed, and unbound legacy state for recovery.
		release_wan_log_lock
		logger -t fwlive "WAN log baseline retained: marker identity could not be verified" 2>/dev/null || true
		return 0
	fi
	# Retire a versioned marker only when Disable started on its zone and
	# that identity still resolves as the selected WAN zone after reload.
	if [ "${WAN_LOG_DISABLE_IDENTITY_READY:-0}" != 1 ] \
		|| [ "$WAN_LOG_DISABLE_IDENTITY_NAME" != "$WAN_LOG_BASELINE_NAME" ] \
		|| [ "$WAN_LOG_DISABLE_IDENTITY_NETWORK" != "$WAN_LOG_BASELINE_NETWORK" ] \
		|| [ "$WAN_LOG_DISABLE_IDENTITY_DEVICE" != "$WAN_LOG_BASELINE_DEVICE" ] \
		|| [ "$WAN_LOG_DISABLE_IDENTITY_SECTION" != "$WAN_LOG_BASELINE_SECTION" ] \
		|| ! wan_log_resolve_baseline_restore_zone; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline retained: Disable zone identity does not match marker" 2>/dev/null || true
		return 0
	fi
	if ! rm -f "$_drop_path" 2>/dev/null; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline retained: marker removal failed" 2>/dev/null || true
		return 1
	fi
	release_wan_log_lock
	return 0
}

# $1=enable checks nf_log. Capture the selected zone before either writer
# acquires the lock. Failure prints JSON and returns non-zero.
wan_log_capture_toggle() {
	find_wan_zone_section_state
	zone=$WAN_ZONE_FOUND
	if [ -z "$zone" ]; then
		no_wan_zone_error_json
		return 1
	fi
	zone_json=$(json_null_or_string "$zone")
	if [ "${1-}" = enable ]; then
		NF_LOG_STATE_COMPUTED=0
		compute_nf_log_state
		if [ "$NF_LOG_IPV4_READY" != true ] || [ "$NF_LOG_IPV6_READY" != true ]; then
			wan_log_error_json "$zone_json" nf_log_missing
			return 1
		fi
	fi
	# A replacement can inherit both the ordinal and the name. Bracket
	# identity capture with the selection snapshot, including on fallback.
	_toggle_selected_name="$WAN_ZONE_FOUND_NAME"
	_toggle_capture_error=''
	if ! wan_log_operation_capture "$zone"; then
		if [ "${1-}" != enable ]; then
			wan_log_error_json "$zone_json" wan_zone_identity_changed
			return 1
		fi
		_toggle_capture_error=baseline_snapshot_failed
	elif [ -z "$_firewall_show" ] || [ "$WAN_LOG_OPERATION_NAME" != "$_toggle_selected_name" ] \
		|| ! _toggle_after=$(uci -q show firewall 2>/dev/null) \
		|| [ "$_toggle_after" != "$_firewall_show" ]; then
		wan_log_error_json "$zone_json" wan_zone_identity_changed
		return 1
	fi
}

# Validate the captured selection. Success leaves the lock held.
wan_log_lock_toggle() {
	# Locked critical section: read->compute->stage->commit for firewall.<zone>.log.
	# The log bit is re-read AFTER acquiring the lock so the target is computed
	# from the latest committed value; a concurrent toggle cannot interleave.
	# Staging + commit live inside commit_wan_log_change behind its last-moment
	# firewall_changes_pending re-check: a foreign writer racing between
	# the pending check below and the commit aborts the toggle instead of having
	# its half-finished delta published with our log bit.
	if ! acquire_wan_log_lock; then
		wan_log_error_json "$zone_json" lock_failed
		return 1
	fi
	if firewall_changes_pending; then
		release_wan_log_lock
		wan_log_error_json "$zone_json" firewall_changes_pending
		return 1
	fi
	# Keep lock and pending-change errors ahead of Enable snapshot errors.
	if [ -n "$_toggle_capture_error" ]; then
		release_wan_log_lock
		wan_log_error_json "$zone_json" "$_toggle_capture_error"
		return 1
	fi
	# Recheck the bindings and selection before either toggle reads the
	# current mask, publishes a marker or acts on an already-set bit.
	if ! wan_log_operation_matches "$zone" \
		|| ! wan_log_operation_selection_matches "$zone"; then
		release_wan_log_lock
		wan_log_error_json "$zone_json" wan_zone_identity_changed
		return 1
	fi
}

wan_log_toggle_preamble() {
	if [ "${2-}" != captured ]; then
		wan_log_capture_toggle "${1-}" || return 1
	fi
	wan_log_lock_toggle
}

wan_log_operation_selection_matches() {
	_toggle_expected_zone="$1"
	find_wan_zone_section_state selection_only
	# The selector alone is not an identity: a reordered anonymous WAN can
	# still be the new @zone[0]. Restore the caller's zone after the lookup.
	zone="$_toggle_expected_zone"
	[ "${WAN_LOG_OPERATION_READY:-0}" = 1 ] \
		&& [ "$WAN_ZONE_FOUND" = "$_toggle_expected_zone" ] \
		&& [ "$WAN_ZONE_FOUND_NAME" = "$WAN_LOG_OPERATION_NAME" ] || return 1
	_toggle_selected_id=$(uci_canonical_firewall_section "$WAN_ZONE_FOUND") || return 1
	[ "$_toggle_selected_id" = "$WAN_LOG_OPERATION_WRITE_ID" ] || return 1
	# Unsupported whole-firewall output takes the conservative identity path.
	[ "$WAN_ZONE_SELECTION_FAST" = 1 ] || wan_log_operation_matches "$WAN_ZONE_FOUND"
}

enable_wan_logging() {
	wan_log_toggle_preamble enable "${1-}" || return 0
	current=$(wan_zone_log_value "$WAN_LOG_OPERATION_WRITE_ID")
	if wan_filter_log_enabled "$current"; then
		# Already-on with a lost baseline: reconstruct the value before this
		# package's owned filter-log bit was enabled. Preserve other log-mask
		# bits so uninstall cannot erase unrelated logging settings. The helper
		# skips an existing baseline. Snapshot failures are ignored on this path.
		baseline=$(wan_filter_log_clear_value "$current")
		WAN_LOG_EXPECTED_WRITE_ID="$WAN_LOG_OPERATION_WRITE_ID"
		_snapshot_rc=0
		maybe_snapshot_wan_log_baseline "$zone" "$baseline" || _snapshot_rc=$?
		WAN_LOG_EXPECTED_WRITE_ID=''
		if [ "$_snapshot_rc" -ne 0 ] && ! wan_log_operation_matches "$zone"; then
			release_wan_log_lock
			wan_log_error_json "$zone_json" wan_zone_identity_changed
			return 0
		fi
		if ! wan_log_operation_selection_matches "$zone"; then
			release_wan_log_lock
			wan_log_error_json "$zone_json" wan_zone_identity_changed
			return 0
		fi
		# This no-op path has no commit gate. Revalidate the pinned section
		# after marker publication before claiming that Enable is unchanged.
		wan_log_operation_attest "$WAN_LOG_OPERATION_WRITE_ID"
		if [ "${WAN_LOG_OPERATION_RACED:-0}" = 1 ]; then
			release_wan_log_lock
			wan_log_error_json "$zone_json" wan_zone_identity_changed
			return 0
		fi
		if ! wan_log_generation_bump >/dev/null; then
			release_wan_log_lock
			wan_log_tracking_failed_json "$zone_json"
			return 0
		fi
		release_wan_log_lock
		printf '{"ok":true,"changed":false,"wan_zone":%s}' "$zone_json"
		return 0
	fi
	_snapshot_rc=0
	WAN_LOG_EXPECTED_WRITE_ID="$WAN_LOG_OPERATION_WRITE_ID"
	maybe_snapshot_wan_log_baseline "$zone" || _snapshot_rc=$?
	WAN_LOG_EXPECTED_WRITE_ID=''
	if [ "$_snapshot_rc" -ne 0 ]; then
		release_wan_log_lock
		case "$_snapshot_rc" in
			2) wan_log_error_json "$zone_json" legacy_baseline_present ;;
			3) wan_log_error_json "$zone_json" baseline_identity_mismatch ;;
			4) wan_log_error_json "$zone_json" baseline_value_mismatch ;;
			*) wan_log_error_json "$zone_json" baseline_snapshot_failed ;;
		esac
		return 0
	fi

	# The marker and the forward write must refer to the same captured zone.
	# This catches a reorder between publication and the old operation capture.
	if [ "$WAN_LOG_BASELINE_NAME" != "$WAN_LOG_OPERATION_NAME" ] \
		|| [ "$WAN_LOG_BASELINE_NETWORK" != "$WAN_LOG_OPERATION_NETWORK" ] \
		|| [ "$WAN_LOG_BASELINE_DEVICE" != "$WAN_LOG_OPERATION_DEVICE" ] \
		|| [ "$WAN_LOG_BASELINE_SECTION" != "$WAN_LOG_OPERATION_SECTION" ]; then
		release_wan_log_lock
		wan_log_error_json "$zone_json" wan_zone_identity_changed
		return 0
	fi
	# The marker was published only for the originally selected WAN. Another
	# privileged writer can commit a reorder during its atomic rename; do not
	# write the former WAN when a different section now wins selection.
	if ! wan_log_operation_selection_matches "$zone"; then
		release_wan_log_lock
		wan_log_error_json "$zone_json" wan_zone_identity_changed
		return 0
	fi
	target=$(wan_filter_log_target_value "$current")
	_commit_rc=0
	commit_wan_log_change "$zone" "$zone_json" "$target" \
		"$WAN_LOG_OPERATION_WRITE_ID" operation_identity "$current" || _commit_rc=$?
	release_wan_log_lock
	report_wan_log_after_commit "$_commit_rc" "$zone_json" \
		"$zone" "$current" "$target" \
		'Firewall reload failed after enable; reverted UCI WAN log' \
		'WAN zone logging enabled'
	return 0
}

disable_wan_logging() {
	WAN_LOG_DISABLE_IDENTITY_READY=0
	wan_log_toggle_preamble disable "${1-}" || return 0
	WAN_LOG_DISABLE_SELECTOR="$zone"
	WAN_LOG_DISABLE_IDENTITY_NAME="$WAN_LOG_OPERATION_NAME"
	WAN_LOG_DISABLE_IDENTITY_NETWORK="$WAN_LOG_OPERATION_NETWORK"
	WAN_LOG_DISABLE_IDENTITY_DEVICE="$WAN_LOG_OPERATION_DEVICE"
	WAN_LOG_DISABLE_IDENTITY_SECTION="$WAN_LOG_OPERATION_SECTION"
	WAN_LOG_DISABLE_IDENTITY_READY=1

	current=$(wan_zone_log_value "$WAN_LOG_OPERATION_WRITE_ID")
	if [ -z "$current" ]; then
		# A failed get also looks empty. Verify the selected identity and prove
		# absence before advancing the generation or retiring its baseline.
		if ! wan_log_snapshot_read_current "$zone"; then
			release_wan_log_lock
			logger -t fwlive "WAN log disable aborted: current value could not be verified" 2>/dev/null || true
			wan_log_error_json "$zone_json" wan_zone_identity_changed
			return 0
		fi
	fi
	if ! wan_log_operation_selection_matches "$zone"; then
		release_wan_log_lock
		wan_log_error_json "$zone_json" wan_zone_identity_changed
		return 0
	fi
	if [ -z "$current" ] || ! wan_filter_log_enabled "$current"; then
		_disable_generation=$(wan_log_generation_bump) || {
			release_wan_log_lock
			wan_log_tracking_failed_json "$zone_json"
			return 0
		}
		_baseline_path="$(wan_log_baseline_path)"
		if [ -f "$_baseline_path" ] && [ ! -L "$_baseline_path" ] \
			&& firewall_changes_pending; then
			release_wan_log_lock
			wan_log_error_json "$zone_json" firewall_changes_pending
			return 0
		fi
		release_wan_log_lock
		finish_already_off_disable "$zone" "$zone_json" "$_disable_generation" "$_baseline_path"
		return 0
	fi

	# Enable-only baseline: do not snapshot here. A pre-existing/foreign
	# log bit is an operator request to turn logging off; uninstall must
	# not restore that bit.

	target=$(wan_filter_log_clear_value "$current")
	_commit_rc=0
	commit_wan_log_change "$zone" "$zone_json" "$target" \
		"$WAN_LOG_OPERATION_WRITE_ID" operation_identity "$current" || _commit_rc=$?
	release_wan_log_lock
	report_wan_log_after_commit "$_commit_rc" "$zone_json" \
		"$zone" "$current" "$target" \
		'Firewall reload failed after disable; reverted UCI WAN log' \
		'WAN zone logging disabled' 1
	return 0
}

# Complete an already-off Disable after the caller releases the logging lock.
# Takes the selected zone, its JSON value, the intent generation and the marker path.
finish_already_off_disable() {
	if [ -f "$4" ] && [ ! -L "$4" ]; then
		if ! reload_firewall; then
			logger -t fwlive "Firewall reload failed after already-disabled request" 2>/dev/null || true
			wan_log_error_json "$2" firewall_reload_failed
			return 0
		fi
		_disable_cleanup_failed=0
		drop_wan_log_baseline_after_disable "$1" "$3" \
			|| _disable_cleanup_failed=1
		# The reload ran without the logging lock. If a privileged writer
		# enabled this same WAN meanwhile, do not restore a retired marker;
		# uninstall must not overwrite the operator's mask. Check a coherent
		# selected-zone snapshot before claiming this Disable stayed a no-op.
		# An old anonymous ordinal that now names another zone is not proof
		# that the WAN logging bit changed.
		# A verified on-mask takes precedence over the cleanup notice, which
		# says logging is off. The cleanup helper logs any unlink failure.
		if [ "$WAN_LOG_DISABLE_IDENTITY_READY" = 1 ] \
			&& wan_log_zone_identity_capture "$WAN_LOG_DISABLE_SELECTOR" \
			&& [ "$WAN_LOG_ZONE_IDENTITY_NAME" = "$WAN_LOG_DISABLE_IDENTITY_NAME" ] \
			&& [ "$WAN_LOG_ZONE_IDENTITY_NETWORK" = "$WAN_LOG_DISABLE_IDENTITY_NETWORK" ] \
			&& [ "$WAN_LOG_ZONE_IDENTITY_DEVICE" = "$WAN_LOG_DISABLE_IDENTITY_DEVICE" ] \
			&& [ "$WAN_LOG_ZONE_IDENTITY_SECTION" = "$WAN_LOG_DISABLE_IDENTITY_SECTION" ] \
			&& wan_log_snapshot_read_current "$WAN_LOG_DISABLE_SELECTOR" \
			&& wan_filter_log_enabled "$current"; then
			logger -t fwlive "WAN log already-off disable raced with an operator on-mask; baseline cleanup attempted" 2>/dev/null || true
			wan_log_error_json "$2" firewall_commit_raced
			return 0
		fi
		if [ "$_disable_cleanup_failed" = 1 ]; then
			wan_log_error_json "$2" baseline_cleanup_failed
			return 0
		fi
	fi
	printf '{"ok":true,"changed":false,"wan_zone":%s}' "$2"
	return 0
}

run_logging_selftest() {
	if wan_filter_log_enabled ''; then
		echo 'wan_filter_log_enabled empty: expected false' >&2
		return 1
	fi
	if ! wan_filter_log_enabled '1'; then
		echo 'wan_filter_log_enabled 1: expected true' >&2
		return 1
	fi
	if ! wan_filter_log_enabled '3'; then
		echo 'wan_filter_log_enabled 3: expected true' >&2
		return 1
	fi
	if wan_filter_log_enabled '2'; then
		echo 'wan_filter_log_enabled 2: expected false' >&2
		return 1
	fi
	for leading_value in 011 010 08 0; do
		if ! wan_filter_log_decimal "$leading_value" >/dev/null; then
			echo "wan_filter_log_decimal $leading_value: expected decimal digits" >&2
			return 1
		fi
	done
	if wan_filter_log_enabled '08' || wan_filter_log_enabled '010'; then
		echo 'leading-zero even values: expected false' >&2
		return 1
	fi
	if ! wan_filter_log_enabled '011'; then
		echo 'leading-zero odd value: expected true' >&2
		return 1
	fi

	got=$(wan_filter_log_target_value '')
	if [ "$got" != '1' ]; then
		echo "wan_filter_log_target_value empty: expected 1 got $got" >&2
		return 1
	fi

	got=$(wan_filter_log_target_value '2')
	if [ "$got" != '3' ]; then
		echo "wan_filter_log_target_value 2: expected 3 got $got" >&2
		return 1
	fi

	got=$(wan_filter_log_target_value '1')
	if [ "$got" != '1' ]; then
		echo "wan_filter_log_target_value 1: expected 1 got $got" >&2
		return 1
	fi
	got=$(wan_filter_log_target_value '08')
	if [ "$got" != '9' ]; then
		echo "wan_filter_log_target_value 08: expected 9 got $got" >&2
		return 1
	fi
	got=$(wan_filter_log_target_value '011')
	if [ "$got" != '11' ]; then
		echo "wan_filter_log_target_value 011: expected 11 got $got" >&2
		return 1
	fi

	# Disable clears bit 0 only: log=3 -> 2; log=1 -> delete (empty).
	got=$(wan_filter_log_clear_value '3')
	if [ "$got" != '2' ]; then
		echo "wan_filter_log_clear_value 3: expected 2 got $got" >&2
		return 1
	fi

	got=$(wan_filter_log_clear_value '1')
	if [ -n "$got" ]; then
		echo "wan_filter_log_clear_value 1: expected empty got $got" >&2
		return 1
	fi

	got=$(wan_filter_log_clear_value '2')
	if [ "$got" != '2' ]; then
		echo "wan_filter_log_clear_value 2: expected 2 got $got" >&2
		return 1
	fi

	got=$(wan_filter_log_clear_value '010')
	if [ "$got" != '10' ]; then
		echo "wan_filter_log_clear_value 010: expected 10 got $got" >&2
		return 1
	fi
	got=$(wan_filter_log_clear_value '0')
	if [ -n "$got" ]; then
		echo "wan_filter_log_clear_value 0: expected empty got $got" >&2
		return 1
	fi

	# Oversized/malformed digit runs reject before arithmetic.
	# Do not assert a host-specific wrap integer.
	if wan_filter_log_decimal '12345678901234567890' >/dev/null; then
		echo 'wan_filter_log_decimal 20-digit: expected reject' >&2
		return 1
	fi
	if wan_filter_log_decimal '12a3' >/dev/null; then
		echo 'wan_filter_log_decimal malformed: expected reject' >&2
		return 1
	fi
	got=$(wan_filter_log_target_value '12345678901234567890')
	if [ "$got" != '1' ]; then
		echo "enable oversized log: expected 1 got $got" >&2
		return 1
	fi
	got=$(wan_filter_log_clear_value '12345678901234567890')
	if [ -n "$got" ]; then
		echo "disable oversized log: expected empty got $got" >&2
		return 1
	fi

	# Enable/disable parity around multi-bit values.
	got=$(wan_filter_log_target_value '2')
	if [ "$got" != '3' ]; then
		echo "enable from 2: expected 3 got $got" >&2
		return 1
	fi
	got=$(wan_filter_log_clear_value '3')
	if [ "$got" != '2' ]; then
		echo "disable from 3: expected 2 got $got" >&2
		return 1
	fi

	return 0
}
