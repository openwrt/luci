'use strict';

/* global require, __dirname, process */
// Run with: sh applications/luci-app-package-manager/tests/run_tests.sh
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const root = join(__dirname, '..');
const source = readFileSync(join(root, 'htdocs/luci-static/resources/view/package-manager.js'), 'utf8');
let apk = true, modal, getScope, tableRows;
const calls = [];
const status = {
	children: [],
	replaceChildren() { this.children.length = 0; },
	appendChild(child) { this.children.push(child); }
};
const element = {
	value: '', firstElementChild: { style: {} }, firstChild: {},
	setAttribute() {}, removeAttribute() {}, classList: { contains: () => false }
};
const pager = { ...element, parentNode: { style: {} }, getAttribute: () => 100, querySelector: () => element };
element.parentNode = pager;
const ctx = vm.createContext({
	L: { hasViewPermission: () => true, hasSystemFeature: () => apk, toArray: v => v },
	rpc: { declare: () => () => Promise.resolve([]) },
	view: { extend() {} },
	fs: { exec_direct: (path, args) => { calls.push([path, ...args]); return Promise.resolve(''); } },
	ui: {
		showModal: (title, body) => { modal = body; }
	},
	document: {
		querySelector: selector => selector === '#apk-status' ? status : element,
		querySelectorAll: () => [pager],
		createTextNode: text => text
	},
	E: (tag, attrs, children) => ({
		tag, attrs, children,
		appendChild(child) {
			this.children = [...(this.children || []), child];
			this.firstChild = this.children[0];
		}
	}),
	_: s => s,
	cbi_update_table: (selector, rows) => { tableRows = rows; },
	capture: scope => { getScope = scope; },
	console
});

// Keep the view source intact, including its top-level return, as LuCI does.
const loadView = vm.compileFunction(`
	'use strict';
	capture(() => ({
		packages, updateApkStatus, verifyApkUpgrade, updateLists, downloadLists, handleInstall, handleRemove,
		rows(mode, pattern) {
			currentDisplayMode = mode;
			display(pattern);
			return currentDisplayRows;
		}
	}));
	${source}
`, [], { parsingContext: ctx });
loadView();
vm.runInContext(`
	String.prototype.format = function(...args) {
		let i = 0;
		return this.replace(/%[0-9.]*[a-zA-Z]/g, () => String(args[i++]));
	};
`, ctx);
const api = getScope();
const { packages, rows } = api;
const installed = [
	{ name: 'appfilter', version: '7.0.1-r1' },
	{ name: 'base-files', version: '1719~3a0f609352' },
	{ name: 'kernel', version: '6.12.103~1bf713ad49146ba1cf2266d2fbaa88b0-r1' },
	{ name: 'luci-app-adguardhome', version: '3.0.0-r5', 'file-size': 100, description: 'Installed version' }
].map(pkg => ({ ...pkg, status: ['installed'] }));
const available = [
	{ name: 'appfilter', version: '2026.04.20~569f93bf-r1' },
	{ name: 'base-files', version: '1950~0c4cd0f9920a' },
	{ name: 'kernel', version: '6.12.103~0413601b1c3f0490e17f340fe09229ea-r1' },
	{ name: 'luci-app-adguardhome', version: '26.236.50544~cb5d434', 'file-size': 200, description: 'Other repository' },
	{ name: 'new-package', version: '1.0-r0' }
];
const plan = (steps, code = 0) => ({
	code,
	stdout: [
		...steps.map((step, i) => '(' + (i + 1) + '/' + steps.length + ') ' + step),
		(code ? code + (code > 1 ? ' errors;' : ' error;') : 'OK:') + ' 19.3 MiB in 186 packages'
	].join('\n')
});
const steps = [
	'Upgrading appfilter (7.0.1-r1 -> 2026.04.20~569f93bf-r1)',
	'Upgrading base-files (1719~3a0f609352 -> 1950~0c4cd0f9920a)'
];
const output = plan(steps);
const data = (result, local = installed) => [[], JSON.stringify(available), JSON.stringify(local), result, JSON.stringify(available)];

(async () => {
	await api.updateLists(data(output));
	assert.deepEqual(Array.from(rows('updates'), row => row[0]), ['appfilter', 'base-files']);
	const buttons = Object.fromEntries(rows('available').map(row => [row[0], row[4].attrs['data-action']]));
	assert.equal(buttons.kernel, undefined);
	assert.equal(buttons['luci-app-adguardhome'], undefined);
	assert.equal(buttons['base-files'], 'upgrade');
	assert.equal(buttons['new-package'], 'install');

	// APK's default query and --all-matches are distinct inputs. Both
	// another version and another build can have different metadata.
	const selected = { name: 'new-package', version: '2.0-r0', 'file-size': 123, description: 'Default repository', depends: ['default-dep'] };
	const otherBuild = { ...selected, 'file-size': 456, description: 'Other build', depends: ['other-dep'] };
	const otherVersion = { ...otherBuild, version: '1.0-r0' };
	const defaultDep = { name: 'default-dep', version: '1.0-r0', 'file-size': 10 };
	const otherDep = { name: 'other-dep', version: '1.0-r0' };
	const defaults = [...available.filter(pkg => pkg.name !== selected.name), selected, defaultDep, otherDep];
	for (const matches of [[otherVersion, selected, otherBuild], [otherBuild, selected, otherVersion]]) {
		const duplicateData = data(plan([]));
		duplicateData[1] = JSON.stringify(defaults);
		duplicateData[4] = JSON.stringify(matches);
		await api.updateLists(duplicateData);
		const row = rows('available').find(row => row[0] === selected.name);
		assert.equal(row[1], selected.version);
		assert.equal(row[2][0], selected['file-size']);
		assert.equal(row[3], selected.description);
		api.handleInstall({ target: { getAttribute: key => key === 'data-package' ? selected.name : 'install' } });
		assert.match(JSON.stringify(modal), /Default repository/);
		assert.match(JSON.stringify(modal), /default-dep/);
		assert.match(JSON.stringify(modal), /123B compressed/);
		assert.doesNotMatch(JSON.stringify(modal), /Other build|other-dep|456B compressed/);
	}
	// If collecting all versions fails, keep browsing and installing from
	// the default list. Upgrade plan targets remain, with unknown metadata.
	const missingVersions = data(output);
	missingVersions[4] = null;
	await api.updateLists(missingVersions);
	assert.equal(rows('updates').length, 2);
	assert.equal(rows('updates')[0][2][1], '-');
	assert.equal(rows('available').find(row => row[0] === 'new-package')[4].attrs['data-action'], 'install');

	// A tagged repository can offer a different candidate than the available map.
	const tagged = { name: 'luci-app-adguardhome', version: '3.1.0-r0', 'file-size': 300, description: 'Tagged candidate' };
	const taggedPlan = plan(['Upgrading luci-app-adguardhome@testing (3.0.0-r5 -> 3.1.0-r0)']);
	const taggedData = data(taggedPlan);
	taggedData[4] = JSON.stringify([tagged, ...available]);
	await api.updateLists(taggedData);
	assert.equal(packages.upgradable[tagged.name].tag, '@testing');
	assert.equal(rows('updates').find(row => row[0] === tagged.name)[1], '3.0.0-r5 » 3.1.0-r0 @testing');
	assert.equal(rows('available').find(row => row[0] === tagged.name)[1], '3.1.0-r0 @testing');
	for (const mode of ['updates', 'available']) {
		const row = rows(mode).find(row => row[0] === tagged.name);
		assert.equal(row[2][0], tagged['file-size']);
		assert.equal(row[3], tagged.description);
		assert.equal(rows(mode, 'Tagged candidate').length, 1);
		assert.equal(rows(mode, 'Other repository').length, 0);
	}
	const installedRow = rows('installed').find(row => row[0] === tagged.name);
	assert.equal(installedRow[1], '3.0.0-r5');
	assert.equal(installedRow[2][0], 100);
	assert.equal(installedRow[3], 'Installed version');
	api.handleInstall({ target: { getAttribute: key => key === 'data-package' ? tagged.name : 'upgrade' } });
	assert.ok(JSON.stringify(modal).includes('3.1.0-r0'));
	assert.ok(!JSON.stringify(modal).includes('26.236.50544'));
	assert.ok(JSON.stringify(modal).includes('Tagged candidate'));

	// apk upgrade cannot install a missing translation or upgrade a pinned one.
	const zh = { name: 'luci-i18n-adguardhome-zh-cn', version: '1', status: ['installed'] };
	const base = { ...zh, name: 'luci-i18n-base-zh-cn' };
	const pair = plan([
		'Upgrading luci-app-adguardhome@testing (3.0.0-r5 -> 3.1.0-r0)',
		'Upgrading luci-i18n-adguardhome-zh-cn@testing (1 -> 2)'
	]);
	const suggestions = async (action, result, local) => {
		const lists = data(result, local);
		lists[1] = JSON.stringify([...available, { name: zh.name, version: '2' }]);
		await api.updateLists(lists);
		api.handleInstall({ target: { getAttribute: key => key === 'data-package' ? tagged.name : action } });
		return JSON.stringify(modal).includes(zh.name);
	};
	assert.equal(await suggestions('upgrade', taggedPlan, [...installed, base]), false);
	assert.equal(await suggestions('upgrade', taggedPlan, [...installed, base, zh]), false);
	assert.equal(await suggestions('upgrade', pair, [...installed, base, zh]), true);
	assert.equal(await suggestions('upgrade', pair, [...installed, zh]), false);
	assert.equal(await suggestions('install', plan([]), [base]), true);

	// Do not choose arbitrarily between two builds of the same version.
	taggedData[4] = JSON.stringify([tagged, { ...tagged, description: 'Different build' }, ...available]);
	await api.updateLists(taggedData);
	assert.equal(rows('updates')[0][3], '-');

	// Missing candidate metadata must not borrow another version's size or description.
	api.updateApkStatus(plan(['Upgrading luci-app-adguardhome@testing (3.0.0-r5 -> 3.2.0-r0)']), packages.available.providers);
	for (const mode of ['updates', 'available']) {
		const row = rows(mode).find(row => row[0] === tagged.name);
		assert.equal(row[2][1], '-');
		assert.equal(row[3], '-');
	}

	// A new version in the repository is not enough when the package is pinned.
	await api.updateLists(data(plan([])));
	assert.equal(rows('updates').length, 0);
	assert.equal(status.children.length, 0);

	const other = [
		'Installing lib-test-2 (1.0_rc1-r0)', 'Updating pinning lib-test-1@testing (1.0-r1)',
		'Downgrading lib-test-3 (2 -> 1)', 'Replacing test (1 -> 1)', 'Purging old (1)'
	];
	await api.updateLists(data(plan([...other, ...steps])));
	assert.equal(rows('updates').length, 2);

	// An incomplete or stale plan must not leave stale upgrade buttons.
	for (const invalid of [
		null, {}, { code: 1, stdout: 'ERROR: unable to select packages:' },
		{ code: 0, stdout: output.stdout.split('\n')[0] },
		{ ...output, stdout: output.stdout.replace('(2/2)', '(2/3)') },
		{ ...output, stdout: output.stdout.replace('(2/2)', '(1/2)') },
		{ ...output, stdout: 'WARNING: missing repository\n' + output.stdout },
		plan([...steps, steps[0]]), plan(['Upgrading appfilter (0 -> 1)']),
		plan(['Upgrading appfilter (7.0.1-r1 -> <b>)']), plan(steps, 1)
	]) {
		await api.updateLists(data(invalid));
		assert.equal(rows('updates').length, 0);
		assert.equal(status.children.length, 1);
		assert.equal(rows('available').find(row => row[0] === 'new-package')[4].attrs['data-action'], 'install');
		assert.ok(tableRows.length > 0);
		assert.equal(rows('installed')[0][4].attrs.click, api.handleRemove);
	}

	const broken = { ...installed[0], status: ['installed', 'broken-script', 'broken-files'] };
	const xattr = { ...installed[2], status: ['installed', 'broken-xattr'] };
	const local = [broken, installed[1], xattr];
	await api.updateLists(data(plan(steps, 1), local));
	assert.deepEqual(Array.from(rows('updates'), row => row[0]), ['base-files']);
	assert.equal(rows('available').find(row => row[0] === 'appfilter')[4].attrs['data-action'], undefined);
	assert.equal(status.children.length, 1);
	assert.match(JSON.stringify(status), /apk fix appfilter/);
	assert.match(JSON.stringify(status), /extended attributes/);

	const execDirect = ctx.fs.exec_direct;
	const after = [broken, { ...installed[1], version: available[1].version }, xattr];
	const verify = (snapshot, result = plan([steps[1]], 1), args = ['base-files']) => {
		ctx.fs.exec_direct = () => Promise.resolve(JSON.stringify(snapshot));
		return api.verifyApkUpgrade(result, ['upgrade', ...args]);
	};
	assert.equal(await verify(after), true);
	assert.equal(await verify(local), false);
	assert.equal(await verify(after, { ...plan(steps, 1), stderr: 'ERROR: failed' }), false);
	assert.equal(await verify(after, { ...plan(steps, 1), code: 2 }), false);
	assert.equal(await verify(after, plan(steps, 1), ['appfilter']), false);
	assert.equal(await verify([{ ...broken, version: '2' }, ...after.slice(1)]), false);
	assert.equal(await verify([{ ...broken, status: ['installed', 'broken-script'] }, ...after.slice(1)]), false);
	const lang = { name: 'luci-i18n-base-en', version: '1', status: ['installed'] };
	packages.installed.pkgs[lang.name] = lang;
	assert.equal(await verify([...after, lang], plan(steps, 1), [lang.name, 'base-files']), false);
	assert.equal(await verify([...after, lang], plan(steps, 1), [lang.name]), false);
	const both = plan([...steps, 'Upgrading luci-i18n-base-en (1 -> 2)'], 1);
	await api.updateLists(data(both, [...local, lang]));
	assert.equal(await verify([...after, lang], both, [lang.name, 'base-files']), false);
	assert.equal(await verify([...after, { ...lang, version: '2' }], both, [lang.name, 'base-files']), true);
	ctx.fs.exec_direct = execDirect;
	const translation = { name: 'luci-i18n-adguardhome-en', version: '1', status: ['installed', 'broken-script'] };
	const failure = data({ code: 1, stdout: taggedPlan.stdout.replace('OK:', '1 error;') }, [...installed, translation]);
	failure[1] = JSON.stringify([...available, translation]);
	await api.updateLists(failure);
	api.handleInstall({ target: { getAttribute: key => key === 'data-package' ? tagged.name : 'upgrade' } });
	assert.ok(!JSON.stringify(modal).includes('Suggested translations'));
	await api.updateLists(data({ code: 1, stdout: 'ERROR: unable to select packages:' }));
	assert.match(JSON.stringify(status), /could not resolve dependencies/);
	await api.updateLists(data({ code: 1, stdout: 'WARNING: missing index' }));
	assert.match(JSON.stringify(status), /configured repositories/);
	await api.updateLists(data(output));
	assert.equal(status.children.length, 0);
	await api.downloadLists();
	assert.equal(calls.filter(call => call[1] === 'list-upgradable').length, 1);
	assert.equal(calls.filter(call => call[1] === 'list-available-versions').length, 1);
	ctx.fs.exec_direct = (path, args) => args[0] === 'list-upgradable'
		? Promise.reject(new Error('apk failed')) : execDirect(path, args);
	assert.equal((await api.downloadLists())[3], null);
	ctx.fs.exec_direct = (path, args) => args[0] === 'list-available-versions'
		? Promise.reject(new Error('apk query failed')) : execDirect(path, args);
	assert.equal((await api.downloadLists())[4], null);
	ctx.fs.exec_direct = execDirect;
	apk = false;
	calls.length = 0;
	await api.downloadLists();
	assert.equal(calls.length, 2);
	assert.equal(rows('updates').length, 4);
	packages.installed.pkgs.kernel.version = '99.0-r0';
	assert.equal(rows('updates').length, 3);
	assert.equal(rows('available').find(row => row[0] === 'kernel')[4].attrs['data-action'], 'upgrade');
	assert.equal(rows('available').find(row => row[0] === tagged.name)[2][0], 200);
	assert.equal(rows('available').find(row => row[0] === tagged.name)[3], 'Other repository');
	packages.available.pkgs[translation.name] = { name: translation.name, version: '2' };
	api.handleInstall({ target: { getAttribute: key => key === 'data-package' ? tagged.name : 'upgrade' } });
	assert.ok(JSON.stringify(modal).includes(translation.name));

	const acl = JSON.parse(readFileSync(join(root, 'root/usr/share/rpcd/acl.d/luci-app-package-manager.json'), 'utf8'));
	assert.deepEqual(acl['luci-app-package-manager'].read.file['/usr/libexec/package-manager-call list-upgradable'], ['exec']);
	assert.deepEqual(acl['luci-app-package-manager'].read.file['/usr/libexec/package-manager-call list-available-versions'], ['exec']);
	const helper = readFileSync(join(root, 'root/usr/libexec/package-manager-call'), 'utf8');
	assert.ok(helper.includes('apk --no-progress --simulate upgrade --no-self-upgrade'));
	const defaultQuery = helper.match(/^\tlist-available\)\n([\s\S]*?)^\t;;/m)[1];
	const allVersionsQuery = helper.match(/^\tlist-available-versions\)\n([\s\S]*?)^\t;;/m)[1];
	assert.ok(defaultQuery.includes('--available \\*'));
	assert.ok(!defaultQuery.includes('--all-matches'));
	assert.ok(allVersionsQuery.includes('--available --all-matches \\*'));
	console.log('APK update list, buttons, details, parsing, refresh, ACL and opkg regression checks passed.');
})().catch(err => { console.error(err); process.exitCode = 1; });
