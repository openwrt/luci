#
# Copyright (C) 2026
#
# This is free software, licensed under the Apache License, Version 2.0 .
#

include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI Support for Remote OpenWrt Target Management
LUCI_DEPENDS:=+luci-base +rpcd +rpcd-mod-ucode +openssh-client +openssh-keygen +@BUSYBOX_CONFIG_NC
PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=Lutz Müller <github@topfrose.de>

include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature
