#!/bin/sh

lldp_available() {
	command -v lldpd >/dev/null 2>&1 && command -v lldpctl >/dev/null 2>&1
}

lldp_running() {
	[ -S /var/run/lldpd.socket ] 2>/dev/null && return 0
	pgrep -f lldpd >/dev/null 2>&1
}

lldp_kv_get() {
	local kv="$1" prefix="$2" key="$3"
	echo "$kv" | sed -n "s/^${prefix}${key}=\(.*\)/\1/p" | head -1
}

lldp_port_neighbor_json() {
	local port="$1" kv="$2" prefix via age chassis_mac chassis_name chassis_descr
	local port_id port_descr rid

	prefix="lldp.${port}."
	echo "$kv" | grep -q "^${prefix}" || return 1

	via=$(lldp_kv_get "$kv" "$prefix" "via")
	age=$(lldp_kv_get "$kv" "$prefix" "age")
	rid=$(lldp_kv_get "$kv" "$prefix" "rid")
	chassis_mac=$(lldp_kv_get "$kv" "$prefix" "chassis.mac")
	chassis_name=$(lldp_kv_get "$kv" "$prefix" "chassis.name")
	chassis_descr=$(lldp_kv_get "$kv" "$prefix" "chassis.descr")
	port_id=$(lldp_kv_get "$kv" "$prefix" "port.ifname")
	[ -z "$port_id" ] && port_id=$(lldp_kv_get "$kv" "$prefix" "port.mac")
	[ -z "$port_id" ] && port_id=$(lldp_kv_get "$kv" "$prefix" "port.local")
	port_descr=$(lldp_kv_get "$kv" "$prefix" "port.descr")

	json_add_object ""
	json_add_string "via" "${via:-}"
	json_add_string "age" "${age:-}"
	json_add_string "rid" "${rid:-}"
	json_add_string "chassis_id" "${chassis_mac:-}"
	json_add_string "sysname" "${chassis_name:-}"
	json_add_string "sysdescr" "${chassis_descr:-}"
	json_add_string "port_id" "${port_id:-}"
	json_add_string "port_descr" "${port_descr:-}"
	json_close_object
}

lldp_neighbors_json() {
	local port kv

	lldp_available || return 1
	lldp_running || return 1

	kv=$(lldpctl -f keyvalue show neighbors details 2>/dev/null) || return 1

	json_init
	json_add_boolean "running" "1"
	json_add_object "ports"
	for port in $(get_ports); do
		json_add_object "$port"
		json_add_array "neighbors"
		if lldp_port_neighbor_json "$port" "$kv"; then
			:
		fi
		json_close_array
		json_close_object
	done
	json_close_object
	json_dump
}

apply_lldp() {
	local section enabled tx_interval port

	lldp_available || return 0

	section="lldp_settings"
	enabled=$(uci -q get "wit-switch.$section.enabled" 2>/dev/null)
	tx_interval=$(uci -q get "wit-switch.$section.tx_interval" 2>/dev/null)

	if [ "$enabled" = "1" ]; then
		uci -q delete lldpd.config.interface 2>/dev/null
		for port in $(get_ports); do
			uci add_list lldpd.config.interface="$port"
		done
		uci set lldpd.config.enable_lldp='1'
		uci set lldpd.config.enable_cdp='0'
		uci set lldpd.config.enable_fdp='0'
		uci set lldpd.config.enable_edp='0'
		uci set lldpd.config.enable_sonmp='0'
		[ -n "$tx_interval" ] && [ "$tx_interval" -gt 0 ] 2>/dev/null && \
			uci set lldpd.config.lldp_tx_interval="$tx_interval"
		uci commit lldpd
		/etc/init.d/lldpd enable 2>/dev/null
		/etc/init.d/lldpd restart 2>/dev/null
	else
		uci set lldpd.config.enable_lldp='0'
		uci commit lldpd
		/etc/init.d/lldpd stop 2>/dev/null
	fi
}
