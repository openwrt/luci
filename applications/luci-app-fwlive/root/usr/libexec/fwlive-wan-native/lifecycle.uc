// SPDX-License-Identifier: Apache-2.0
'use strict';

// WAN logging transaction shared by installed actions and host fixtures.
import { inputFits, fixtureUci, installedUci, stagedSelection, selectedBindingEnabled, differentBinding, observeUci, inspectUci, decimal, toggleTarget, writeUci, snapshotMatches } from './direct.uc';
import { fixtureState, installedState, withLock, readGeneration, bumpGeneration, hasBaseline, readBaseline, saveBaseline, dropBaseline } from './state.uc';
import { legacyMarkers, foreignBaseline, retainedUnchanged, readReloadIntent, saveReloadIntent, clearReloadIntent } from './state.uc';
import { forecast } from './wan-policy.uc';

function begin(uci, state, action, hooks, expected) {
	if (action == 'restore' && !hasBaseline(state))
		return { changed: false };

	const retained = expected?.legacy ?? expected?.foreign;
	const savedIntent = readReloadIntent(state);
	const generationNow = readGeneration(state);
	const pendingReload = savedIntent?.generation === generationNow ? savedIntent : null;
	const nativeStop = forecast && expected?.identity != null && action === 'disable' && savedIntent?.action === 'disable';
	if (nativeStop && savedIntent.generation > generationNow)
		return { error: 'rollback_tracking_failed' };
	// Only an interrupted stop on this same replacement WAN can be retried.
	// An older plan is evidence for a fresh reload, never for discarding staging.
	if (retained && (action !== 'disable' || (savedIntent &&
	    (retained.old || savedIntent.generation > generationNow || savedIntent.action !== 'disable' ||
	     savedIntent.identity !== expected.identity || savedIntent.baseline !== null))))
		return { error: 'rollback_tracking_failed' };
	const view = inspectUci(uci, pendingReload, expected);
	if (view.error)
		return view;
	const previous = view.previous, identity = view.identity, binding = view.binding;
	// A retained marker belongs to a different or unknown WAN. A conflicting V2 still
	// requests a reload on an already-off retry, but must never be retired.
	let baseline = retained ? null : readBaseline(state, binding);
	if (action == 'restore' && baseline === null)
		return { error: 'restore_raced' };
	const off = toggleTarget(previous, false);
	const target = action == 'enable' ? toggleTarget(previous, true) :
	               (action == 'restore' && previous !== off ? baseline : off);
	const changed = previous !== target;
	let forecastInput;
	if (forecast && changed && (action === 'enable' || action === 'disable')) {
		const count = forecast(view, target);
		if (!snapshotMatches(uci, view))
			return { error: 'firewall_commit_raced' };
		if (count > uci.inputLimit)
			return { error: 'forecast_limit' };
		forecastInput = view.original;
	}
	// Restore never replays old operator bits. Explicit Disable intentionally
	// clears just bit zero even when an operator has changed the other bits.
	if (action == 'restore' && decimal(off) != decimal(baseline))
		return { error: 'baseline_value_mismatch' };
	if (action == 'enable' && changed && baseline !== null && decimal(baseline) != decimal(off))
		return { error: 'baseline_value_mismatch' };

	let reload = changed || (action != 'enable' && (baseline !== null || !!retained?.v2));
	const sameIntent = savedIntent && identity === savedIntent.identity && baseline === savedIntent.baseline;
	const committedTarget = sameIntent && decimal(previous) == decimal(savedIntent.target);
	const markerlessStop = nativeStop && !retained && baseline === null && savedIntent.baseline === null;
	if (pendingReload || (retained && savedIntent) || markerlessStop) {
		// Publication precedes commit. Either value can be the committed
		// state at interruption, including after a failed reload rollback.
		const compatible = sameIntent && (committedTarget || decimal(previous) == decimal(savedIntent.previous));
		if (!compatible && action === savedIntent.action) {
			// With no marker, a verified new WAN that is on can be stopped
			// independently. Keep even an older intent until atomic publication.
			if (!markerlessStop || !changed || !differentBinding(savedIntent.identity, binding))
				return { error: 'wan_zone_identity_changed' };
		}
		reload = reload || compatible;
	} else if (savedIntent) {
		// A retry can exit after bumping generation and before replacing intent.
		// Reload the verified target with a fresh plan, without claiming old UCI staging.
		if (committedTarget)
			reload = true;
		else
			clearReloadIntent(state, savedIntent.generation);
	}

	if (retained && !retainedUnchanged(state, retained))
		return { error: 'rollback_tracking_failed' };

	// Even a restore retry without a UCI write supersedes older intent.
	const generation = bumpGeneration(state);
	if (action == 'enable' && baseline === null) {
		saveBaseline(state, off, binding);
		baseline = off;
	}
	if (!reload)
		return { changed: false };

	const plan = { action, changed, generation, previous, target, baseline, identity, binding, reload };
	if (retained) {
		plan.retained = retained;
		plan.selector = expected.selector;
		hooks = { ...(hooks ?? {}), stillCurrent: () => retainedUnchanged(state, retained, plan) };
	}
	saveReloadIntent(state, plan);
	if (changed) {
		const result = writeUci(uci, previous, target, identity, hooks, forecastInput);
		if (result.error === 'commit_unverified')
			return { ...plan, commitUnverified: true };
		if (result.error)
			return result;
	}
	return plan;
}

function stillOwned(uci, state, plan) {
	// A shell restore can retire the marker without changing generation.
	if (readGeneration(state) !== plan.generation)
		return false;
	if (plan.retained ? !retainedUnchanged(state, plan.retained, plan) : readBaseline(state, plan.binding) !== plan.baseline)
		return false;
	const view = inspectUci(uci);
	return !view.error && view.identity === plan.identity && view.previous === plan.target;
}

function compensate(uci, state, plan) {
	if (!stillOwned(uci, state, plan))
		return false;
	let forecastInput;
	if (forecast) {
		// An unrelated edit can expand the file during reload. Preserve
		// the existing intent if compensation no longer fits.
		const view = inspectUci(uci);
		if (view.error || view.identity !== plan.identity || view.previous !== plan.target ||
		    length(view.original) > 512 * 1024 || forecast(view, plan.previous) > 512 * 1024 ||
		    !snapshotMatches(uci, view))
			return false;
		forecastInput = view.original;
	}
	const generation = bumpGeneration(state);
	const rollback = { ...plan, generation, previous: plan.target, target: plan.previous };
	saveReloadIntent(state, rollback);
	const hooks = plan.retained ? { stillCurrent: () => retainedUnchanged(state, plan.retained, rollback) } : null;
	const reverted = writeUci(uci, plan.target, plan.previous, plan.identity, hooks, forecastInput);
	return reverted.changed === true;
}

function finish(uci, state, action, plan, succeeded, onRetry, retries) {
	if (!succeeded) {
		// A failed uninstall reload leaves the restored mask committed. The
		// marker is the retry record even when there is no more UCI work.
		// A reload-only retry did not change UCI and needs no compensation.
		if (action != 'restore' && !plan.changed)
			return { error: 'firewall_reload_failed', changed: false };
		let rolledBack = false;
		if (action != 'restore') {
			try {
				rolledBack = withLock(state, () => compensate(uci, state, plan), onRetry, retries) === true;
			} catch (e) {
				// A failed recovery must not turn a reload failure into success.
				rolledBack = false;
			}
		}
		return { error: 'firewall_reload_failed', rolledBack };
	}
	return withLock(state, function() {
		if (!stillOwned(uci, state, plan)) {
			// An already-off Disable still reloads for a retained V2.
			// Report a verified on-bit on the original WAN even when a newer
			// intent owns cleanup. A replacement zone proves no such race.
			if (action === 'disable' && !plan.changed && plan.retained?.v2 &&
			    selectedBindingEnabled(uci, plan.selector, plan.binding))
				return { error: 'firewall_commit_raced' };
			// A newer toggle owns its own baseline. An older uninstall
			// must not claim the marker has been retired.
			if (action == 'restore')
				return { error: 'restore_raced' };
			if (action == 'enable' || plan.baseline === null)
				return { changed: plan.changed };
			return { changed: plan.changed, retained: hasBaseline(state) };
		}
		clearReloadIntent(state, plan.generation);
		// If interrupted here, the existing baseline permits a repeated
		// restore to verify reload before trying to retire it again.
		if (action != 'enable' && plan.baseline !== null) {
			try {
				dropBaseline(state, plan.baseline, plan.binding);
			} catch (e) {
				return { error: 'baseline_cleanup_failed' };
			}
		}
		return { changed: plan.changed };
	}, onRetry, retries);
}

function transact(openUci, state, action, reload, onRetry, retries, hooks, expected) {
	assert(index(['enable', 'disable', 'restore'], action) >= 0, 'unknown action');
	const retained = expected?.legacy ?? expected?.foreign;
	const observeFirst = expected?.staged || !!retained;
	let uci = openUci(observeFirst);
	try {
		const plan = withLock(state, function() {
			// Preflight can precede contention. Recheck before reading UCI
			// or advancing even a no-op generation. Keep the action limit
			// local to admission and commit, not later rollback.
			const inputLimit = forecast && action !== 'restore' ? (action === 'disable' ? 512 : 256) * 1024 : null;
			let locked = inputLimit ? { ...uci, inputLimit } : uci;
			if (!inputFits(locked))
				return { error: 'forecast_limit' };
			if (observeFirst) {
				// Pending edits lose to lock failure but precede intent recovery.
				// If cleared while waiting, only the original WAN may proceed.
				const current = observeUci(locked, expected);
				if (current.error === 'firewall_changes_pending')
					return current;
				if (current.error)
					return { error: 'wan_zone_identity_changed' };
				if (retained) {
					if (!retainedUnchanged(state, retained))
						return { error: 'rollback_tracking_failed' };
					if (action === 'enable') {
						if (!(decimal(current.raw) & 1))
							return { error: retained.old ? 'legacy_baseline_present' : 'baseline_identity_mismatch' };
						// A compensated Disable still needs its generation for an explicit retry.
						if (readReloadIntent(state))
							return { error: 'rollback_tracking_failed' };
						bumpGeneration(state);
						return { changed: false };
					}
				}
				uci = openUci(false);
				locked = inputLimit ? { ...uci, inputLimit } : uci;
			}
			return begin(locked, state, action, hooks, expected);
		}, onRetry, retries);
		if (!plan.reload)
			return plan;
		// Never hold a UCI cursor or the transaction lock across reload.
		const succeeded = reload() === true;
		if (plan.commitUnverified) {
			// Reload the committed state, but do not roll back or retire a
			// baseline when another writer may own the current value.
			if (!succeeded)
				return { error: 'firewall_reload_failed', rolledBack: false };
			try {
				withLock(state, () => {
					if (readGeneration(state) === plan.generation &&
						    (!plan.retained || retainedUnchanged(state, plan.retained, plan)))
						clearReloadIntent(state, plan.generation);
				}, onRetry, retries);
			} catch (e) {
				// Leave an intent that could not be retired safely.
			}
			return { error: 'firewall_commit_raced' };
		}
		if (!succeeded || action == 'restore')
			return finish(uci, state, action, plan, succeeded, onRetry, retries);
		try {
			const result = finish(uci, state, action, plan, succeeded, onRetry, retries);
			return result.error ? { ...result, changed: plan.changed } : result;
		} catch (e) {
			return { error: 'rollback_tracking_failed', changed: plan.changed };
		}
	} catch (e) {
		return { error: 'state_failed' };
	}
};

export function transactWithState(dir, state, action, reload, onRetry, retries, afterStage, afterCommit, expected) {
	return transact((observeOnly) => fixtureUci(dir, observeOnly), state, action, reload, onRetry, retries,
		{ afterStage, afterCommit }, expected);
};

export function transactInstalled(action, reload, expected) {
	try {
		const state = installedState();
		return transact(installedUci, state, action, reload, null, 5, null, expected);
	} catch (e) {
		return { error: 'state_failed' };
	}
};

export function transactFixture(dir, action, reload, onRetry, retries, afterStage, afterCommit) {
	return transactWithState(dir, fixtureState(dir), action, reload, onRetry, retries, afterStage, afterCommit);
};

// The real transaction revalidates the paths and binding under the lock.
export function checkedIdentity(uci, state, expected, action) {
	// Only the in-process preflight can carry the marker snapshot. Keep
	// Restore and the separate --check ABI on the original refusal path.
	if (action === 'enable' || action === 'disable') {
		const legacy = legacyMarkers(state);
		if (legacy) {
			// A stored plan cannot prove which legacy files it observed.
			if (!retainedUnchanged(state, legacy))
				return null;
			expected.legacy = legacy;
		}
	}
	const marker = !expected?.legacy && hasBaseline(state);
	const zone = expected?.staged ? stagedSelection(uci, expected) : observeUci(uci, expected);
	if (zone.error)
		return null;
	if (marker && forecast && (action === 'enable' || action === 'disable')) {
		// The feed keeps its existing shell fallback. Restore still requires
		// the original binding, even on a native installation.
		const foreign = foreignBaseline(state, zone.binding);
		if (foreign)
			expected.foreign = foreign;
	} else if (marker && readBaseline(state, zone.binding) === null) {
		return null;
	}
	return zone.identity;
};

export function installedIdentity(expected, action) {
	try {
		const state = installedState();
		return checkedIdentity(installedUci(true), state, expected, action);
	} catch (e) {
		return null;
	}
};
