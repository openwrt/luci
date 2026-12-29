# SPDX-License-Identifier: MIT
#
# MTUN-XD frontend package for the openwrt/luci applications feed.
# LuCI sources are carried in this directory; no external source archive is used.

include $(TOPDIR)/rules.mk

PKG_VERSION:=1.2.5
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=Lima Droid <ggooggllee888888@gmail.com>

LUCI_TITLE:=MTUN-XD (墨枢云境) Mihomo management suite
LUCI_DESCRIPTION:=LuCI frontend for the MTUN-XD Mihomo management backend
LUCI_DEPENDS:=+luci-base +mtun-xd
LUCI_PKGARCH:=all
LUCI_MAINTAINER:=Lima Droid <ggooggllee888888@gmail.com>
LUCI_URL:=https://github.com/OpenWrt-MTUN-XD/OpenWrt-MTUN-XD

include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature
