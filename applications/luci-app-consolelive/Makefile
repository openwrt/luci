include $(TOPDIR)/rules.mk

PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=Apache-2.0 Unicode-DFS-2016
PKG_MAINTAINER:=Zhou Yang <github@arjenzhou.com>
LUCI_MAINTAINER:=Zhou Yang <github@arjenzhou.com>

LUCI_TITLE:=ConsoleLive LAN video relay, local chat and live dashboard
LUCI_DESCRIPTION:=Receive PS5 native broadcasts or LAN RTMP streams on the router, distribute them via HTTP-FLV, UDP or RTMP/RTMPS, and display authorized chat locally.
LUCI_DEPENDS:=+luci-base +firewall4 +ffmpeg +libffmpeg-full +ca-bundle +openssl-util +ucode +ucode-mod-fs +ucode-mod-io +ucode-mod-digest +ucode-mod-struct +ucode-mod-zlib +ucode-mod-uci +ucode-mod-socket +ucode-mod-ubus +ucode-mod-uloop +qrencode +rpcd +uhttpd
LUCI_PKGARCH:=all
LUCI_BUILD_DEPENDS:=ucode/host
# csstidy drops the container queries used by the responsive relay controls.
LUCI_MINIFY_CSS:=0

define Build/Prepare/luci-app-consolelive
	chmod 0600 $(PKG_BUILD_DIR)/root/etc/config/consolelive $(PKG_BUILD_DIR)/root/etc/config/livepanel
	ucode ./viewer_i18n.uc ./po $(PKG_BUILD_DIR)/htdocs/livepanel/screen.js
endef

define Package/luci-app-consolelive/conffiles
/etc/config/consolelive
/etc/config/livepanel
endef

# Reload rpcd only once the package files have disappeared.
Package/luci-app-consolelive/postrm:=$(file <./postrm.uc)

include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature
