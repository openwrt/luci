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

// Legacy file IDs carry an observed file generation and byte offset. Inode
// numbers are not chronological, so generation order comes from poll history.
function filePosition(row) {
	const m =
		typeof row.id === 'string' &&
		/^log:file:([0-9]+):([0-9]+):([0-9]+):(0|[1-9][0-9]*)$/.exec(row.id);
	return m
		? {
				generation: m[1] + ':' + m[2] + ':' + m[3] + ':' + (row._fileIncarnation || 0),
				offset: m[4]
			}
		: null;
}

function compareOffsets(a, b) {
	if (a.length !== b.length) return a.length - b.length;
	return a < b ? -1 : a > b ? 1 : 0;
}

/* A row can sort earlier by wall clock while arriving later. Retain its ingest
 * order across merges so capacity eviction does not lose the new event. */
const ingestOrder = new WeakMap();
let nextIngestOrder = 0;
const groupOrder = new WeakMap();
let nextGroupOrder = 0;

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
	const highWaterByGeneration = new Map();
	const existingKeys = new Set((entries || []).map(eventKey));
	let lastLogdOverlap = -1;
	let i;
	/* A wider oldest-first logd reply can reveal older rows before a retained
	 * overlap. Their first sighting is lookback, not a new append. A reply
	 * without overlap (ring replacement) remains eligible as current data. */
	for (i = 0; i < normalized.length; i++) {
		if (!filePosition(normalized[i]) && existingKeys.has(eventKey(normalized[i])))
			lastLogdOverlap = i;
	}
	if (entries) {
		for (i = 0; i < entries.length; i++) {
			orderOf(entries[i]);
			byId.set(eventKey(entries[i]), entries[i]);
			const position = filePosition(entries[i]);
			if (position) {
				const highWater = highWaterByGeneration.get(position.generation);
				if (highWater == null || compareOffsets(position.offset, highWater) > 0)
					highWaterByGeneration.set(position.generation, position.offset);
			}
		}
	}
	for (i = 0; i < normalized.length; i++) {
		const row = normalized[i];
		const key = eventKey(row);
		const previous = byId.get(key);
		const position = filePosition(row);
		const highWater = position && highWaterByGeneration.get(position.generation);
		const lowerLookback =
			!previous &&
			position &&
			highWater != null &&
			compareOffsets(position.offset, highWater) < 0;
		/* Previously observed lookback is lower priority: it can fill an
		 * unused slot, but cannot displace a retained row or current arrival. */
		if (
			!previous &&
			(row._previouslyObserved === true ||
				row._fileLookback === true ||
				lowerLookback ||
				(!position && i < lastLogdOverlap))
		) {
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
		if (position) {
			const seenHighWater = highWaterByGeneration.get(position.generation);
			if (seenHighWater == null || compareOffsets(position.offset, seenHighWater) > 0)
				highWaterByGeneration.set(position.generation, position.offset);
		}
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
	const retained = new Set(primary.concat(fill));
	const retainedRows = fill.concat(primary);
	const anchors = new Set(
		(entries || [])
			.filter(function (row) {
				return retained.has(byId.get(eventKey(row)));
			})
			.map(function (row) {
				return byId.get(eventKey(row));
			})
	);
	return orderRowsForDisplay(retainedRows, anchors, entries);
}

function orderRowsForDisplay(rows, anchors, previousEntries) {
	/* Keep old positions as anchors, plus the first row of each new file
	 * incarnation. Sort each incarnation once, then attach its other rows to
	 * neighboring anchors. This affects painting only, never eviction. */
	const fileGroups = new Map();
	rows.forEach(function (row) {
		const position = filePosition(row);
		if (!position) return;
		if (!fileGroups.has(position.generation)) fileGroups.set(position.generation, []);
		const group = fileGroups.get(position.generation);
		group.push({ row: row, offset: position.offset });
	});
	const before = new Map();
	const after = new Map();
	fileGroups.forEach(function (group) {
		if (
			!group.some(function (item) {
				return anchors.has(item.row);
			})
		)
			anchors.add(group[0].row);
		group.sort(function (a, b) {
			return compareOffsets(a.offset, b.offset);
		});
		let pending = [];
		let lastAnchor = null;
		group.forEach(function (item) {
			if (anchors.has(item.row)) {
				if (pending.length) before.set(item.row, pending);
				pending = [];
				lastAnchor = item.row;
			} else pending.push(item.row);
		});
		if (pending.length) after.set(lastAnchor, pending);
	});
	const arranged = [];
	rows.forEach(function (row) {
		if (filePosition(row) && !anchors.has(row)) return;
		if (before.has(row)) arranged.push.apply(arranged, before.get(row));
		arranged.push(row);
		if (after.has(row)) arranged.push.apply(arranged, after.get(row));
	});
	const groups = new Map();
	/* Keep a source group's first-observed tie order while any of its rows
	 * survive. Otherwise dropping its first row can reorder every same-time
	 * row of that group on the next poll. */
	(previousEntries || []).forEach(function (row) {
		const position = filePosition(row);
		const key = position ? 'file:' + position.generation : 'logd';
		const rank = groupOrder.get(row);
		if (rank != null) groups.set(key, rank);
	});
	(previousEntries || []).forEach(function (row) {
		const position = filePosition(row);
		const key = position ? 'file:' + position.generation : 'logd';
		if (!groups.has(key)) groups.set(key, nextGroupOrder++);
		groupOrder.set(row, groups.get(key));
	});
	const merged = arranged.map(function (row) {
		const position = filePosition(row);
		const group = position ? 'file:' + position.generation : 'logd';
		if (!groups.has(group)) groups.set(group, nextGroupOrder++);
		groupOrder.set(row, groups.get(group));
		return { row: row, position: position, group: groups.get(group) };
	});
	merged.sort(function (a, b) {
		const ta = a.row._pollTimeMs ?? (a.row.timestamp || 0) * 1000;
		const tb = b.row._pollTimeMs ?? (b.row.timestamp || 0) * 1000;
		if (ta !== tb) return ta - tb;
		if (a.group !== b.group) return a.group - b.group;
		if (a.position) return compareOffsets(a.position.offset, b.position.offset);
		return (a.row.log_id || 0) - (b.row.log_id || 0);
	});
	return merged.map(function (entry) {
		return entry.row;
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
