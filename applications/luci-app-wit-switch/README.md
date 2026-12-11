# luci-app-wit-switch (Wit-Switch)

LuCI application for **kernel DSA** switch ports on MediaTek (`mt7530` / `mt7531`) and Qualcomm IPQ (`qca8k`, including `qca8k-ipq4019` on ipq40xx). Not for legacy swconfig switches.

**Menu:** Network → Wit-Switch

## Backend

- **ubus** object: `wit-switch` (`/usr/libexec/rpcd/wit-switch`)
- **UCI:** `/etc/config/network` (`bridge-vlan`, bridge devices) and `/etc/config/wit-switch` (labels, mirror, QoS, STP prefs)

Quick check on a device:

```sh
ubus call wit-switch get_config
ubus call wit-switch port_list
ubus call wit-switch port_status
```

On ipq40xx (Linux 6.6+), `port_list` must include `lan*` and `wan` when `dsa_driver` is `qca8k-ipq4019`.

## Relation to stock LuCI

- **Network → Devices → Bridge VLAN filtering** and **Switch / VLAN Configuration** (`luci-mod-network`) edit the same `network` UCI; Wit-Switch is a switch-admin view (matrix, mirror, QoS, isolation, L2 security, LLDP) with `wit-switch` persistence for features outside vanilla bridge UCI.

## Testing

From the witswitch feed repository (not in this tree when vendored into LuCI):

```sh
ssh root@device 'sh -s' < scripts/device-test.sh
```

## License

GPL-2.0-or-later
