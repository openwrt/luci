#!/bin/sh
# shellcheck shell=dash
# SPDX-License-Identifier: Apache-2.0
# The normal rpcd owner sources this only for an authorized Rules or PTR call.

peer_unavailable() {
	case "$1" in
		rules) return 124 ;;
		resolve) printf '%s\n' '{"names":{},"error":"resolve_unavailable"}' ;;
	esac
}

peer_acquire_slot() {
	local pool="$1" slot
	command -v flock >/dev/null 2>&1 || return 1
	poll_prepare_pool "$pool" || return 1
	for slot in "$pool/slot-one" "$pool/slot-two"; do
		command exec 6<"$slot" || return 1
		if flock -n -x 6; then return 0; fi
	done
	exec 6<&-
	return 1
}

peer_stock() {
	case "$1" in
		rules) build_rules_map ;;
		resolve) resolve_addresses "$2" ;;
	esac
}

peer_dispatch() {
	local mode="$1" method="$2" request="${3:-}"
	local runtime=/usr/libexec/fwlive-poll-runtime pool=/var/run/fwlive-peer-admission
	local file reader reply capable=0
	[ "$method" = rules ] || [ "$method" = resolve ] || return 2
	if [ "$method" = resolve ] && fwlive_adaptive_is_hot; then
		printf '%s\n' '{"names":{},"disabled":"load"}'
		return 0
	fi
	file="$runtime/peers-1"
	reader=''
	if [ "$mode" = guarded ] && [ -f "$file" ] && [ ! -L "$file" ]; then
		capable=1
		case "$method" in
			rules) reader="$runtime/reader-rules" ;;
			resolve)
				if ucode -S -e 'require("resolv");' >/dev/null 2>&1; then
					reader="$runtime/reader-resolve"
				fi
				;;
		esac
	fi
	# Stock-only calls also honor a pool that outlives the optional runtime.
	if [ "$capable" = 1 ] || [ -e "$pool" ] || [ -L "$pool" ]; then
		if ! peer_acquire_slot "$pool"; then
			peer_unavailable "$method"
			return $?
		fi
	fi
	if [ -z "$reader" ]; then
		peer_stock "$method" "$request"
		return $?
	fi
	if reply=$("$reader") && [ -n "$reply" ]; then
		printf '%s\n' "$reply"
	else
		peer_unavailable "$method"
	fi
}
