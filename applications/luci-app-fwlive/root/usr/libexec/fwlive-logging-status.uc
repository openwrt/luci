/* SPDX-License-Identifier: Apache-2.0 */
'use strict';

import { readfile, stat } from 'fs';

const PROC_PATHS = {
	ipv4Log: '/proc/sys/net/netfilter/nf_log/2',
	ipv6Log: '/proc/sys/net/netfilter/nf_log/10',
	ipv6Addresses: '/proc/net/if_inet6',
	ipv4Tables: '/proc/net/ip_tables_names',
	ipv6Tables: '/proc/net/ip6_tables_names',
	meminfo: '/proc/meminfo',
	cpuinfo: '/proc/cpuinfo'
};

const FIREWALL_INPUTS = {
	base: '/etc/config/firewall',
	overlay: '/var/run/uci/firewall',
	delta: '/tmp/.uci/firewall'
};

const UCI_INPUT_BYTES = 256 * 1024;
const BOUNDED_ZONE_FALLBACK = 8;
const BACKEND_BYTES = 256;
const TABLE_BYTES = 65536;
const MEMINFO_BYTES = 16384;
const CPUINFO_BYTES = 1024 * 1024;

function procText(path, limit) {
	if (stat(path)?.type != 'file')
		return '';
	return readfile(path, limit + 1) ?? '';
}

function loggerReady(path, exact) {
	const raw = procText(path, BACKEND_BYTES);
	if (length(raw) > BACKEND_BYTES)
		return exact ? null : false;
	const value = replace(replace(raw, /^[[:space:]]+/, ''), /[[:space:]]+$/, '');
	return length(value) > 0 && lc(value) != 'none';
}

function hasContent(raw) {
	return !!match(raw, /[^[:space:]]/);
}

function weakDevice(paths) {
	const memory = procText(paths.meminfo, MEMINFO_BYTES);
	const processors = procText(paths.cpuinfo, CPUINFO_BYTES);
	if (length(memory) > MEMINFO_BYTES || length(processors) > CPUINFO_BYTES)
		return false;

	let memTotal = null;
	for (let line in split(memory, '\n')) {
		const found = match(line, /^MemTotal:[[:space:]]*([^[:space:]]*)/);
		if (found) {
			memTotal = found[1];
			break;
		}
	}
	if (!match(memTotal, /^[0-9]+$/))
		return false;

	let cores = 0;
	for (let line in split(processors, '\n')) {
		if (match(line, /^processor[[:space:]].*:/))
			cores++;
	}
	return cores > 0 && (int(memTotal, 10) < 262144 || cores == 1);
}

