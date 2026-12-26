# LLM review rules — openwrt/luci

LuCI-specific patterns to flag. The review routine reads this at
session start. General contribution rules (commit subject prefix,
Signed-off-by, real-name author, line length) live in
[`CONTRIBUTING.md`](../CONTRIBUTING.md) and are already enforced by
the formality CI bot — don't duplicate those checks.

## Syncs from another repository

Applications and themes are developed in `openwrt/luci`, see "Application
sources" in CONTRIBUTING.md. Review their pull requests here, even if the
Makefile or the README of the package links to another repository. Do not
send the contributor there.

Flag a pull request that copies a whole release from another repository.
Its subject is usually "update to 1.2.3", and one commit holds many
unrelated changes. Ask for one commit per change. An application that
changes together with its service in `openwrt/packages` is not such a
copy, even if the subject says "sync with" or "release".

Compare the pull request with the history of the same files. If it
brings back code that an earlier commit in `openwrt/luci` changed or
removed and the description does not say why, name the file and that
commit. Treewide commits are affected most often. For example,
f41478a9b8 (`luci-app-pbr`: update to 1.1.8) put back `var` where
e1d8f0e6f9 (treewide: declare rpc calls with const) had just changed it
to `const`.

## Backend coupling across repos

A new UCI option or service interaction in LuCI is only useful if a
backend actually reads it. Recurring failure mode (PRs #8498, #8533,
#8590): the LuCI frontend exposes an option whose name does not appear
in any backend, so the setting silently does nothing.

When a PR adds a UCI field or RPC call, check that a consumer exists:

- `luci-mod-network`, `luci-proto-*` --> `netifd` (and its proto
  handler scripts under `/lib/netifd/proto/`)
- `luci-app-firewall` --> `firewall4` (`/usr/share/firewall4/`)
- `luci-app-<pkg>` --> the `<pkg>` package itself, usually in
  `feeds/packages` or `feeds/routing`

If the option name does not appear in any consumer (grep the relevant
`~/extra/<repo>-<ref>` tree), flag as "frontend-only with no backend
consumer" and ask which daemon or script reads it. When the change
depends on a not-yet-merged PR in another repo, that dependency should
be called out in the PR description.
