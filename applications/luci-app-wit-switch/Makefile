# SPDX-License-Identifier: GPL-2.0-or-later

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-wit-switch
PKG_VERSION:=1.0.3
PKG_RELEASE:=3
PKG_MAINTAINER:=Muhammad Al-Qadhy <m.ismael@gmail.com>
PKG_LICENSE:=GPL-2.0-or-later

LUCI_TITLE:=Wit-Switch (DSA)
LUCI_DESCRIPTION:=Switch-admin UI for kernel DSA on MediaTek and Qualcomm IPQ. \
	VLAN matrix, port status, mirroring, STP, software QoS, L2 security, LLDP.
LUCI_DEPENDS:= \
	+luci-base \
	+rpcd \
	+ethtool \
	+ip-bridge \
	+tc-full \
	+kmod-sched-core \
	+kmod-sched-act-police \
	+kmod-sched-flower \
	+kmod-nft-bridge \
	+nftables-json \
	+lldpd

LUCI_PKGARCH:=all

include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature

