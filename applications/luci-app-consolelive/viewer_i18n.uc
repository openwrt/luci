// Extract confirmed, singular PO entries used by the standalone viewer.
// The feed build uses po/ and the standalone build uses locales/.
import { glob, readfile, writefile, basename, dirname } from 'fs';

function entries(po, labels) {
	let result = {};
	for (let block in split(po, /\n[ \t\r]*\n/)) {
		let item = {}, key = null, skip = false;
		for (let line in split(block, '\n')) {
			if (match(line, /^(msgctxt |msgid_plural |#,.*fuzzy)/)) {
				skip = true;
				break;
			}
			let field = match(line, /^(msgid|msgstr) (.*)$/);
			if (field) {
				key = field[1];
				item[key] = '';
				line = field[2];
			}
			if (key && substr(line, 0, 1) == '"')
				item[key] += json(line);
		}
		if (!skip && item.msgid && labels[item.msgid] && item.msgstr)
			result[item.msgid] = item.msgstr;
	}
	return result;
}

let source = readfile(ARGV[1]);
let parts = split(source, 'const catalogs = {};');
assert(length(parts) == 2, 'Missing or duplicate display catalog marker');
let labels = {}, catalogs = [];
for (let key in match(source, /_\('([^'\\]+)'\)/g))
	labels[key[1]] = true;

for (let path in sort(glob(ARGV[0] + '/*/consolelive.po'))) {
	let language = lc(replace(basename(dirname(path)), '_', '-'));
	let messages = entries(readfile(path), labels);
	let pairs = [];
	for (let key, value in messages)
		push(pairs, sprintf('%J:%J', key, value));
	if (length(pairs))
		push(catalogs, sprintf('%J:{%s}', language, join(',', pairs)));
}
let output = parts[0] + 'const catalogs = {' + join(',', catalogs) + '};' + parts[1];
assert(writefile(ARGV[1], output) == length(output), 'Cannot write display translations');