// Convert the typed value to the text returned by uci get. The CLI joins
// list elements with spaces and quotes list elements containing whitespace.
export function legacyValue(value) {
	if (type(value) == 'array')
		value = join(' ', map(value, (item) => {
			if (match(item, /[ \t\r\n]/))
				return "'" + replace(item, /'/g, "'\\''") + "'";
			return item;
		}));
	return type(value) == 'string' ? rtrim(value, '\n') : '';
};

// libuci prefers the runtime override and applies the saved firewall delta.
function fileStamp(info) {
	return [info.dev?.major, info.dev?.minor, info.inode, info.size, info.mtime, info.ctime];
}

export function firewallInputSnapshot(paths, limit) {
	paths ??= FIREWALL_INPUTS;
	limit ??= UCI_INPUT_BYTES;

	const overlay = stat(paths.overlay);
	const base = overlay ?? stat(paths.base);
	const delta = stat(paths.delta);
	if (!base || base.type != 'file' || (delta && delta.type != 'file') ||
	    base.size + (delta?.size ?? 0) > limit)
		return null;

	// Best-effort change detection for root-managed files. A matching stamp
	// does not prove that a same-size in-place edit could not race the load.
	return {
		stamp: sprintf('%J', [!!overlay, fileStamp(base), delta ? fileStamp(delta) : null]),
		bytes: base.size + (delta?.size ?? 0)
	};
};

function shellShowCanFrame(section) {
	if (!match(section['.type'], /^[A-Za-z0-9_]+$/))
		return false;

	for (let option in keys(section)) {
		if (substr(option, 0, 1) == '.')
			continue;

		const value = section[option];
		const parts = type(value) == 'array' ? value : [value];
		for (let part in parts) {
			if (index(part, '\n') >= 0)
				return false;
			if ((option == 'name' || option == 'network') && match(part, /[|\t\r]/))
				return false;
		}
	}
	return true;
}

function showValue(value) {
	return type(value) == 'array' ? join(' ', value) : legacyValue(value);
}

function wanMatches(name, network) {
	return name == 'wan' || !!match(' ' + (network || name) + ' ', / wan6? /);
}

export function wanSelection(config, ordinaryOnly) {
	let zone = null;
	let section = null;
	let ordinal = 0;
	let shellCanFrame = true;
	let shellMatched = false;
	let ordinary = true;
	const candidates = [];

	config?.foreach('firewall', null, (current) => {
		if (shellCanFrame && !shellShowCanFrame(current))
			shellCanFrame = false;
		if (current['.type'] != 'zone')
			return;

		// libuci's @zone[N] indexes all zones, including named sections.
		const id = current['.anonymous'] ? '@zone[' + ordinal + ']' : current['.name'];
		ordinal++;
		const getName = legacyValue(current.name);
		const getNetwork = legacyValue(current.network);
		// Only use the native capture when the CLI and typed bindings agree.
		if (ordinaryOnly && ((current.name != null && (!getName || type(current.name) != 'string')) ||
		    showValue(current.network) !== getNetwork || showValue(current.device) !== legacyValue(current.device)))
			ordinary = false;

		// The writer selects from decoded uci show, then verifies the first
		// match with uci get, which can quote list elements. A mismatch takes
		// the writer's bounded per-option fallback even in a stable snapshot.
		if (shellCanFrame && !shellMatched) {
			const shownName = showValue(current.name);
			const shownNetwork = showValue(current.network);
			if (wanMatches(shownName || id, shownNetwork)) {
				shellMatched = true;
				shellCanFrame = shownName == getName && shownNetwork == getNetwork;
			}
		}
		if (zone != null)
			return;

		const name = getName || id;
		push(candidates, name);
		if (wanMatches(name, getNetwork)) {
			zone = id;
			section = current;
		}
	});

	// Refuse an over-limit fallback before delegating other unsupported
	// inputs to the shell. Ordinary scans have no eight-zone limit.
	if (!shellCanFrame && ordinal > BOUNDED_ZONE_FALLBACK)
		return { zone: null, section: null, candidates: [], error: 'wan_zone_limit_exceeded' };

	if (ordinaryOnly && (!ordinary || !shellCanFrame))
		return null;

	return { zone, section, candidates };
};

export function loggerReadiness(paths, exact) {
	paths ??= PROC_PATHS;
	const ipv4 = loggerReady(paths.ipv4Log, exact);
	const addresses = procText(paths.ipv6Addresses, TABLE_BYTES);
	// Treat an oversized IPv6 inventory as possibly populated.
	const needsIpv6 = length(addresses) > TABLE_BYTES || hasContent(addresses);
	const ipv6 = !needsIpv6 || loggerReady(paths.ipv6Log, exact);
	if (exact && (ipv4 === null || ipv6 === null || length(addresses) > TABLE_BYTES))
		return null;
	return { ipv4, ipv6 };
};

export function loggingStatus(config, paths, pendingStop) {
	paths ??= PROC_PATHS;
	const selection = wanSelection(config);
	const log = legacyValue(selection.section?.log);
	const wanLog = length(log) <= 10 && !!match(log, /^[0-9]+$/) && (int(log, 10) & 1) == 1;
	const readiness = loggerReadiness(paths);
	const ipv4 = readiness.ipv4, ipv6 = readiness.ipv6;

	const blockers = [];
	// The worker passes null when it cannot obtain a bounded, stable status.
	// Only a completed scan can report that the WAN zone is missing.
	if (!config)
		push(blockers, 'wan_status_unavailable');
	else if (selection.zone == null)
		push(blockers, selection.error ?? 'no_wan_zone');
	if (pendingStop && selection.section) {
		const notice = pendingStop(selection.section, wanLog);
		if (notice)
			push(blockers, notice);
	}
	if (!ipv4)
		push(blockers, 'nf_log_ipv4_missing');
	if (!ipv6)
		push(blockers, 'nf_log_ipv6_missing');

	const legacyTables = hasContent(procText(paths.ipv4Tables, TABLE_BYTES)) ||
		hasContent(procText(paths.ipv6Tables, TABLE_BYTES));

	return {
		wan_zone: selection.zone,
		wan_zone_candidates: selection.candidates,
		wan_log: wanLog,
		wan_log_limit: legacyValue(selection.section?.log_limit) || null,
		nf_log_ipv4: ipv4,
		nf_log_ipv6: ipv6,
		ready: selection.zone != null && wanLog && ipv4 && ipv6,
		weak_device: weakDevice(paths),
		blockers,
		warnings: legacyTables ? ['legacy_iptables_detected'] : []
	};
};
