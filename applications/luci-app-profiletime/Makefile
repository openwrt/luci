# SPDX-License-Identifier: GPL-3.0-or-later

include $(TOPDIR)/rules.mk

PKG_VERSION:=0.5.7
PKG_RELEASE:=1
PKG_LICENSE:=GPL-3.0-or-later

LUCI_TITLE:=ProfileTime parental control
LUCI_DESCRIPTION:=LuCI interface for the ProfileTime parental control service
LUCI_DEPENDS:=+luci-base +profiletime
LUCI_EXTRA_DEPENDS:=profiletime (>=0.5.7-r1)
LUCI_URL:=https://github.com/owrtpc/core
PKG_MAINTAINER:=Fabrizio Pellegrini <desmofab@gmail.com>

LUCI_MAINTAINER:=$(PKG_MAINTAINER)

include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature
