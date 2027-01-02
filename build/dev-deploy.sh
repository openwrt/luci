#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Lutz Müller <github@topfrose.de>

set -eu

FORCE_CONF=0
SCOPE="all"

usage() {
	cat <<EOF
Usage: ${0##*/} [-f] [-s | -u] [-h] [[USER@]TARGET]

Deploy uncommitted/untracked LuCI files (htdocs/, root/, files/) to a live
OpenWrt device (selected via an interactive LAN menu if omitted) over SSH
as root by default, running available local linters before transfer. By
default, all staged, unstaged, and untracked files are selected and existing
/etc/config/* files are preserved.

Arguments:
  TARGET    Target [USER@host] or IP

Options:
  -f        Overwrite existing /etc/config/* files
  -s        Select staged files only (pushes working-tree content)
  -u        Select unstaged/untracked files only
  -h        Show this help message and exit
EOF
}

while getopts "fsuh" opt; do
	case "$opt" in
		f) FORCE_CONF=1 ;;
		s) SCOPE="staged" ;;
		u) SCOPE="unstaged" ;;
		h) usage; exit 0 ;;
		*) usage >&2; exit 1 ;;
	esac
done
shift $((OPTIND - 1))

if [ $# -gt 1 ]; then
	echo "Error: Unexpected argument '$2'" >&2
	usage >&2
	exit 1
fi

TARGET="${1:-}"

sh_quote() {
	printf "'"
	printf '%s' "$1" | sed "s/'/'\\\\''/g"
	printf "'"
}

select_target_interactive() {
	neighbors=""
	if command -v ip >/dev/null 2>&1; then
		neighbors=$(ip -4 neigh show | awk '
			$NF !~ /^(FAILED|INCOMPLETE)$/ {
				ip = $1
				dev = ""
				mac = "no-mac"
				for (i = 2; i < NF; i++) {
					if ($i == "dev") {
						dev = $(i+1)
					} else if ($i == "lladdr" && length($(i+1)) == 17 && $(i+1) ~ /^[0-9a-fA-F:]+$/) {
						mac = tolower($(i+1))
					}
				}
				state = $NF
				if (!(ip in best_state) || state == "REACHABLE" || (best_state[ip] != "REACHABLE" && dev ~ /^(eth|en)/)) {
					best_state[ip] = state
					best_mac[ip] = mac
					best_dev[ip] = dev
				}
			}
			END {
				for (ip in best_state) {
					printf "%s|%s|%s|%s\n", ip, best_mac[ip], best_dev[ip], best_state[ip]
				}
			}' | sort -t. -k1,1n -k2,2n -k3,3n -k4,4n)
	elif command -v arp >/dev/null 2>&1; then
		neighbors=$(arp -an | awk '
			/\([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\)/ && $4 !~ /incomplete/ {
				gsub(/[()]/, "", $2)
				printf "%s|%s|arp|ARP\n", $2, tolower($4)
			}' | sort -u)
	fi

	if [ -z "$neighbors" ]; then
		echo "Error: No active IPv4 neighbors found. Pass target IP/hostname explicitly." >&2
		exit 1
	fi

	menu_lines="$TMP_DIR/menu.lines"
	: > "$menu_lines"
	idx=0
	old_ifs="$IFS"
	IFS='
'
	for entry in $neighbors; do
		idx=$((idx + 1))
		ip=$(printf '%s' "$entry" | cut -d'|' -f1)
		mac=$(printf '%s' "$entry" | cut -d'|' -f2)
		host=$(getent hosts "$ip" 2>/dev/null | awk '{print $2; exit}')
		printf '%-15s  %-22s  (%s)\n' "$ip" "[${host:-unknown}]" "$mac" >> "$menu_lines"
	done
	IFS="$old_ifs"

	selected=""
	if [ -t 0 ] && [ -t 1 ] && command -v gum >/dev/null 2>&1; then
		selected=$(gum choose --header="Select target OpenWrt device:" < "$menu_lines") || exit 130
	elif [ -t 0 ] && [ -t 1 ] && command -v fzf >/dev/null 2>&1; then
		selected=$(fzf --height=~15 --reverse --prompt="Select target OpenWrt device> " < "$menu_lines") || exit 130
	else
		echo "Select target OpenWrt device:"
		nl -w2 -s') ' "$menu_lines" | sed 's/^/  /'
		while true; do
			printf 'Enter number (or Ctrl+C to cancel): '
			read -r choice
			case "$choice" in
				''|*[!0-9]*) echo "Invalid selection. Try again." >&2 ;;
				*)
					if [ "$choice" -ge 1 ] && [ "$choice" -le "$idx" ]; then
						selected=$(sed -n "${choice}p" "$menu_lines")
						break
					fi
					echo "Invalid selection. Try again." >&2
					;;
			esac
		done
	fi

	TARGET=$(printf '%s' "$selected" | awk '{print $1}')
}

GIT_ROOT=$(git rev-parse --show-toplevel 2>/dev/null || true)
if [ -z "$GIT_ROOT" ]; then
	echo "Error: Not inside a Git repository." >&2
	exit 1
fi

TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/luci-dev-deploy.XXXXXX")
SSH_CTL="$TMP_DIR/ssh-mux"
DEPLOY_PLAN="$TMP_DIR/deploy.plan"
JS_LIST="$TMP_DIR/js.list"
JSON_LIST="$TMP_DIR/json.list"
UC_LIST="$TMP_DIR/uc.list"
: > "$DEPLOY_PLAN"
: > "$JS_LIST"
: > "$JSON_LIST"
: > "$UC_LIST"

cleanup() {
	if [ -S "$SSH_CTL" ] && [ -n "$TARGET" ]; then
		ssh -O exit -o ControlPath="$SSH_CTL" "$TARGET" >/dev/null 2>&1 || true
	fi
	rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

# Collect and map changed files according to requested scope
git -C "$GIT_ROOT" status --porcelain -uall | while IFS= read -r line; do
	[ -z "$line" ] && continue
	idx_st=$(printf '%s' "$line" | cut -c1)
	wt_st=$(printf '%s' "$line" | cut -c2)
	rel_file=$(printf '%s' "$line" | cut -c4-)

	case "$rel_file" in
		*" -> "*) rel_file="${rel_file#* -> }" ;;
	esac
	rel_file="${rel_file#\"}"
	rel_file="${rel_file%\"}"

	# Skip deleted files
	case "$idx_st$wt_st" in
		*D*) continue ;;
	esac

	case "$SCOPE" in
		staged)
			case "$idx_st" in
				' '|'?') continue ;;
			esac
			;;
		unstaged)
			case "$wt_st" in
				' ') continue ;;
			esac
			;;
	esac

	abs_path="$GIT_ROOT/$rel_file"
	[ -f "$abs_path" ] || continue

	action="push"
	target_path=""
	case "/$rel_file" in
		*/htdocs/*)
			target_path="/www/${rel_file#*/htdocs/}"
			;;
		*/root/etc/config/*)
			target_path="/${rel_file#*/root/}"
			action="conf"
			;;
		*/root/etc/uci-defaults/*)
			target_path="/${rel_file#*/root/}"
			action="uci"
			;;
		*/root/*)
			target_path="/${rel_file#*/root/}"
			;;
		*/files/*)
			target_path="/${rel_file#*/files/}"
			;;
		*)
			echo "  [SKIP] Unmapped path: $rel_file"
			continue
			;;
	esac

	printf '%s|%s|%s\n' "$action" "$rel_file" "$target_path" >> "$DEPLOY_PLAN"
	case "$abs_path" in
		*.js)                            printf '%s\n' "$abs_path" >> "$JS_LIST" ;;
		*.json)                          printf '%s\n' "$abs_path" >> "$JSON_LIST" ;;
		*.uc|*/usr/share/rpcd/ucode/*)   printf '%s\n' "$abs_path" >> "$UC_LIST" ;;
	esac
done

if [ ! -s "$DEPLOY_PLAN" ]; then
	echo "No deployable files (htdocs/, root/, or files/) were modified."
	exit 0
fi

# Show deployment preview before running checks or asking for target
plan_count=$(wc -l < "$DEPLOY_PLAN" | tr -d ' ')
echo "Files queued for deployment ($plan_count):"
while IFS='|' read -r action rel_file target_path; do
	case "$action" in
		uci)  printf '  [RUN ] %s\n         -> uci-defaults (PKG_UPGRADE=1)\n' "$rel_file" ;;
		conf) printf '  [CONF] %s\n         -> %s%s\n' "$rel_file" "$target_path" "$([ "$FORCE_CONF" -eq 1 ] && printf ' (overwrite)' || printf ' (if absent)')" ;;
		*)    printf '  [PUSH] %s\n         -> %s\n' "$rel_file" "$target_path" ;;
	esac
done < "$DEPLOY_PLAN"
echo ""

# Pre-flight checks: JavaScript
if [ -s "$JS_LIST" ]; then
	js_count=$(wc -l < "$JS_LIST" | tr -d ' ')
	if command -v node >/dev/null 2>&1; then
		echo "Running node --check on $js_count JS file(s)..."
		while IFS= read -r js_file; do
			node --check "$js_file"
		done < "$JS_LIST"
	fi

	eslint_bin="$GIT_ROOT/node_modules/.bin/eslint"
	[ -x "$eslint_bin" ] || eslint_bin=$(command -v eslint 2>/dev/null || true)
	if [ -n "$eslint_bin" ] && [ -x "$eslint_bin" ]; then
		echo "Running eslint on $js_count JS file(s)..."
		(cd "$GIT_ROOT" && tr '\n' '\0' < "$JS_LIST" | xargs -0 "$eslint_bin")
	fi
fi

# Pre-flight checks: JSON
if [ -s "$JSON_LIST" ]; then
	json_count=$(wc -l < "$JSON_LIST" | tr -d ' ')
	if command -v python3 >/dev/null 2>&1; then
		echo "Validating $json_count JSON file(s) with python3..."
		while IFS= read -r json_file; do
			python3 -m json.tool "$json_file" >/dev/null
		done < "$JSON_LIST"
	elif command -v jq >/dev/null 2>&1; then
		echo "Validating $json_count JSON file(s) with jq..."
		while IFS= read -r json_file; do
			jq empty "$json_file"
		done < "$JSON_LIST"
	fi
fi

[ -n "$TARGET" ] || select_target_interactive
case "$TARGET" in
	*@*) ;;
	*)   TARGET="root@$TARGET" ;;
esac
echo "Target selected: $TARGET"

ssh_run() {
	ssh -o StrictHostKeyChecking=accept-new \
	    -o ConnectTimeout=5 \
	    -o ControlMaster=auto \
	    -o ControlPath="$SSH_CTL" \
	    -o ControlPersist=30 \
	    "$TARGET" "$@"
}

# Verify target is OpenWrt
remote_info=$(ssh_run '
	if [ -r /etc/openwrt_release ]; then
		. /etc/openwrt_release
		printf "%s|%s|%s\n" "${DISTRIB_ID:-}" "${DISTRIB_RELEASE:-}" "${DISTRIB_TARGET:-}"
	elif [ -r /etc/os-release ]; then
		. /etc/os-release
		printf "%s|%s|\n" "${ID:-}" "${VERSION_ID:-}"
	else
		echo "unknown||"
	fi
')

dist_id=$(printf '%s' "$remote_info" | cut -d'|' -f1 | tr '[:upper:]' '[:lower:]')
dist_rel=$(printf '%s' "$remote_info" | cut -d'|' -f2)
dist_target=$(printf '%s' "$remote_info" | cut -d'|' -f3)

if [ "$dist_id" != "openwrt" ]; then
	echo "Error: Target $TARGET is not OpenWrt (detected: ${dist_id:-unknown} $dist_rel)." >&2
	exit 1
fi
echo "Confirmed OpenWrt $dist_rel ($dist_target) on $TARGET."

# Pre-flight checks: ucode modules & rpcd ucode plugins
if [ -s "$UC_LIST" ]; then
	uc_count=$(wc -l < "$UC_LIST" | tr -d ' ')
	uc_stage="$TMP_DIR/uc-check"
	mkdir -p "$uc_stage/lib" "$uc_stage/rpcd"
	import_stmt=""
	rpcd_list=""
	idx=0

	while IFS= read -r uc_file; do
		case "$uc_file" in
			*/usr/share/rpcd/ucode/*)
				rel_rpcd=$(basename "$uc_file")
				cp "$uc_file" "$uc_stage/rpcd/$rel_rpcd"
				rpcd_list="$rpcd_list rpcd/$rel_rpcd"
				;;
			*)
				case "$uc_file" in
					*/usr/share/ucode/*) rel_uc="${uc_file#*/usr/share/ucode/}" ;;
					*) rel_uc=$(basename "$uc_file") ;;
				esac
				mkdir -p "$uc_stage/lib/$(dirname "$rel_uc")"
				cp "$uc_file" "$uc_stage/lib/$rel_uc"
				mod_name=$(printf '%s' "${rel_uc%.uc}" | tr '/' '.')
				import_stmt="${import_stmt}import * as _m${idx} from '${mod_name}'; "
				idx=$((idx + 1))
				;;
		esac
	done < "$UC_LIST"

	if ssh_run "command -v ucode >/dev/null 2>&1"; then
		echo "Checking $uc_count ucode file(s) on $TARGET..."
		remote_uc_dir="/tmp/luci-uc-check-$$"
		tar -C "$uc_stage" -cf - . | ssh_run "mkdir -p '$remote_uc_dir' && tar -C '$remote_uc_dir' -xf -"
		if ! ssh_run "
			set -e
			if [ -n \"$import_stmt\" ]; then
				printf '%s\n' \"$import_stmt\" | ucode -L '$remote_uc_dir/lib' -L /usr/lib/ucode -L /usr/share/ucode -L /usr/share/hostap -c -o /dev/null -
			fi
			for f in $rpcd_list; do
				ucode -L '$remote_uc_dir/lib' -L /usr/lib/ucode -L /usr/share/ucode -L /usr/share/hostap -c -o /dev/null \"$remote_uc_dir/\$f\"
			done
		"; then
			ssh_run "rm -rf '$remote_uc_dir'" >/dev/null 2>&1 || true
			exit 1
		fi
		ssh_run "rm -rf '$remote_uc_dir'" >/dev/null 2>&1 || true
	elif command -v ucode >/dev/null 2>&1; then
		echo "Checking $uc_count ucode file(s) locally..."
		[ -z "$import_stmt" ] || printf '%s\n' "$import_stmt" | ucode -L "$uc_stage/lib" -c -o /dev/null - || exit 1
		for f in $rpcd_list; do
			ucode -L "$uc_stage/lib" -c -o /dev/null "$uc_stage/$f" || exit 1
		done
	fi
fi

need_rpcd=0
need_cache_bust=0
deployed=0

while IFS='|' read -r action rel_file target_path; do
	abs_path="$GIT_ROOT/$rel_file"

	if [ "$action" = "uci" ]; then
		tmp_uci="/tmp/$(basename "$target_path").$$"
		q_tmp_uci=$(sh_quote "$tmp_uci")
		echo "  [RUN ] $rel_file (via uci-defaults)"
		ssh_run "cat > $q_tmp_uci && PKG_UPGRADE=1 sh $q_tmp_uci; rc=\$?; rm -f $q_tmp_uci; exit \$rc" < "$abs_path"
		deployed=$((deployed + 1))
		need_cache_bust=1
		continue
	fi

	q_target_path=$(sh_quote "$target_path")
	q_target_dir=$(sh_quote "$(dirname "$target_path")")

	if [ "$action" = "conf" ] && [ "$FORCE_CONF" -eq 0 ]; then
		if ssh_run "[ -f $q_target_path ]" </dev/null; then
			echo "  [SKIP] $rel_file -> $target_path (existing conffile; use -f to overwrite)"
			continue
		fi
	fi

	mode_cmd="chmod 0644 $q_target_path"
	[ -x "$abs_path" ] && mode_cmd="chmod 0755 $q_target_path"
	printf '  [PUSH] %s\n         -> %s%s\n' "$rel_file" "$target_path" "$([ -x "$abs_path" ] && printf ' (+x)' || true)"
	ssh_run "mkdir -p $q_target_dir && cat > $q_target_path && $mode_cmd" < "$abs_path"
	deployed=$((deployed + 1))
	case "$abs_path" in
		*.uc|*/usr/share/rpcd/ucode/*|*/rpcd/acl.d/*.json|*/usr/libexec/rpcd/*) need_rpcd=1 ;;
	esac
	case "$abs_path" in
		*.js|*.css|*.json|*.ut) need_cache_bust=1 ;;
	esac
done < "$DEPLOY_PLAN"

if [ "$deployed" -eq 0 ]; then
	echo "No deployable files (htdocs/, root/, or files/) were modified."
	exit 0
fi

if [ "$need_cache_bust" -eq 1 ]; then
	echo "  [EXEC] Invalidating LuCI menu and browser asset caches..."
	ssh_run "rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache*; touch /lib/apk/db/installed 2>/dev/null || touch /usr/lib/opkg/status 2>/dev/null || true"
fi

if [ "$need_rpcd" -eq 1 ]; then
	echo "  [EXEC] Restarting rpcd..."
	ssh_run "/etc/init.d/rpcd restart"
fi

echo "Done! Deployed $deployed file(s) to $TARGET."
