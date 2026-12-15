// ESLint support for LuCI's 'require <class> [as <name>]' directives.
//
// LuCI evaluates a view or class file in strict mode, wrapped in a function
//   (function(window, document, L, <name>, ...) { <source> })
// whose parameters are the classes named by the string directives at the
// top of the file (see compileClass() in luci-base's luci.js). ESLint can't
// know about those names, so this processor reads the directives the same
// way luci.js does and lints the source inside the same wrapper. The wrapper
// opens on the first line, so messages and fixes on that line are shifted
// back by its length; nothing else moves.

const requirematch = /^require[ \t]+(\S+)(?:[ \t]+as[ \t]+([a-zA-Z_]\S*))?$/;
const strictmatch = /^use[ \t]+strict$/;

// The names a file gets from its require directives, using the same scanner
// as luci.js: skip comments, look at quoted strings only until the first one
// that is neither a require nor a "use strict" directive.
export function requiredNames(source) {
	const names = [];

	for (let i = 0, off = -1, prev = -1, quote = -1, comment = -1, esc = false; i < source.length; i++) {
		const chr = source.charCodeAt(i);

		if (esc) {
			esc = false;
		}
		else if (comment != -1) {
			if ((comment == 47 && chr == 10) || (comment == 42 && prev == 42 && chr == 47))
				comment = -1;
		}
		else if ((chr == 42 || chr == 47) && prev == 47) {
			comment = chr;
		}
		else if (chr == 92) {
			esc = true;
		}
		else if (chr == quote) {
			const s = source.substring(off, i), m = requirematch.exec(s);

			if (m)
				names.push(m[2] || m[1].replace(/[^a-zA-Z0-9_]/g, '_'));
			else if (!strictmatch.exec(s))
				break;

			off = -1;
			quote = -1;
		}
		else if (quote == -1 && (chr == 34 || chr == 39)) {
			off = i + 1;
			quote = chr;
		}

		prev = chr;
	}

	return names;
}

// The length of the wrapper prefix per linted file, for postprocess().
const prefixes = new Map();

export default {
	meta: { name: 'eslint-plugin-luci' },
	processors: {
		require: {
			meta: { name: 'luci/require' },
			supportsAutofix: true,
			preprocess(text, filename) {
				const names = requiredNames(text);

				if (!names.length) {
					prefixes.delete(filename);
					return [text];
				}

				const prefix = `'use strict'; (function(window, document, L, ${names.join(', ')}) {`;

				prefixes.set(filename, prefix.length);

				return [`${prefix}${text} })`];
			},
			postprocess(messages, filename) {
				const shift = prefixes.get(filename) || 0;

				prefixes.delete(filename);

				if (!shift)
					return messages.flat();

				const unshift = fix => fix && { ...fix, range: [fix.range[0] - shift, fix.range[1] - shift] };
				const inWrapper = m => m.line == 1 && m.column <= shift;

				// Drop rule messages about the wrapper, but keep parse errors
				// there (e.g. a duplicate name, which luci.js fails on too).
				return messages.flat().filter(m => m.fatal || !inWrapper(m)).map(m => inWrapper(m) ? {
					...m, column: 1, endLine: undefined, endColumn: undefined,
				} : {
					...m,
					column: m.line == 1 ? m.column - shift : m.column,
					endColumn: (m.endLine == 1 && m.endColumn) ? m.endColumn - shift : m.endColumn,
					fix: unshift(m.fix),
					suggestions: m.suggestions?.map(s => ({ ...s, fix: unshift(s.fix) })),
				});
			},
		},
	},
};
