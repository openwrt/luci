# luci-app-rustdesk-server

LuCI web interface for [RustDesk Server](https://github.com/rustdesk/rustdesk-server) on OpenWrt.
It configures and controls `hbbs` (ID server) and `hbbr` (relay server), and shows the public key
that clients need.

## Install

On snapshot builds:

```
apk add luci-app-rustdesk-server
```

This also installs `rustdesk-server`, which ships the binaries, the init script and the UCI config.
For the upstream command line tool, install `rustdesk-utils`.

## Files

- `/etc/config/rustdesk-server`: UCI configuration, edited by this app.
- `/etc/init.d/rustdesk-server`: init script for both daemons.
- `/etc/rustdesk/`: key pair `id_ed25519` and `id_ed25519.pub`, kept across sysupgrade. If you lose
  it, reconfigure every client with the new key.
- `/tmp/rustdesk_db_v2.sqlite3`: ID server database, kept in RAM and rebuilt after a reboot.

## Client setup

In the RustDesk client, open Settings, Network, ID/Relay Server and enter:

- ID Server: `<router host or IP>:21116`
- Relay Server: `<router host or IP>:21117`
- Key: the key from the Public Key section. The Copy button appears only when LuCI is open over HTTPS.

## Firewall

Turn on "Open firewall ports" on the General tab to open the ports of both daemons in every
firewall zone. With the default ports these are TCP 21115 to 21119 and UDP 21116. Leave it off to
write your own traffic rules.

## Troubleshooting

- No public key: enable and start the ID server. It creates the key on first run.
- Regenerate Key greyed out: start the ID server.
- Clients cannot connect: check that the firewall allows the ports above.
- Daemon output: open the Log tab or run `logread -e hbb`. Set `RUST_LOG` to `debug` for more detail.
- Running instances: run `service rustdesk-server status`.
