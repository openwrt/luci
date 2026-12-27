// SPDX-License-Identifier: Apache-2.0
'use strict';
import { listText, zoneSections } from './wan-policy.uc';

// Each transaction has exclusive use of the writer savedir. The observer
// loads committed configuration and checks the operator's default savedir.
import { lstat, mkdir, readfile } from 'fs';
import { cursor } from 'uci';

function privateDirectory(dir, uid, mode) {
	const info = lstat(dir);
	assert(info?.type == 'directory' && info.uid === uid && !(info.mode & mode), 'unexpected UCI directory');
}

// The owner counts operator staging against the same input budget as
// the committed file. The feed and standalone restore have no such limit.
export function inputFits(uci, file) {
	if (!uci.inputLimit)
		return true;
	const base = file ?? lstat(uci.config + '/firewall');
	const delta = lstat(uci.observer + '/firewall');
	return base?.type === 'file' && (!delta || delta.type === 'file') &&
	       base.size + (delta?.size ?? 0) <= uci.inputLimit;
};

function validatePaths(uci, observeOnly) {
	const config = uci.config, observer = uci.observer, overrides = uci.overrides;
	const writer = uci.writer, uid = uci.uid, fixture = uci.fixture;
	for (let dir in [config, observer, overrides])
		privateDirectory(dir, uid, fixture ? 077 : 022);
	if (!observeOnly)
		privateDirectory(writer, uid, 077);
	// A configured override must go through the existing shell path.
	assert(!lstat(overrides + '/firewall'), 'unexpected firewall override');
	// A private cursor can still inherit the CLI delta directory.
	if (fixture)
		assert(!lstat('/tmp/.uci/firewall') && !lstat('/var/run/uci/firewall'), 'unexpected default UCI state');
	const file = lstat(config + '/firewall');
	assert(file?.type == 'file' && file.nlink == 1 && file.uid === uid && file.size > 0 &&
	       (!fixture || file.size <= 4096) && inputFits(uci, file), 'unexpected firewall configuration');
	for (let dir in observeOnly ? [observer] : [observer, writer]) {
		const delta = lstat(dir + '/firewall');
		assert(!delta || (delta.type == 'file' && delta.uid === uid && delta.nlink == 1), 'unexpected delta path');
	}
	return file;
}

export function fixtureUci(dir, observeOnly) {
	assert(type(dir) == 'string' && match(dir, /^\/tmp\/fw1505\.[a-zA-Z0-9]{8}$/), 'expected generated fixture');
	const uid = lstat(dir)?.uid;
	privateDirectory(dir, uid, 077);
	const uci = {
		config: dir + '/config',
		overrides: dir + '/overrides',
		observer: dir + '/delta',
		writer: dir + '/writer',
		uid,
		fixture: true
	};
	validatePaths(uci, observeOnly);
	return uci;
};

export function checkFixture(dir) {
	fixtureUci(dir);
};

export function installedUci(observeOnly) {
	const uci = {
		config: '/etc/config',
		overrides: '/var/run/uci',
		observer: '/tmp/.uci',
		writer: '/var/run/fwlive/wan-writer',
		uid: 0
	};
	privateDirectory('/var/run/fwlive', uci.uid, 022);
	const dirs = [uci.observer, uci.overrides];
	if (!observeOnly)
		push(dirs, uci.writer);
	for (let dir in dirs)
		if (!lstat(dir))
			mkdir(dir, 0700);
	validatePaths(uci, observeOnly);
	return uci;
};

function load(uci, savedir, observeOnly) {
	validatePaths(uci, observeOnly);
	const ctx = cursor(uci.config, savedir, uci.overrides);
	assert(ctx && ctx.load('firewall'), 'cannot load firewall configuration');
	return ctx;
}

function pending(uci, ctx) {
	const changes = ctx.changes('firewall');
	// An unparsed delta must also block the request.
	return type(changes) != 'object' || length(keys(changes)) || lstat(uci.observer + '/firewall')?.size;
}

// Match the CLI representation used by the shell's six-line marker.
// Keep a missing binding empty even when selection uses a fallback.
function field(value) {
	if (value === null)
		return '';
	if (type(value) == 'array')
		value = listText(value);
	if (type(value) != 'string' || index(value, chr(0)) >= 0 || match(value, /[\r\n]/))
		return null;
	return value;
}

function selectFromZones(all) {
	if (type(all) != 'object')
		return null;
	let wan, binding;
	const names = [];
	for (let key in keys(all)) {
		const zone = all[key];
		if (zone['.type'] !== 'zone')
			continue;
		if (zone['.name'] !== key || !match(key, /^[a-zA-Z0-9_]+$/) ||
		    type(zone['.index']) != 'int' || type(zone['.anonymous']) != 'bool')
			return null;
		const anonymous = zone['.anonymous'];
		const name = zone.name ?? (anonymous ? '' : key);
		const network = field(zone.network);
		if (type(name) != 'string' || field(name) === null || network === null)
			return null;
		push(names, name);
		// Precedence follows config order, including an earlier renamed
		// zone on wan6 ahead of a later literal wan. Ignore non-zone rows.
		const effective = network || name;
		if (name !== 'wan' && index(' ' + effective + ' ', ' wan ') < 0 &&
		    index(' ' + effective + ' ', ' wan6 ') < 0)
			continue;
		if (!wan || zone['.index'] < wan['.index']) {
			wan = zone;
			binding = { name, network, device: field(zone.device), section: anonymous ? '-' : key };
		}
	}
	if (!wan || !length(binding.name) || binding.device === null ||
	    length(filter(names, (name) => name === binding.name)) != 1)
		return null;
	const raw = exists(wan, 'log') ? wan.log : '';
	if (exists(wan, 'log') && (type(raw) != 'string' || !match(raw, /^[0-9]{1,10}$/)))
		return null;
	// Keep ordinal, generated ID and all non-log fields in the in-flight
	// snapshot. Only the stable binding belongs in a persistent marker.
	delete wan.log;
	return { id: wan['.name'], raw, binding, identity: sprintf('%J', wan) };
}

function selectZone(ctx) {
	return selectFromZones(zoneSections(ctx));
}

function sameBinding(a, b) {
	return a.name === b.name && a.network === b.network &&
	       a.device === b.device && a.section === b.section;
}

// A saved identity includes the ordinal and unrelated options. Reuse the
// selector's normalization so neither alone counts as a WAN replacement.
export function differentBinding(identity, binding) {
	const zone = json(identity);
	if (type(zone) !== 'object' || type(zone['.name']) !== 'string')
		return false;
	const zones = {};
	zones[zone['.name']] = zone;
	const saved = selectFromZones(zones);
	return saved && saved.identity === identity && !sameBinding(saved.binding, binding);
};

function matches(ctx, identity, raw) {
	const zone = selectZone(ctx);
	return zone && zone.identity === identity && zone.raw === raw;
}

export function decimal(raw) {
	return raw === '' ? 0 : int(raw, 10);
};

export function toggleTarget(previous, enable) {
	const value = decimal(previous);
	if (!!(value & 1) === enable)
		return previous;
	if (enable)
		return '' + (value | 1);
	return value == 1 ? '' : '' + (value & ~1);
};

function configBytes(uci) {
	const file = validatePaths(uci);
	const raw = readfile(uci.config + '/firewall', file.size + 1);
	assert(type(raw) == 'string' && length(raw) === file.size && index(raw, chr(0)) < 0, 'unexpected firewall data');
	return raw;
}

function ownedDelta(uci, staged, id, target) {
	const remove = target === '';
	const delta = remove ? ['remove', id, 'log'] : ['set', id, 'log', target];
	const bytes = remove ? sprintf('-firewall.%s.log\n', id) : sprintf("firewall.%s.log='%s'\n", id, target);
	return sprintf('%J', staged.changes('firewall')) === sprintf('%J', { firewall: [delta] }) &&
	       readfile(uci.writer + '/firewall', length(bytes) + 1) === bytes;
}

function selectedZone(observer, expected) {
	const zone = selectZone(observer);
	if (!zone)
		return { error: 'unsupported_fixture' };
	if (expected?.id != null && (zone.id !== expected.id || !sameBinding(zone.binding, expected)))
		return { error: 'wan_zone_identity_changed' };
	if (expected?.identity != null && zone.identity !== expected.identity)
		return { error: 'wan_zone_identity_changed' };
	return zone;
}

// Capture only. The effective staged view identifies the requested zone,
// but must never authorize a write or recovery of a private delta.
export function stagedSelection(uci, expected) {
	return selectedZone(load(uci, uci.observer, true), expected);
};

// Reporting only. Resolve the public selector again in the effective UCI
// view. An unrelated option edit can change the full operation identity,
// which is still required for every mutation, rollback and cleanup.
export function selectedBindingEnabled(uci, selector, binding) {
	const observer = load(uci, uci.observer, true);
	const zone = selectZone(observer);
	if (!zone || !selector || !(decimal(zone.raw) & 1))
		return false;
	const selected = observer.get_all('firewall', selector);
	return selected && selected['.name'] === zone.id && sameBinding(zone.binding, binding);
};

export function observeUci(uci, expected) {
	const observer = load(uci, uci.observer, true);
	if (pending(uci, observer))
		return { error: 'firewall_changes_pending' };
	return selectedZone(observer, expected);
};

// No cursor escapes this synchronous transaction. Lifecycle callers re-read
// committed UCI under the lock after an unlocked reload.
export function inspectUci(uci, recovery, expected) {
	const zone = observeUci(uci, expected);
	if (zone.error)
		return zone;
	const original = configBytes(uci);
	let writer = load(uci, uci.writer);
	const initial = writer.changes('firewall');
	if (lstat(uci.writer + '/firewall')?.size || type(initial) != 'object' || length(keys(initial))) {
		// Only the transaction owner supplies an intent from the current
		// generation while holding the lock.
		if (!recovery || recovery.identity !== zone.identity || recovery.previous === recovery.target ||
		    (zone.raw !== recovery.previous && zone.raw !== recovery.target) ||
		    !ownedDelta(uci, writer, zone.id, recovery.target))
			return { error: 'writer_not_empty' };
		assert(writer.revert('firewall') && !lstat(uci.writer + '/firewall')?.size, 'discard failed');
		writer = load(uci, uci.writer);
	}
	if (!matches(writer, zone.identity, zone.raw))
		return { error: 'wan_zone_identity_changed' };
	return { previous: zone.raw, identity: zone.identity, binding: zone.binding, id: zone.id, original, writer };
};

function stage(uci, view, target, hooks) {
	const previous = view.previous, original = view.original, writer = view.writer;
	assert(type(target) == 'string' && (target === '' || match(target, /^[0-9]{1,10}$/)) &&
	       (decimal(target) & ~1) == (decimal(previous) & ~1), 'invalid mask transition');
	if (target === previous)
		return { changed: false };

	const remove = target === '', id = view.id;
	const ok = remove ? writer.delete('firewall', id, 'log') : writer.set('firewall', id, 'log', target);
	assert(ok && writer.save('firewall'), 'stage failed');
	if (hooks?.afterStage)
		hooks.afterStage();

	// Check the actual saved delta, not the writer's cached view. Never
	// revert or commit an ambiguous delta, even in the private savedir.
	const staged = load(uci, uci.writer);
	if (!ownedDelta(uci, staged, id, target))
		return { error: 'unexpected_writer_delta' };

	const fresh = load(uci, uci.observer);
	let error;
	if (pending(uci, fresh))
		error = 'firewall_changes_pending';
	else if ((hooks?.stillCurrent && !hooks.stillCurrent()) ||
	         !matches(fresh, view.identity, previous) || !matches(staged, view.identity, target) || configBytes(uci) !== original)
		error = 'wan_zone_identity_changed';
	if (error) {
		// Package-wide revert is confined to our exclusive scratch savedir.
		assert(staged.revert('firewall') && !lstat(uci.writer + '/firewall')?.size, 'discard failed');
		return { error };
	}

	// Libuci cannot make the last check and commit an atomic comparison.
	assert(staged.commit('firewall'), 'commit failed');
	if (hooks?.afterCommit)
		hooks.afterCommit();
	try {
		const verified = load(uci, uci.observer);
		if (!pending(uci, verified) && matches(verified, view.identity, target) && !lstat(uci.writer + '/firewall')?.size)
			return { changed: true };
	} catch (e) {
		// A failed read-back still follows a successful commit.
	}
	return { error: 'commit_unverified' };
}

// afterStage is a synchronous test callback. It receives no cursor or path.
export function toggleFixture(dir, enable, afterStage) {
	const uci = fixtureUci(dir);
	assert(type(enable) == 'bool', 'expected boolean toggle');
	const view = inspectUci(uci);
	if (view.error)
		return view;
	return stage(uci, view, toggleTarget(view.previous, enable), { afterStage });
};

export function snapshotMatches(uci, view) {
	return configBytes(uci) === view.original;
};

// Restore and rollback need the exact old spelling, including absence.
export function writeUci(uci, expected, target, identity, hooks, forecastInput) {
	const view = inspectUci(uci);
	if (view.error)
		return view;
	if (forecastInput !== null && view.original !== forecastInput)
		return { error: 'firewall_commit_raced' };
	if (view.previous !== expected || view.identity !== identity)
		return { error: 'wan_zone_identity_changed' };
	return stage(uci, view, target, hooks);
};

export function inspectFixture(dir) {
	return inspectUci(fixtureUci(dir));
};
