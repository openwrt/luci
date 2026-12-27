// SPDX-License-Identifier: Apache-2.0

export const MAX_LINES = 2000;
export const MAX_BYTES = 4 * 1024 * 1024;

// Internal classifier input only. All native logd fields are scalars. Rebuild
// each object so arbitrary nested "msg" keys cannot be seen by the AWK scanner.
export function logd_rows(reply, lines, maxMessageBytes) {
	maxMessageBytes = maxMessageBytes ?? MAX_BYTES;
	if (type(lines) != 'int' || lines < 1 || lines > MAX_LINES ||
	    type(reply) != 'object' || type(reply.log) != 'array' ||
	    length(reply.log) > lines)
		return null;

	const fields = ['id', 'priority', 'source', 'time'];
	const rows = [];
	for (let entry in reply.log) {
		if (type(entry) != 'object' || type(entry.msg) != 'string' ||
		    length(entry.msg) > maxMessageBytes || index(entry.msg, chr(0)) >= 0)
			return null;

		const row = { msg: entry.msg };
		for (let key in fields) {
			if (!(key in entry))
				continue;
			const value = entry[key];
			if (type(value) != 'int' || value < 0 ||
			    (key != 'time' && value > 0xffffffff))
				return null;
			row[key] = value;
		}
		push(rows, row);
	}

	return rows;
};

// Preserve received order. Validate every row before invoking the classifier.
export function select_rows(reply, lines, matches, maxMessageBytes) {
	const rows = logd_rows(reply, lines, maxMessageBytes);
	if (rows === null)
		return null;
	return {
		messages_received: length(rows),
		log: filter(rows, (row) => matches(row.msg))
	};
};

// Read one byte beyond the budget to distinguish exact-cap input from a
// stream with more data. Never parse or retain an over-limit response.
export function read_poll_bytes(stream, limit) {
	limit = limit ?? MAX_BYTES;
	if (type(limit) != 'int' || limit < 1 || limit > MAX_BYTES)
		return null;
	const chunks = [];
	let bytes = 0;
	try {
		while (true) {
			const part = stream.read(min(4096, limit - bytes + 1));
			if (part === '')
				return join('', chunks);
			if (type(part) != 'string' || length(part) > limit - bytes)
				return null;
			bytes += length(part);
			push(chunks, part);
		}
	} catch (e) {
		return null;
	}
};
