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

## Permissions in `acl.d` and `menu.d`

The files in `root/usr/share/rpcd/acl.d/` decide what an account may do
as root. Compare every line that a PR adds or changes there with what
the pages really call.

- An `exec` rule without arguments allows every argument. A `*` also
  matches spaces, so it lets further options in. Ask for the complete
  command line, or for a helper that ignores its arguments and reads its
  settings from UCI (see `luci-app-minidlna`). The rule for such a helper
  needs no arguments.
- Everything that changes something belongs in `write`: service actions,
  generating keys, uploads, and ubus methods that set, start or stop
  something.
- `read` on a whole directory often includes keys or passwords. Ask for
  the single files that the page shows. A plain list of paths in the
  `read` part, like `"file": [ "/etc/example/*" ]`, means `read` as well.
- A ubus method that returns a private key, a password or a token belongs
  in `write` too, even if it changes nothing.
- `fs.read()`, `fs.stat()`, `fs.exec()` and `fs.write()` also need the
  method in `file` below `ubus`. `fs.exec_direct()` needs `exec` in
  `cgi-io`, and `fs.read_direct()` needs `download`. Without them the
  page works only for accounts that get them from another package, for
  example for root. `luci-base` allows `list` on every path, so
  `fs.stat()` and `fs.list()` need no rule for the path itself.
- `acl.d` does not limit a function that a file in `menu.d` calls
  (`"type": "function"` or `"call"`). It runs as root for every account
  that may open the page. If it changes something, ask for
  `"post": true` and for a check that refuses accounts which may only
  read (`dispatched.readonly`).

## Values from outside

Host names, SSIDs, file names, log lines, names of processes and
containers, and answers of other servers are chosen by somebody else.
Settings and the arguments of RPC calls and URLs count as well, because
an account may be allowed to use only this application. Flag such values
if they end up as HTML, in a command or in a path without protection.
Fixed texts and translations are fine.

- `innerHTML`, `E()`, `dom.append()`, `dom.content()`, notifications,
  dialogs and options with `rawhtml` insert a string as HTML. Ask for an
  array instead, for example `E('span', [ value ])`. The strings in it are
  inserted as text.
- In a cell of `cbi_update_table()` a string is HTML too, but an array
  alone means sort value and shown value. Ask for an element like the one
  above or for `'%h'.format(value)`. The second one is also right for
  descriptions in forms. `%s` does not escape anything. For a number, for
  example a port, `%d` is enough.
- `{{ value }}` in a `*.ut` template is not escaped. Ask for
  `entityencode()`.
- Attributes are set as text, but an address in a link, in
  `window.open()` or in `location` can start with `javascript:`. Ask for
  a check of its beginning, for example for `http://` or `https://`.
- In ucode, `system()` and `popen()` start a shell for a string. If such
  a value is part of it without quotes, ask for an array. On
  openwrt-25.12 `popen()` takes only a string, so ask for quotes there.
- Quoting does not stop a value that starts with `-` from being read as
  an option. Ask for `--` in front of it or for a check of the value.
- If a value becomes part of a path, `../` leaves the directory. Ask for
  a check of the name.
