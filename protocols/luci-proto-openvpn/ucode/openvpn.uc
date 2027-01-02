// SPDX-License-Identifier: Apache-2.0

'use strict';

export const openvpn_dir = '/etc/openvpn';

/* Key types accepted by "openvpn --genkey". Anything outside this set is
 * rejected, so the value can never introduce shell metacharacters or escape
 * the key directory. */
export const keytypes = [
	'secret',
	'tls-crypt',
	'tls-auth',
	'auth-token',
	'tls-crypt-v2-server',
	'tls-crypt-v2-client'
];

/* ifname is a UCI section name, so restrict it to the characters UCI allows.
 * This keeps path separators and ".." out of the generated key paths. */
export function is_valid_iface(ifname) {
	return length(ifname) > 0 && match(ifname, /^[a-zA-Z0-9_-]+$/) != null;
}

export function key_dir(ifname, kt) {
	return `${openvpn_dir}/${ifname}/${kt}`;
}
