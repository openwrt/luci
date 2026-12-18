#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
set -eu
root=$1
src="$root/usr/libexec/rpcd/fwlive"
mkdir -p "$root/usr/libexec/fwlive-poll"
install -m 0600 ./current/admission.sh "$root/usr/libexec/fwlive-poll/admission.sh"
install -m 0600 ./current/peer-dispatch.sh "$root/usr/libexec/fwlive-poll/peer-dispatch.sh"
install -m 0600 ./current/poll-window.uc ./current/poll-native-1 "$root/usr/libexec/fwlive-poll/"
wan="$root/usr/libexec/fwlive-wan-native"
install -d -m 0700 "$wan"
install -m 0600 ./current/wan/*.uc ./current/wan/toggle.sh "$wan/"
for mode in stock guarded; do
	case "$mode" in
		stock) companion=fwlive-stock.sh; expected_reads=0 ;;
		guarded) companion=fwlive.sh; expected_reads=1 ;;
	esac
	awk -v mode="$mode" -v expected_reads="$expected_reads" '
	 /^LIBEXEC_DIR=/ { print "LIBEXEC_DIR=/usr/libexec"; path++; next }
	 /^\tLC_ALL=C exec ucode -S "\$status_dir\/fwlive-logging-status-worker\.uc"$/ {
	  print "\tLC_ALL=C exec ucode -S /usr/libexec/fwlive-logging-status-worker.uc"; status++; next
	 }
	 mode == "guarded" && $0 == "\tubus -t 5 call log read \"{\\\"lines\\\":$1,\\\"stream\\\":false}\"" {
	  print "\t\texec /usr/libexec/fwlive-poll-runtime/guard collector \"$$\" \"$1\""; read++; next
	 }
	 mode == "guarded" && $0 == "\t\tprint(sprintf(\"%J\", { addresses: request.addresses }));" {
	  print "\t\tconst window = loadfile(\"/usr/libexec/fwlive-poll/poll-window.uc\", { raw_mode: true })();"
	  print "\t\tprint(sprintf(\"%d\\n%J\", window(request.addresses), { addresses: request.addresses }));"
	  window++; next
	 }
	 $0 == "\tfetch_firewall_logs \"$_poll_args\"" {
	  print "\t. /usr/libexec/fwlive-poll/admission.sh"
	  print "\tpoll_admitted_fetch " mode " \"$_poll_args\""
	  admission++; next
	 }
	 $0 == "\t\t\t\tenable_wan_logging" || $0 == "\t\t\t\tdisable_wan_logging" {
	  print "\t\t\t\t. /usr/libexec/fwlive-wan-native/toggle.sh"
	  if ($1 == "enable_wan_logging") { print "\t\t\t\tnative_wan_toggle enable"; enable++; next }
	  print "\t\t\t\tnative_wan_toggle disable"; disable++; next
	 }
	 $0 == "\t\t\t\tbuild_rules_map" {
	  print "\t\t\t\t. /usr/libexec/fwlive-poll/admission.sh"
	  print "\t\t\t\t. /usr/libexec/fwlive-poll/peer-dispatch.sh"
	  print "\t\t\t\tpeer_dispatch " mode " rules"
	  rules++; next
	 }
	 $0 == "\t\t\t\tresolve_addresses \"${3:-}\"" {
	  print "\t\t\t\t. /usr/libexec/fwlive-poll/admission.sh"
	  print "\t\t\t\t. /usr/libexec/fwlive-poll/peer-dispatch.sh"
	  print "\t\t\t\tpeer_dispatch " mode " resolve \"${3:-}\""
	  resolve++; next
	 }
	 { print }
	 END { if (path != 1 || status != 1 || read != expected_reads || window != expected_reads || admission != 1 || rules != 1 || resolve != 1 || enable != 1 || disable != 1) exit 1 }
	' "$src" >"$root/usr/libexec/fwlive-poll/$companion"
	chmod 0700 "$root/usr/libexec/fwlive-poll/$companion"
	sh -n "$root/usr/libexec/fwlive-poll/$companion"
done
install -m 0700 ./current/fwlive-entry "$src"
