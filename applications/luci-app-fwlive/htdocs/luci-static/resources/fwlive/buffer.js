'use strict';
/* SPDX-License-Identifier: Apache-2.0 */
/* Copyright 2025-2026 Lucas Albers <lucas.b.albers@gmail.com> */
'require baseclass';

/**
 * Ring-buffer helpers for luci-app-fwlive poll ingest.
 * LuCI modules must return baseclass.extend(...) — plain objects fail Class.isSubclass.
 *
 * While paused, ingest grows up to fetchLinesMax. Live mode caps at rowLimit.
 * On resume, merge (do not replace) so pause-accumulated rows survive the first
 * live poll. In live mode, an empty normalized poll preserves the current rows:
 * the buffer cannot tell inactivity from a cleared server log. The view reports
 * how long ago it last received a non-empty batch after its stale threshold.
 * A repeated non-empty window resets that receipt clock even if all events are
 * old; the hint measures received batches, not the age of the last new event.
 */

function ingestCap(paused, rowLimit, fetchLinesMax) {
	return paused ? fetchLinesMax : rowLimit;
}

function eventKey(row) {
	/* Normalized poll rows carry a private time/message key; sparse callers keep ID behavior. */
	if (row && row._clearKey != null) return String(row._clearKey);
	return row && row.id != null ? String(row.id) : '';
}

/* A row can sort earlier by wall clock while arriving later. Retain its ingest
 * order across merges so capacity eviction does not lose the new event. */
const ingestOrder = new WeakMap();
let nextIngestOrder = 0;

function orderOf(row) {
	if (!ingestOrder.has(row)) ingestOrder.set(row, nextIngestOrder++);
	return ingestOrder.get(row);
}

function newestByIngest(rows, cap) {
	return rows
		.slice()
		.sort(function (a, b) {
			return orderOf(a) - orderOf(b);
		})
		.slice(-cap);
}

function mergeById(entries, normalized, cap) {
	if (!normalized || !normalized.length) {
		if (!entries || !entries.length) return [];
		/* Initialize priority for rows supplied by callers outside this module. */
		entries.forEach(orderOf);
		const retained = new Set(newestByIngest(entries, cap));
		return entries.filter(function (row) {
			return retained.has(row);
		});
	}

	const byId = new Map();
	const history = [];
	const historyKeys = new Set();
	const existingKeys = new Set((entries || []).map(eventKey));
	let lastLogdOverlap = -1;
	let i;
	/* A wider oldest-first logd reply can reveal older rows before a retained
	 * overlap. Their first sighting is lookback, not a new append. A reply
	 * without overlap (ring replacement) remains eligible as current data. */
	for (i = 0; i < normalized.length; i++) {
		if (existingKeys.has(eventKey(normalized[i])))
			lastLogdOverlap = i;
	}
	if (entries) {
		for (i = 0; i < entries.length; i++) {
			orderOf(entries[i]);
			byId.set(eventKey(entries[i]), entries[i]);
		}
	}
	for (i = 0; i < normalized.length; i++) {
		const row = normalized[i];
		const key = eventKey(row);
		const previous = byId.get(key);
		/* Previously observed lookback is lower priority: it can fill an
		 * unused slot, but cannot displace a retained row or current arrival. */
		if (!previous && (row._previouslyObserved === true || i < lastLogdOverlap)) {
			if (!historyKeys.has(key)) {
				historyKeys.add(key);
				history.push(row);
			}
			continue;
		}
		if (previous) {
			ingestOrder.set(row, orderOf(previous));
		} else {
			orderOf(row);
		}
		byId.set(key, row);
	}

	/* Retention priority is independent of timestamp/display order. First keep
	 * the newest existing/current rows by first-seen order; lookback fills only
	 * capacity those rows leave unused. */
	const primary = newestByIngest(Array.from(byId.values()), cap);
	const historySlots = Math.max(0, cap - primary.length);
	const fill = historySlots ? history.slice(-historySlots) : [];
	fill.forEach(function (row, index) {
		/* Lookback is always first out when later arrivals need capacity. */
		ingestOrder.set(row, index - fill.length);
	});
	return fill.concat(primary).sort(function (a, b) {
		const ta = a._pollTimeMs ?? (a.timestamp || 0) * 1000;
		const tb = b._pollTimeMs ?? (b.timestamp || 0) * 1000;
		if (ta !== tb) return ta - tb;
		return (a.log_id || 0) - (b.log_id || 0);
	});
}

/**
 * Apply a poll batch onto the current buffer.
 *
 * @param {object[]} entries - current buffer (oldest-first)
 * @param {object[]} normalized - newly polled rows (oldest-first)
 * @param {{ paused: boolean, resumeMerge: boolean, rowLimit: number, fetchLinesMax: number }} opts
 * @returns {object[]} next buffer
 */
function applyFetchedEntries(entries, normalized, opts) {
	const paused = !!(opts && opts.paused);
	const resumeMerge = !!(opts && opts.resumeMerge);
	const rowLimit = (opts && opts.rowLimit) || 0;
	const fetchLinesMax = (opts && opts.fetchLinesMax) || rowLimit;
	const cap = ingestCap(paused, rowLimit, fetchLinesMax);
	const merge = paused || resumeMerge;

	let next;
	if (merge) next = mergeById(entries, normalized, cap);
	else if (!normalized || !normalized.length)
		next = entries && entries.length ? entries.slice(-cap) : [];
	else next = normalized.slice(-cap);

	if (!paused && next.length > rowLimit) next = next.slice(-rowLimit);

	return next;
}

return baseclass.extend({
	ingestCap: ingestCap,
	mergeById: mergeById,
	applyFetchedEntries: applyFetchedEntries
});
