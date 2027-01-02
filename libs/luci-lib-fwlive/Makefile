# SPDX-License-Identifier: Apache-2.0
include $(TOPDIR)/rules.mk

PKG_NAME:=luci-lib-fwlive
PKG_VERSION:=1
PKG_RELEASE:=9
PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=Lucas Albers <lucas.b.albers@gmail.com>

include $(INCLUDE_DIR)/package.mk

define Package/luci-lib-fwlive
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=7. Libraries
  CONFLICTS:=fwlive-poll-runtime
  EXTRA_DEPENDS:=$(if $(CONFIG_USE_APK),!fwlive-poll-runtime (>=0))
  TITLE:=Firewall Live View bounded read runtime
  DEPENDS:=@KERNEL_PID_NS +ucode +ucode-mod-fs +ucode-mod-resolv
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_CPPFLAGS) -std=c11 -Wall -Wextra -Werror \
		'-DCOMPANION="/usr/libexec/fwlive-poll/fwlive.uc"' \
		$(CURDIR)/src/guard.c -o $(PKG_BUILD_DIR)/guard $(TARGET_LDFLAGS)
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_CPPFLAGS) -std=c11 -Wall -Wextra -Werror \
		'-DPEER_PATH="/usr/libexec/fwlive-poll-runtime/rules.uc"' -DDEADLINE_MS=5000 -DMAX_BYTES=65536 \
		$(CURDIR)/src/read-peer.c -o $(PKG_BUILD_DIR)/reader-rules $(TARGET_LDFLAGS)
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_CPPFLAGS) -std=c11 -Wall -Wextra -Werror \
		'-DPEER_PATH="/usr/libexec/fwlive-poll-runtime/resolve-peer"' -DDEADLINE_MS=3000 -DMAX_BYTES=16384 \
		$(CURDIR)/src/read-peer.c -o $(PKG_BUILD_DIR)/reader-resolve $(TARGET_LDFLAGS)
endef

define Package/luci-lib-fwlive/install
	$(INSTALL_DIR) -m 0700 $(1)/usr/libexec/fwlive-poll-runtime
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/guard $(1)/usr/libexec/fwlive-poll-runtime/guard
	chmod 0700 $(1)/usr/libexec/fwlive-poll-runtime/guard
	$(INSTALL_DATA) ./files/guarded-reply.uc $(1)/usr/libexec/fwlive-poll-runtime/
	$(INSTALL_DATA) ./files/reply-budget.uc $(1)/usr/libexec/fwlive-poll-runtime/
	$(INSTALL_DATA) ./files/poll-filter-worker.uc ./files/poll-filter.uc ./files/poll-rows.uc \
		./files/classify-spec.uc ./files/classifier.uc ./files/summary.uc $(1)/usr/libexec/fwlive-poll-runtime/
	$(INSTALL_DATA) ./files/hot.uc ./files/poll-owner.uc ./files/adaptive-policy.uc ./files/adaptive-state.uc $(1)/usr/libexec/fwlive-poll-runtime/
	chmod 0600 $(1)/usr/libexec/fwlive-poll-runtime/*.uc
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/reader-rules $(1)/usr/libexec/fwlive-poll-runtime/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/reader-resolve $(1)/usr/libexec/fwlive-poll-runtime/
	$(INSTALL_BIN) ./files/rules.uc $(1)/usr/libexec/fwlive-poll-runtime/
	$(INSTALL_BIN) ./files/resolve-peer $(1)/usr/libexec/fwlive-poll-runtime/
	$(INSTALL_DATA) ./files/resolve.uc $(1)/usr/libexec/fwlive-poll-runtime/
	$(INSTALL_DATA) ./files/resolve-stdin.uc $(1)/usr/libexec/fwlive-poll-runtime/
	touch $(1)/usr/libexec/fwlive-poll-runtime/peers-1
	chmod 0600 $(1)/usr/libexec/fwlive-poll-runtime/peers-1
	$(INSTALL_DATA) ./files/poll-native-1 $(1)/usr/libexec/fwlive-poll-runtime/
	chmod 0600 $(1)/usr/libexec/fwlive-poll-runtime/poll-native-1
	touch $(1)/usr/libexec/fwlive-poll-runtime/abi-1
	chmod 0600 $(1)/usr/libexec/fwlive-poll-runtime/abi-1
endef

$(eval $(call BuildPackage,luci-lib-fwlive))
