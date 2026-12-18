# SPDX-License-Identifier: Apache-2.0
  define Fwlive/PrepareCurrentPoll
	sh ./current/prepare.sh $(PKG_BUILD_DIR)/root
  endef
  Hooks/Prepare/Post += Fwlive/PrepareCurrentPoll
