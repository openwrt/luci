# SPDX-License-Identifier: Apache-2.0
# shellcheck shell=dash
# Sourced by the 25.12 package after the stock logging helper.

native_wan_stock_toggle() {
	case "$1" in
		enable) enable_wan_logging captured ;;
		disable) disable_wan_logging captured ;;
	esac
}

native_wan_toggle() {
	local entry=/usr/libexec/fwlive-wan-native/installed-entry.uc selection firewall_reply reply
	# Only an explicit pre-transaction refusal may run the compatibility path.
	# A failed worker may already have committed. Never replay its operation.
	if ! reply=$(LC_ALL=C ucode -S /usr/libexec/fwlive-wan-native/preflight-entry.uc "$1") || [ -z "$reply" ]; then
		wan_log_tracking_failed_json null
		return 0
	fi
	if [ "$reply" != fallback ]; then
		printf '%s' "$reply"
		return 0
	fi
	wan_log_capture_toggle "$1" || return 0
	if [ -n "$_toggle_capture_error" ]; then
		native_wan_stock_toggle "$1"
		return $?
	fi
	set -- "$1" "$zone" "$WAN_LOG_OPERATION_WRITE_ID" "$WAN_LOG_OPERATION_NAME" \
		"$WAN_LOG_OPERATION_NETWORK" "$WAN_LOG_OPERATION_DEVICE" "${WAN_LOG_OPERATION_SECTION:--}"
	if ! selection=$(ucode -S "$entry" --check "$@" 2>/dev/null); then
		native_wan_stock_toggle "$1"
		return $?
	fi
	if ! firewall_reply=$(uci -q show firewall 2>/dev/null) || [ "$firewall_reply" != "$_firewall_show" ]; then
		wan_log_error_json "$zone_json" wan_zone_identity_changed
		return 0
	fi
	if reply=$(ucode -S "$entry" "$@" "$selection"); then
		printf '%s' "$reply"
	else
		wan_log_tracking_failed_json "$zone_json"
	fi
}

native_wan_restore() {
	local entry=/usr/libexec/fwlive-wan-native/installed-entry.uc selection
	if [ -f /etc/fwlive/wan-log-baseline-v2 ] &&
	   selection=$(ucode -S "$entry" --check restore 2>/dev/null); then
		ucode -S "$entry" restore "$selection"
	else
		restore_wan_log_baseline
	fi
}
