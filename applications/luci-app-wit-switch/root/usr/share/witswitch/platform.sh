#!/bin/sh

witswitch_openwrt_target() {
	local board subtarget

	if [ -r /etc/openwrt_release ]; then
		. /etc/openwrt_release
		[ -n "$DISTRIB_TARGET" ] && echo "$DISTRIB_TARGET" && return 0
	fi

	if [ -r /tmp/sysinfo/board_name ]; then
		board=$(cat /tmp/sysinfo/board_name 2>/dev/null)
		[ -n "$board" ] && echo "$board" && return 0
	fi

	echo "unknown"
}

witswitch_switch_family() {
	local target

	target=$(witswitch_openwrt_target)
	case "$target" in
		mediatek/*|ramips/*) echo "mtk" ;;
		ipq40xx/*|ipq806x/*|qualcommax/*) echo "qca" ;;
		*) witswitch_switch_family_probe ;;
	esac
}

witswitch_switch_family_probe() {
	local driver

	driver=$(witswitch_dsa_driver)
	case "$driver" in
		mt7530|mt7530-mdio|mt7531*) echo "mtk" ;;
		qca8k*) echo "qca" ;;
		*) echo "unknown" ;;
	esac
}

witswitch_port_driver() {
	local port="$1" link

	link=$(readlink "/sys/class/net/$port/device/driver" 2>/dev/null) || return 1
	basename "$link"
}

witswitch_is_switch_driver() {
	case "$1" in
		qca8k|qca8k-*|qca8k-mdio|mt7530|mt7530-*|mt7530-mdio|mt7531|mt7531-*|mt7531-mdio)
			return 0
			;;
	esac
	return 1
}

witswitch_is_dsa_port() {
	local port="$1" driver

	[ -e "/sys/class/net/$port/dsa/master" ] && return 0

	driver=$(witswitch_port_driver "$port") || return 1
	witswitch_is_switch_driver "$driver"
}

witswitch_dsa_driver() {
	local port driver

	for port in /sys/class/net/*/; do
		port=$(basename "$port")
		case "$port" in
			lo|br-*|wlan*|sit*|ip6*|teql*|ifb*|gre*|tunl*) continue ;;
		esac
		driver=$(witswitch_port_driver "$port") || continue
		if witswitch_is_switch_driver "$driver"; then
			echo "$driver"
			return 0
		fi
		[ -e "/sys/class/net/$port/dsa/master" ] || continue
		echo "$driver"
		return 0
	done

	for driver in /sys/bus/mdio_bus/drivers/qca8k* \
		/sys/bus/platform/drivers/mt7530* /sys/bus/platform/drivers/qca8k*; do
		[ -d "$driver" ] || continue
		basename "$driver"
		return 0
	done

	echo "unknown"
}

witswitch_target_supported() {
	local target family

	target=$(witswitch_openwrt_target)
	case "$target" in
		mediatek/*|ramips/*|ipq40xx/*|ipq806x/*|qualcommax/*)
			return 0
			;;
	esac

	family=$(witswitch_switch_family_probe)
	[ "$family" = "mtk" ] || [ "$family" = "qca" ]
}

witswitch_platform_label() {
	local family target driver

	family=$(witswitch_switch_family)
	target=$(witswitch_openwrt_target)
	driver=$(witswitch_dsa_driver)

	case "$family" in
		mtk) printf 'MediaTek DSA (%s, %s)' "$target" "$driver" ;;
		qca) printf 'Qualcomm IPQ DSA (%s, %s)' "$target" "$driver" ;;
		*) printf 'Unknown DSA (%s, %s)' "$target" "$driver" ;;
	esac
}
