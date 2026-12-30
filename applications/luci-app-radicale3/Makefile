
include $(TOPDIR)/rules.mk

# cspell:words TOPDIR LUCI Radicale buildroot rpcd

LUCI_TITLE:=Radicale v3 CalDAV/CardDAV Server
LUCI_DEPENDS:=+luci-base +radicale3 +rpcd +rpcd-mod-rad3-enc +rpcd-mod-rpcsys

PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=Daniel F. Dickinson <dfdpublic@wildtechgarden.ca>
PKG_PROVIDES:=luci-app-radicale2

LUCI_EXTRA_DEPENDS:=radicale3 (>=3.7.1-r1)

include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature
