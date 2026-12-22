# SPDX-License-Identifier: Apache-2.0
# shellcheck shell=dash
# Sourced by the 25.12 package after the stock logging helper.

native_wan_restore() {
	local entry=/usr/libexec/fwlive-wan-native/installed-entry.uc selection
	if [ -f /etc/fwlive/wan-log-baseline-v2 ] &&
	   selection=$(ucode -S "$entry" --check restore 2>/dev/null); then
		ucode -S "$entry" restore "$selection"
	else
		restore_wan_log_baseline
	fi
}
