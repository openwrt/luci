include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-antiblock

PKG_MAINTAINER:=Karen Khachatryan <karen0734@gmail.com>
LUCI_MAINTAINER:=$(PKG_MAINTAINER)
PKG_LICENSE:=AGPL-3.0-or-later

LUCI_TITLE:=AntiBlock Web UI
LUCI_URL:=https://github.com/karen07/luci-app-antiblock-openwrt-package
LUCI_DESCRIPTION:=Provides Web UI for AntiBlock
LUCI_DEPENDS:=+luci-base +antiblock

include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature
