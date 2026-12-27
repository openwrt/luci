// SPDX-License-Identifier: Apache-2.0

const maxLines = 2000;
const defaultLines = 50;

// The stock parser selects the first array item or the object member 1.
// jshn represents booleans as digits and passes strings through a shell
// command substitution, which drops trailing newlines.
return function(addresses) {
	const shape = type(addresses);
	const first = shape == 'array' ? addresses[0] : shape == 'object' ? addresses['1'] : null;
	switch (type(first)) {
	case 'int':
		return first > 0 ? min(first, maxLines) : defaultLines;
	case 'bool':
		return first ? 1 : defaultLines;
	case 'string':
		const nul = index(first, chr(0));
		const value = replace(nul < 0 ? first : substr(first, 0, nul), /\n+$/, '');
		if (!match(value, /^[0-9]+$/))
			return defaultLines;
		const digits = replace(value, /^0+/, '');
		if (!length(digits))
			return defaultLines;
		return length(digits) > 4 ? maxLines : min(int(digits, 10), maxLines);
	default:
		return defaultLines;
	}
};
