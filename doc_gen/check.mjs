// Checks the pages that "npm run doc" generated. jsdoc also succeeds when the
// theme ignores an option, so look at the result: the main pages have to exist
// and every local link has to lead to a file.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// .github/workflows/jsdoc.yml publishes the docs folder at this address
const root = 'docs';
const site = new URL('https://openwrt.github.io/luci/');

// other sites link to these pages
const pages = [
	'jsapi/',
	'jsapi/luci/form',
	'jsapi/luci/fs',
	'jsapi/luci/network',
	'jsapi/luci/rpc',
	'jsapi/luci/ui',
	'jsapi/luci/view',
	'jsapi/tutorials/jsonrpchowto',
	'jsapi/tutorials/modules',
	'jsapi/tutorials/themeshowto',
];

// GitHub Pages serves foo, foo.html or foo/index.html for foo
function isPublished(url) {
	if (!url.pathname.startsWith(site.pathname))
		return false;

	const file = join(root, decodeURIComponent(url.pathname.slice(site.pathname.length)));

	return [ file, `${file}.html`, join(file, 'index.html') ].some((f) => statSync(f, { throwIfNoEntry: false })?.isFile());
}

const missing = pages.filter((page) => !isPublished(new URL(page, site)));
const broken = new Map();
const files = existsSync(root) ? readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.html')) : [];
let links = 0;

for (const file of files) {
	const html = readFileSync(join(root, file), 'utf8');
	const page = new URL(file.replace(/index\.html$/, ''), site);

	for (const [ , link ] of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
		const url = new URL(link.replaceAll('&amp;', '&'), page);

		if (url.origin !== site.origin)
			continue;

		links++;

		if (!isPublished(url))
			broken.set(link, [ ...(broken.get(link) ?? []), file ]);
	}
}

console.log(`${files.length} pages, ${links} local links`);

for (const page of missing)
	console.error(`missing page: ${page}`);

for (const [ link, from ] of broken)
	console.error(`broken link: ${link} (${from.length} pages, for example ${from[0]})`);

process.exitCode = (missing.length || broken.size) ? 1 : 0;
