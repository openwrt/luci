include $(TOPDIR)/rules.mk

PKG_LICENSE:=MIT
PKG_MAINTAINER:=Ash Clarke <clarkeaj@hotmail.co.uk>

LUCI_TITLE:=LuCI interface for qosify
LUCI_DESCRIPTION:=Web UI for the qosify CAKE/eBPF traffic shaping daemon
LUCI_DEPENDS:=+luci-base +qosify +rpcd-mod-ucode +ucode-mod-fs +ucode-mod-uci
PKG_PROVIDES:=luci-app-qos

# qosify leaves clsact and ifb-dns behind when it stops, and its own prerm may
# run after this one, so a copy of cleanup waits in the background for qosify to
# exit. If qosify stays installed and running it touches nothing. The copy is a
# mktemp file: a fixed /tmp name could be created first by another user and
# rewritten before root runs it. The copy is made in the foreground, before prerm
# returns and the package manager removes the original; only the wait is
# backgrounded.
define Package/luci-app-qosify/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || [ "$${PKG_UPGRADE}" = 1 ] || {
	t=$$(mktemp /tmp/qosify-luci-cleanup.XXXXXX) || exit 0
	if cat /usr/share/qosify-luci/cleanup > "$$t" && chmod 700 "$$t"; then
		{ "$$t" wait; rm -f "$$t"; } </dev/null >/dev/null 2>&1 &
	else
		rm -f "$$t"
	fi
}
exit 0
endef

include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature
