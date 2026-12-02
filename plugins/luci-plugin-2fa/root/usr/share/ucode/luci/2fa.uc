// Copyright (c) 2024 Christian Marangi <ansuelsmth@gmail.com>
// Copyright (c) 2026 tokiskai galaxy <moebest@outlook.jp>
// Copyright 2026 Florian Eckert <fe@dev.tdt.de>
// Licensed to the public under the Apache License 2.0.

/*
 * Helpers of the 2FA plugin: HOTP (RFC 4226) and TOTP (RFC 6238)
 * codes and the user settings in /etc/config/2fa
 */

'use strict';

import { open } from 'fs';
import { sha1 } from 'digest';
import { pack } from 'struct';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/* Number of HOTP counter values accepted ahead of the stored counter */
export const HOTP_LOOKAHEAD = 10;

const base32_decode_table = (function() {
	let t = {};
	for (let i = 0; i < 26; i++) { t[ord('A') + i] = i; t[ord('a') + i] = i; }
	for (let i = 0; i < 6; i++) { t[ord('2') + i] = 26 + i; }
	return t;
})();

function decode_base32_to_bin(string) {
	let clean = replace(string, /[\s=]/g, "");
	if (length(clean) == 0) return null;

	let bin = "";
	let buffer = 0;
	let bits = 0;

	for (let i = 0; i < length(clean); i++) {
		let val = base32_decode_table[ord(clean, i)];
		if (val == null) continue;

		buffer = (buffer << 5) | val;
		bits += 5;

		if (bits >= 8) {
			bits -= 8;
			bin += chr((buffer >> bits) & 0xff);
		}
	}
	return bin;
}

function encode_bin_to_base32(bin) {
	let out = '';
	let buffer = 0;
	let bits = 0;

	for (let i = 0; i < length(bin); i++) {
		buffer = ((buffer << 8) | ord(bin, i)) & 0xfff;
		bits += 8;

		while (bits >= 5) {
			bits -= 5;
			out += substr(BASE32_ALPHABET, (buffer >> bits) & 0x1f, 1);
		}
	}

	return out;
}

function calculate_hmac_sha1(key, message) {
	const blocksize = 64;
	if (length(key) > blocksize) key = hexdec(sha1(key));
	while (length(key) < blocksize) key += chr(0);

	let o_key_pad = "", i_key_pad = "";
	for (let i = 0; i < blocksize; i++) {
		let k = ord(key, i);
		o_key_pad += chr(k ^ 0x5c);
		i_key_pad += chr(k ^ 0x36);
	}
	let inner_hash = hexdec(sha1(i_key_pad + message));
	return sha1(o_key_pad + inner_hash);
}

function constant_time_compare(a, b) {
	if (length(a) != length(b))
		return false;

	let result = 0;
	for (let i = 0; i < length(a); i++)
		result = result | (ord(a, i) ^ ord(b, i));

	return result == 0;
}

export function calculate_otp(secret_base32, counter_int) {
	let secret_bin = decode_base32_to_bin(secret_base32);
	if (!secret_bin) return null;

	let counter_bin = pack(">Q", counter_int);

	let hmac_hex = calculate_hmac_sha1(secret_bin, counter_bin);

	let offset = int(substr(hmac_hex, 38, 2), 16) & 0xf;
	let binary_code = int(substr(hmac_hex, offset * 2, 8), 16) & 0x7fffffff;

	return sprintf("%06d", binary_code % 1000000);
}

/*
 * Generate a random 160 bit secret as recommended by RFC 4226 and
 * return it Base32 encoded. 20 bytes give exactly 32 characters, so
 * no padding is needed.
 */
export function generate_secret() {
	let fd = open('/dev/urandom', 'r');
	if (!fd)
		return null;

	let bin = fd.read(20);
	fd.close();

	if (length(bin) != 20)
		return null;

	return encode_bin_to_base32(bin);
}

/*
 * Check a TOTP code against the current and the two adjacent
 * time windows. Returns true on a match.
 */
export function verify_totp(secret, step, code) {
	if (step <= 0)
		step = 30;

	let now = time();

	for (let offset in [ 0, -1, 1 ]) {
		let expected = calculate_otp(secret, int((now + offset * step) / step));

		if (expected && constant_time_compare(expected, code))
			return true;
	}

	return false;
}

/*
 * Check a HOTP code against the stored counter and the following
 * HOTP_LOOKAHEAD values. Returns the counter to store next on a
 * match, otherwise null.
 */
export function verify_hotp(secret, counter, code) {
	for (let i = 0; i < HOTP_LOOKAHEAD; i++) {
		let expected = calculate_otp(secret, counter + i);

		if (expected && constant_time_compare(expected, code))
			return counter + i + 1;
	}

	return null;
}

/*
 * Access to the 2FA user settings in /etc/config/2fa. Every user has
 * an anonymous section of type user with the option username.
 */

/* Return the name of the section of the given user or null */
export function find_user(uci, username) {
	let sid = null;

	if (type(username) != 'string' || username == '')
		return null;

	uci.foreach('2fa', 'user', (s) => {
		if (s.username == username) {
			sid = s['.name'];
			return false;
		}
	});

	return sid;
}

/*
 * Return the settings of the given user or null if the user has no
 * key configured.
 */
export function get_user(uci, username) {
	let sid = find_user(uci, username);

	if (!sid)
		return null;

	let s = uci.get_all('2fa', sid);

	if (!s?.key)
		return null;

	let step = int(s.step ?? 30);
	let counter = int(s.counter ?? 0);

	if (!(step > 0))
		step = 30;

	if (!(counter >= 0))
		counter = 0;

	return {
		sid: sid,
		username: username,
		key: s.key,
		type: (s.type == 'hotp') ? 'hotp' : 'totp',
		step: step,
		counter: counter,
		enabled: (s.enabled != '0')
	};
}

/*
 * Return the names, OTP types and enabled states of all users with a
 * key
 */
export function list_users(uci) {
	let users = [];

	uci.foreach('2fa', 'user', (s) => {
		if (!s.username || !s.key)
			return;

		push(users, {
			username: s.username,
			type: (s.type == 'hotp') ? 'hotp' : 'totp',
			enabled: (s.enabled != '0')
		});
	});

	return users;
}
