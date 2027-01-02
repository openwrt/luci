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
WAN_ZONE_FOUND=''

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



# Match the effective name and space-delimited networks. An omitted network
# defaults to the name for selection only. Keep the raw binding for identity.
wan_log_matches_wan() {
	[ "$1" = wan ] && return 0
	case " ${2:-$1} " in
		*' wan '*|*' wan6 '*) return 0 ;;
		*) return 1 ;;
	esac
}

find_wan_zone_section_state() {
	# Match the first zone whose name is 'wan' or whose effective network list
	# contains 'wan'/'wan6'. UCI defaults an omitted network option to the
	# section name, so a renamed zone such as internet with network=wan is
	# supported while a fully renamed zone remains an explicit no-WAN result.
	# uci missing / no wan zone is empty, not fatal. pipefail + set -e
	# cannot apply to this pipeline.
	WAN_ZONE_FOUND=''
	_firewall_show=$(uci -q show firewall 2>/dev/null) || _firewall_show=''
	if wan_log_scan_firewall "$_firewall_show"; then
		_scan_stale=0
		while IFS='|' read -r zone _name _network || [ -n "$zone" ]; do
			[ -n "$zone" ] || continue
			_scan_name="$_name"
			[ -n "$_name" ] || _name="$zone"
			if wan_log_matches_wan "$_name" "$_network"; then
				_type=$(uci -q get "firewall.${zone}" 2>/dev/null || true)
				if [ "$_type" != zone ]; then
					_scan_stale=1
					break
				fi
				_fresh_name=$(uci -q get "firewall.${zone}.name" 2>/dev/null || true)
				_fresh_network=$(uci -q get "firewall.${zone}.network" 2>/dev/null || true)
				if [ "$_fresh_name" != "$_scan_name" ] || [ "$_fresh_network" != "$_network" ]; then
					_scan_stale=1
					break
				fi
				WAN_ZONE_FOUND="$zone"
				return 0
			fi
		done <<EOF
$WAN_LOG_SCAN
EOF
		[ "$_scan_stale" = 1 ] || return 0
		# The ordinal or its bindings changed since the snapshot. Start the
		# original per-option lookup from a fresh enumeration.
		_firewall_show=$(uci -q show firewall 2>/dev/null) || _firewall_show=''
	fi
	_zones=$(printf '%s\n' "$_firewall_show" \
		| sed -n 's/^firewall\.\([^.=]*\)=zone$/\1/p')
	_fallback_count=$(printf '%s\n' "$_zones" | wc -l) || return 0
	if ! [ "$_fallback_count" -le "$WAN_LOG_FALLBACK_ZONE_LIMIT" ]; then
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

		# uci -q get exits 1 on a missing section. Capture with || true so
		# set -e cannot abort inside "$(…)" before || continue.
		_type=$(uci -q get "firewall.${zone}" 2>/dev/null || true)
		[ "$_type" = "zone" ] || continue
		_network=$(uci -q get "firewall.${zone}.network" 2>/dev/null || true)
		if wan_log_matches_wan "$_name" "$_network"; then
			WAN_ZONE_FOUND="$zone"
			return 0
		fi
	done <<EOF
$_zones
EOF
	return 0
}



# libuci prefers this volatile file. The persistent v2 marker cannot
# distinguish an override from /etc/config/firewall after a reboot.
wan_log_firewall_override_present() {
	[ -e /var/run/uci/firewall ] || [ -L /var/run/uci/firewall ]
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
	wan_log_firewall_override_present && return 1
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
	else
		case "$_identity_zone" in @zone\[*\]) ;; *) WAN_LOG_ZONE_IDENTITY_SECTION="$_identity_zone" ;; esac
	fi
	wan_log_identity_field_safe "$WAN_LOG_ZONE_IDENTITY_SECTION" || return 1
	WAN_LOG_ZONE_IDENTITY_NAME="$_identity_name"
	WAN_LOG_ZONE_IDENTITY_NETWORK="$_identity_network"
	WAN_LOG_ZONE_IDENTITY_DEVICE="$_identity_device"
	return 0
}








# Compare a scanned section and its raw name with the requested identity.
# Named sections can supply their own name. An ordinal is never a fallback.
wan_log_identity_name_matches() {
	if [ -z "$2" ]; then
		case "$1" in @zone\[*\]) return 1 ;; esac
	fi
	[ "${2:-$1}" = "$3" ]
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
			if wan_log_identity_name_matches "$_unique_zone" "$_unique_candidate" "$_unique_name"; then
				_unique_count=$((_unique_count + 1))
			fi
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
		if wan_log_identity_name_matches "$_unique_zone" "$_unique_candidate" "$_unique_name"; then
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
	find_wan_zone_section_state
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
			find_wan_zone_section_state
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
	if wan_log_firewall_override_present; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline restore skipped: runtime firewall override present" 2>/dev/null || true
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
	commit_wan_log_baseline "$zone_json" "$baseline" "$write_zone" "$current" || _commit_rc=$?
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
	if wan_log_firewall_override_present; then
		release_wan_log_lock
		logger -t fwlive "WAN log baseline retained: runtime firewall override present after reload" 2>/dev/null || true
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





json_null_or_string() {
	val="$1"
	if [ -z "$val" ]; then
		printf 'null'
	else
		esc=$(printf '%s' "$val" | json_escape)
		printf '"%s"' "$esc"
	fi
}

reload_firewall() {
	if [ -x /etc/init.d/firewall ]; then
		/etc/init.d/firewall reload >/dev/null 2>&1
		return $?
	fi
	return 1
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

commit_wan_log_baseline() {
	[ "$#" -eq 4 ] && [ -n "$3" ] || return 1
	zone_json="$1"
	target="$2"
	write_zone="$3"
	_gate_expected="$4"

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
	if [ "$previous" != "$_gate_expected" ]; then
		logger -t fwlive "WAN log toggle aborted: current log value changed before staging" 2>/dev/null || true
		wan_log_error_json "$zone_json" wan_zone_identity_changed
		return 1
	fi
	if ! wan_log_resolve_baseline_restore_zone \
		|| [ "$WAN_LOG_BASELINE_RESTORE_WRITE_ID" != "$write_zone" ]; then
		wan_log_error_json "$zone_json" baseline_identity_changed
		return 1
	fi

	# Advance the revision only after the pre-stage checks have succeeded.
	if wan_log_firewall_override_present; then
		wan_log_error_json "$zone_json" firewall_override_present
		return 1
	fi
	(wan_log_generation_bump) >/dev/null || {
		wan_log_tracking_failed_json "$zone_json"
		return 1
	}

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

	if wan_log_firewall_override_present; then
		wan_log_error_json "$zone_json" firewall_override_present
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
	if ! wan_log_resolve_baseline_restore_zone; then
		logger -t fwlive "WAN log baseline post-commit verify skipped: zone identity changed" 2>/dev/null || true
		return 2
	fi
	verify_zone="$WAN_LOG_BASELINE_RESTORE_WRITE_ID"
	if ! verify_wan_log_commit "$verify_zone" "$target"; then
		logger -t fwlive "WAN log post-commit verify FAILED: wrote '${target:-<deleted>}', read back differs" 2>/dev/null || true
		return 2
	fi
	return 0
}
