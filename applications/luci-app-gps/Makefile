#
# Copyright (C) 2026 Alfonso Gamboa <gtxent@gmail.com>
#
# This is free software, licensed under Apache-2.0.
# See /LICENSE for more information.
#

include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI GPS status page (gpsd)
LUCI_DEPENDS:=+luci-base +rpcd-mod-ucode +ucode-mod-socket +ucode-mod-uloop +gpsd

PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=Alfonso Gamboa <gtxent@gmail.com>

include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature
