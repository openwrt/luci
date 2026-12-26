// SPDX-License-Identifier: Apache-2.0
import { MAX_BYTES, read_poll_bytes, select_rows } from './poll-rows.uc';
import { createSummary } from './summary.uc';
import { createClassifier } from './classifier.uc';

export function readJson(stream) {
	const raw = read_poll_bytes(stream);
	if (raw !== null && index(raw, chr(0)) < 0) {
		try { return json(raw); } catch (e) {}
	}
	return null;
};

// Keep the shipped rpcd merger's exact delimiters. Use the ucode JSON
// encoder for each string or scalar, including quotes inside messages.
function compactJson(value) {
	if (type(value) == 'array')
		return '[' + join(',', map(value, compactJson)) + ']';
	// logd_rows rebuilds complete rows in this order. Keep the generic
	// encoder for partial rows, summary entries and the outer reply.
	if (type(value) == 'object' && length(value) == 5 && 'msg' in value &&
	    'id' in value && 'priority' in value && 'source' in value && 'time' in value)
		return sprintf('{"msg":%J,"id":%J,"priority":%J,"source":%J,"time":%J}',
			value.msg, value.id, value.priority, value.source, value.time);
	if (type(value) == 'object')
		return '{' + join(',', map(keys(value), (key) => sprintf('%J:', key) + compactJson(value[key]))) + '}';
	return sprintf('%J', value);
}

export function filterLogs(stream, lines, spec, summaryMode, maxMessageBytes) {
	const summary = summaryMode == '1' ? createSummary() : null;
	const batch = select_rows(readJson(stream), lines, createClassifier(spec, summary?.add), maxMessageBytes);
	if (batch === null)
		return null;
	const reply = { log: batch.log, messages_received: batch.messages_received };
	if (summary && length(batch.log))
		reply.summary = summary.finish();
	const body = compactJson(reply);
	return length(body) <= MAX_BYTES ? body : null;
};
