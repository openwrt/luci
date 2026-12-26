# SPDX-License-Identifier: Apache-2.0
#
include $(TOPDIR)/rules.mk

LUCI_TITLE:=Firewall Live View
LUCI_DESCRIPTION:=Live firewall log table (firewall4/nft; iptables-tagged lines still classify) with filters
LUCI_DEPENDS:=+luci-base +logd +jsonfilter +ucode +ucode-mod-fs +ucode-mod-ubus +ucode-mod-uci +luci-lib-fwlive
LUCI_EXTRA_DEPENDS:=luci-lib-fwlive (>=1-r9)
LUCI_PKGARCH:=all

PKG_VERSION:=0.1.72
PKG_RELEASE:=1

PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=Lucas Albers <lucas.b.albers@gmail.com>

define Package/luci-app-fwlive/prerm
#!/bin/sh
case "$${IPKG_INSTROOT}" in
	''|/) ;;
	*) exit 0 ;;
esac
# The opkg wrapper invokes this body as <wrapper> <action>.
# OpenWrt APK post-upgrade/pre-deinstall wiring is in package-pack.mk;
# post-upgrade exports PKG_UPGRADE=1. This guard is belt-and-braces with
# the upgrade action arg.
# A version-shaped $$1 with empty $$2 is APK uninstall (pre-deinstall).
# Same-version APK reinstall uses post-upgrade and does not run this hook.
# A version-changing APK upgrade also skips this hook: apk-tools 3.0
# runs post-upgrade (PKG_UPGRADE=1) on the new package and pre-deinstall
# only on uninstall (apk del). Lab-proven on OpenWrt 25.12.5
# (apk-tools 3.0.5), 0.1.43-r1 -> 0.1.44-r1.
[ "$${PKG_UPGRADE:-}" = 1 ] && exit 0
case "$${2-}" in
	remove) ;;
	upgrade) exit 0 ;;
	'')
		case "$${1-}" in
			remove) ;;
			upgrade|''|[!0-9]*) exit 0 ;;
			# Character-class '.' so the version arm is a literal dot (1a2 must not restore).
			[0-9]*[.][0-9]*) ;;
			*) exit 0 ;;
		esac
		;;
	*) exit 0 ;;
esac
. /usr/libexec/fwlive-logging.sh
# Best-effort restore still exits 0 so a transient lock/pending-staging failure
# cannot strand the package half-removed. The baseline is kept on failure for
# admin recovery; helpers are still present while this prerm runs.
if [ -r /usr/libexec/fwlive-wan-native/toggle.sh ]; then
	. /usr/libexec/fwlive-wan-native/toggle.sh
	native_wan_restore >/dev/null || logger -t fwlive "WAN log baseline restore failed during uninstall"
else
	restore_wan_log_baseline >/dev/null || logger -t fwlive "WAN log baseline restore failed during uninstall"
fi
exit 0
endef

define Build/Prepare/luci-app-fwlive
	chmod 0700 $(PKG_BUILD_DIR)/root/usr/libexec/rpcd/fwlive
	cd $(PKG_BUILD_DIR)/root/usr/libexec && \
		chmod 0700 fwlive-poll fwlive-wan-native && \
		chmod 0600 fwlive-poll/* fwlive-wan-native/* && \
		chmod 0700 fwlive-poll/fwlive.uc
endef

include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature
