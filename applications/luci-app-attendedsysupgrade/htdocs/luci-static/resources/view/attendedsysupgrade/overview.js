'use strict';
'require view';
'require form';
'require uci';
'require rpc';
'require ui';
'require poll';
'require request';
'require dom';
'require fs';


/* --------------------------------------------------------------------------
 * This section should be sufficient to isolate the changes that any forked
 * versions need to change with a custom support url.
 */

const support_url = 'https://forum.openwrt.org/t/luci-attended-sysupgrade-support-thread/230552';
const support_link = E('a', { href: support_url }, _('this forum thread'));

function detailsBlock(title, content, pre) {
	/* Formatter for discourse-based forum "details" block.
	 *
	 * If the above support_url is changed to github, say, then you'd
	 * probably need to get rid of the '[details...]' syntax.
	 */
	return ! content ? '' : ''.concat(
		'[details="', title, '"]\n',
		pre ? '```\n' : '',
		content, '\n',
		pre ? '```\n' : '',
		'[/details]\n',
	);
}

/* -------------------------------------------------------------------------- */

const callPackagelist = rpc.declare({
	object: 'rpc-sys',
	method: 'packagelist',
});

const callSystemBoard = rpc.declare({
	object: 'system',
	method: 'board',
});

const callUpgradeStart = rpc.declare({
	object: 'rpc-sys',
	method: 'upgrade_start',
	params: ['keep'],
});

/**
 * Returns the branch of a given version. This helps to offer upgrades
 * for point releases (aka within the branch).
 *
 * Logic:
 * SNAPSHOT -> SNAPSHOT
 * 21.02-SNAPSHOT -> 21.02
 * 21.02.0-rc1 -> 21.02
 * 19.07.8 -> 19.07
 *
 * @param {string} version
 * Input version from which to determine the branch
 * @returns {string}
 * The determined branch
 */
function get_branch(version) {
	return version.replace('-SNAPSHOT', '').split('.').slice(0, 2).join('.');
}

/**
 * The OpenWrt revision string contains both a hash as well as the number
 * commits since the OpenWrt/LEDE reboot. It helps to determine if a
 * snapshot is newer than another.
 *
 * @param {string} revision
 * Revision string of a OpenWrt device
 * @returns {integer}
 * The number of commits since OpenWrt/LEDE reboot
 */
function get_revision_count(revision) {
	return parseInt(revision.substring(1).split('-')[0]);
}

const apk_repositories_dir = '/etc/apk/repositories.d';
const apk_keys_dir = '/etc/apk/keys';

/**
 * Values of the `repositories_mode` option shared with owut that are
 * supported here, see
 * https://github.com/efahl/owut/commit/b0fdc16a0143d4c8bc6179353c5fc52c338f76e2
 * `replace` is not, as it needs kernel information the app doesn't have.
 */
const supported_repositories_modes = [ 'append', 'disable' ];

/**
 * Returns the `repositories_mode` of the owut section, `append` if unset.
 * The configuration must be loaded.
 *
 * @returns {string}
 */
function get_repositories_mode() {
	const mode = uci.get('attendedsysupgrade', 'owut', 'repositories_mode');
	return (mode == null || mode === '') ? 'append' : String(mode);
}

/**
 * Reads the contents of all regular files in a directory, sorted by name.
 *
 * @param {string} dir
 * Directory to read
 * @param {function} [filter]
 * Optional predicate on the file name
 * @returns {Promise<string[]>}
 * The file contents, empty if the directory does not exist
 */
function read_dir_files(dir, filter) {
	return L.resolveDefault(fs.list(dir), []).then((entries) => {
		const files = entries
			.filter((e) => e.type == 'file' || e.target?.type == 'file')
			.map((e) => e.name)
			.filter((name) => !filter || filter(name))
			.sort();
		return Promise.all(files.map((name) =>
			L.resolveDefault(fs.read(`${dir}/${name}`), '')));
	});
}

/**
 * Collects custom apk repositories and their keys, so packages installed
 * from them can be included in the build request. The distribution feeds in
 * `distfeeds.list` are skipped, as the ImageBuilder already provides them.
 *
 * Uses the same files as owut, see
 * https://github.com/efahl/owut/commit/2fab581877f3c17542b1836e2df8933554063ace
 * Nothing is read unless the repositories mode is `append`.
 *
 * @param {string} mode
 * The repositories mode
 * @returns {Promise<{repositories: string[], repository_keys: string[]}>}
 */
async function get_custom_repositories(mode) {
	if (mode != 'append')
		return { repositories: [], repository_keys: [] };

	const lists = await read_dir_files(apk_repositories_dir,
		(name) => name != 'distfeeds.list');
	const repositories = lists
		.flatMap((content) => content.split('\n'))
		.map((line) => line.trim())
		.filter((line) => /^https?:\/\//.test(line));

	if (!repositories.length)
		return { repositories: [], repository_keys: [] };

	const repository_keys = (await read_dir_files(apk_keys_dir))
		.filter((key) => key.trim());

	return { repositories, repository_keys };
}

/**
 * Adjusts a custom repository url to the target version. A reference to the
 * installed version is replaced by the target version, otherwise a reference
 * to the installed branch is replaced by the target branch. Finally the
 * `repository_aliases` shared with owut are applied, each being a
 * space-separated regular expression and replacement.
 *
 * @param {string} repository
 * Repository url
 * @param {string} from_version
 * Installed version
 * @param {string} to_version
 * Target version
 * @param {string[]} aliases
 * List of "pattern replacement" strings
 * @returns {string}
 * The adjusted repository url
 */
function rewrite_repository(repository, from_version, to_version, aliases) {
	const from_branch = get_branch(from_version);
	const to_branch = get_branch(to_version);

	if (from_version != to_version && repository.includes(from_version))
		repository = repository.replaceAll(from_version, to_version);
	else if (from_branch != to_branch && repository.includes(from_branch))
		repository = repository.replaceAll(from_branch, to_branch);

	for (const alias of aliases) {
		const [pattern, replacement] = alias.split(' ');
		if (!pattern)
			continue;
		try {
			repository = repository.replace(new RegExp(pattern), replacement ?? '');
		} catch (e) {}
	}

	return repository;
}

/**
 * Checks a repository url against the server's `repository_allow_list`,
 * the same way the ASU server does: the scheme and host must match and the
 * path must be below the allowed one.
 *
 * @param {string} repository
 * Repository url
 * @param {string[]} allow_list
 * Allowed url prefixes from the server overview
 * @returns {boolean}
 * True if the server accepts the repository
 */
function is_repository_allowed(repository, allow_list) {
	let url;
	try {
		url = new URL(repository);
	} catch (e) {
		return false;
	}

	return allow_list.some((allowed) => {
		try {
			allowed = new URL(allowed);
		} catch (e) {
			return false;
		}
		return url.protocol == allowed.protocol &&
			url.hostname == allowed.hostname &&
			url.pathname.startsWith(allowed.pathname.replace(/\/+$/, '') + '/');
	});
}

return view.extend({
	steps: {
		init:                    [  0, _('Received build request')],
		container_setup:         [ 10, _('Setting up ImageBuilder')],
		validate_revision:       [ 20, _('Validating revision')],
		validate_manifest:       [ 30, _('Validating package selection')],
		calculate_packages_hash: [ 40, _('Calculating package hash')],
		building_image:          [ 50, _('Generating firmware image')],
		signing_images:          [ 95, _('Signing images')],
		done:                    [100, _('Completed generating firmware image')],
		failed:                  [100, _('Failed to generate firmware image')],

		/* Obsolete status values, retained for backward compatibility. */
		download_imagebuilder:   [ 20, _('Downloading ImageBuilder archive')],
		unpack_imagebuilder:     [ 40, _('Setting Up ImageBuilder')],
	},

	request_hash: new Map(),
	sha256_unsigned: '',
	// Kept out of `data`, which ends up in the error report's request data.
	repositories_mode: 'append',
	custom_repositories: { repositories: [], repository_keys: [] },
	repository_allow_list: [],
	skipped_repositories: [],
	package_indexes: new Map(),
	// Latest check result in the upgrade dialog, and the one taken when the
	// build was requested, for the error report.
	missing_packages: null,
	requested_missing: null,
	missing_check: 0,

	applyPackageChanges: async function(package_info) {
		let { url, target, version, packages } = package_info;

		const overview_url = `${url}/api/v1/overview`;
		const revision_url = `${url}/api/v1/revision/${version}/${target}`;

		let changes, target_revision;

		await Promise.all([
			request.get(overview_url)
				.then(response => response.json())
				.then(json => json.branches)
				.then(branches => branches[get_branch(version)])
				.then(branch => { changes = branch.package_changes; })
				.catch(error => {
					throw Error(`Get overview failed:<br>${overview_url}<br>${error}`);
				}),

			request.get(revision_url)
				.then(response => response.json())
				.then(json => json.revision)
				.then(revision => { target_revision = get_revision_count(revision); })
				.catch(error => {
					throw Error(`Get revision failed:<br>${revision_url}<br>${error}`);
				}),
		]);

		for (const change of changes) {
			let idx = packages.indexOf(change.source);
			if (idx >= 0 && change.revision <= target_revision) {
				if (change.target)
					packages[idx] = change.target;
				else
					packages.splice(idx, 1);
			}
		}
		return packages;
	},

	/**
	 * Splits the custom repositories, adjusted to the target version, into
	 * those allowed by the server and those it would reject. The server
	 * refuses the whole request if any repository is not allowed.
	 *
	 * @param {string} from_version
	 * Installed version
	 * @param {string} to_version
	 * Target version
	 * @returns {{allowed: string[], skipped: string[]}}
	 */
	splitCustomRepositories: function (from_version, to_version) {
		const aliases = L.toArray(
			uci.get('attendedsysupgrade', 'owut', 'repository_aliases'));
		const allowed = [], skipped = [];

		for (const repository of this.custom_repositories.repositories) {
			const url = rewrite_repository(repository, from_version, to_version, aliases);
			if (is_repository_allowed(url, this.repository_allow_list))
				allowed.push(url);
			else
				skipped.push(url);
		}

		return { allowed, skipped };
	},

	/**
	 * Renders the notice about custom repositories left out of the request.
	 *
	 * @param {string[]} skipped
	 * Repository urls not allowed by the server
	 * @returns {Node|string}
	 */
	renderSkippedRepositories: function (skipped) {
		if (!skipped.length)
			return '';

		return E('div', { class: 'alert-message warning' }, [
			E('p', _('These custom repositories are not allowed by the server and won\'t be used. Packages also available from the official repositories are installed from those, possibly in a different version; packages only available from these can\'t be installed:')),
			E('ul', skipped.map((url) => E('li', [ url ]))),
		]);
	},

	/**
	 * Fetches the names of the packages available from the official
	 * repositories of a release, using the same indexes as owut: the target
	 * one, which includes the kernel modules and gives the architecture,
	 * then the architecture one. Results are cached.
	 *
	 * @param {string} url
	 * ASU server url
	 * @param {string} path
	 * Release path from the server overview, e.g. `releases/25.12.6`
	 * @param {string} target
	 * Target, e.g. `mediatek/filogic`
	 * @returns {Promise<Set<string>|null>}
	 * The package names, null if an index couldn't be fetched
	 */
	getPackageIndex: function (url, path, target) {
		const key = `${url}/json/v1/${path}|${target}`;

		if (!this.package_indexes.has(key)) {
			const base = `${url}/json/v1/${path}`;
			// request doesn't reject on HTTP errors, and an incomplete
			// index would report almost every package as missing.
			const get_json = (index_url) => request.get(index_url).then((r) => {
				if (!r.ok)
					throw new Error(`${index_url}: ${r.status}`);
				return r.json();
			});
			const is_index = (obj) =>
				obj != null && typeof obj == 'object' && Object.keys(obj).length > 0;

			this.package_indexes.set(key, get_json(`${base}/targets/${target}/index.json`)
				.then((target_index) => {
					if (!target_index?.architecture || !is_index(target_index.packages))
						throw new Error('invalid target index');
					return get_json(`${base}/packages/${target_index.architecture}-index.json`)
						.then((arch_index) => {
							if (!is_index(arch_index))
								throw new Error('invalid architecture index');
							return new Set([
								...Object.keys(target_index.packages),
								...Object.keys(arch_index),
							]);
						});
				})
				.catch(() => {
					// Don't keep failures, so that they're retried.
					this.package_indexes.delete(key);
					return null;
				}));
		}

		return this.package_indexes.get(key);
	},

	/**
	 * Lists the requested packages not found in the official repositories.
	 * Excluded packages (`-name`) are skipped, and the server's
	 * `package_changes` are followed, ignoring their revision: a removed
	 * package is not missing, a renamed one is checked under its new name.
	 *
	 * @param {string[]} packages
	 * Requested packages
	 * @param {Set<string>} available
	 * Packages available from the official repositories
	 * @param {Object[]} changes
	 * The branch's `package_changes`
	 * @returns {string[]}
	 */
	findMissingPackages: function (packages, available, changes) {
		const renames = new Map(L.toArray(changes).map((c) => [c.source, c.target]));

		return packages.filter((name) => {
			if (name.startsWith('-'))
				return false;

			const seen = new Set();
			while (renames.has(name) && !seen.has(name)) {
				seen.add(name);
				name = renames.get(name);
				if (!name)
					return false;
			}

			return !available.has(name);
		});
	},

	/**
	 * Renders the notice about requested packages not found in the
	 * official repositories.
	 *
	 * @param {string[]} missing
	 * Package names
	 * @param {string} version
	 * Target version
	 * @param {string} reason
	 * `custom` if custom repositories are sent with the request, `disabled`
	 * if the repositories mode is disable, `failed` after a failed build,
	 * anything else otherwise
	 * @returns {Node|string}
	 */
	renderMissingPackages: function (missing, version, reason) {
		if (!missing?.length)
			return '';

		let text;
		switch (reason) {
		case 'custom':
			text = _('These packages were not found in the official repositories of %s. The build will fail unless the custom repositories sent with the request provide them:');
			break;
		case 'disabled':
			text = _('These packages were not found in the official repositories of %s, so the build will probably fail. Custom repositories are disabled: remove the packages from the package list (in advanced mode), or set the repositories mode to "%s" in the configuration if the server allows the custom repositories providing them:');
			break;
		case 'failed':
			text = _('These requested packages were not found in the official repositories of %s, which may have caused the failure:');
			break;
		default:
			text = _('These packages were not found in the official repositories of %s, so the build will probably fail. Remove them from the package list (in advanced mode), or use a server that allows the custom repositories providing them:');
		}

		// Array children are added as text, not HTML.
		return E('div', { class: 'alert-message warning' }, [
			E('p', [ text.format(version, _('Append (default)')) ]),
			E('ul', missing.map((name) => E('li', [ name ]))),
		]);
	},

	/**
	 * Adds the custom repositories allowed by the server to the build
	 * request, and remembers the skipped ones for the error report.
	 *
	 * @param {Object} content
	 * The build request, its `version` being the target version
	 * @param {string} from_version
	 * Installed version
	 */
	addCustomRepositories: function (content, from_version) {
		const { allowed, skipped } = this.splitCustomRepositories(from_version, content.version);
		this.skipped_repositories = skipped;

		if (!allowed.length)
			return;

		content.repositories_mode = 'append';
		content.repositories = Object.fromEntries(allowed.map((url, i) => [i, url]));
		content.repository_keys = this.custom_repositories.repository_keys;
	},

	selectImage: function (images, data, firmware) {
		var filesystemFilter = function(e) {
			return (e.filesystem == firmware.filesystem);
		}
		var typeFilter = function(e) {
			let efi_targets = ['armsr', 'loongarch', 'x86'];
			let efi_capable = efi_targets.some((tgt) => firmware.target.startsWith(tgt));
			if (efi_capable) {
				if (data.efi) {
					return (e.type == 'combined-efi');
				} else {
					return (e.type == 'combined');
				}
			} else {
				return (e.type == 'sysupgrade' || e.type == 'combined');
			}
		}
		let candidates = images.filter(filesystemFilter);
		let image = candidates.filter(typeFilter)[0];

		if (!image) {
			/* Some devices ship a single image used for both factory
			 * install and sysupgrade under a device specific type, e.g.
			 * 'trx' on bcm53xx. Like owut, fall back to the remaining
			 * non-factory type if it is unambiguous. */
			let remaining = candidates.filter((e) => !e.type.includes('factory'));
			if (remaining.length && remaining.every((e) => e.type == remaining[0].type))
				image = remaining[0];
		}

		return image;
	},

	handle200: function (response, content, data, firmware) {
		response = response.json();
		let image = this.selectImage(response.images, data, firmware);

		if (image) {
			this.sha256_unsigned = image.sha256_unsigned;
			let sysupgrade_url = `${data.url}/store/${response.bin_dir}/${image.name}`;

			let keep = E('input', { type: 'checkbox' });
			keep.checked = true;

			let fields = [
				_('Version'),
				`${response.version_number} ${response.version_code}`,
				_('SHA256'),
				image.sha256,
			];

			if (data.advanced_mode == 1) {
				fields.push(
					_('Profile'),
					response.id,
					_('Target'),
					response.target,
					_('Build Date'),
					response.build_at,
					_('Filename'),
					image.name,
					_('Filesystem'),
					image.filesystem
				);
			}

			fields.push(
				'',
				E('a', { href: sysupgrade_url }, _('Download firmware image'))
			);
			if (data.rebuilder) {
				fields.push(_('Rebuilds'), E('div', { id: 'rebuilder_status' }));
			}

			let table = E('div', { class: 'table' });

			for (let i = 0; i < fields.length; i += 2) {
				table.appendChild(
					E('tr', { class: 'tr' }, [
						E('td', { class: 'td left', width: '33%' }, [fields[i]]),
						E('td', { class: 'td left' }, [fields[i + 1]]),
					])
				);
			}

			let modal_body = [
				table,
				E(
					'p',
					{ class: 'mt-2' },
					E('label', { class: 'btn' }, [
						keep,
						' ',
						_('Keep settings and retain the current configuration'),
					])
				),
				E('div', { class: 'right' }, [
					E('div', { class: 'btn', click: ui.hideModal }, _('Cancel')),
					' ',
					E(
						'button',
						{
							class: 'btn cbi-button cbi-button-positive important',
							click: ui.createHandlerFn(this, function () {
								this.handleInstall(sysupgrade_url, keep.checked, image.sha256);
							}),
						},
						_('Install firmware image')
					),
				]),
			];

			ui.showModal(_('Successfully created firmware image'), modal_body);
			if (data.rebuilder) {
				this.handleRebuilder(content, data, firmware);
			}
		} else {
			ui.showModal(_('No sysupgrade image found'), [
				E('p', _('The image builder did not return a usable sysupgrade image for this device (image types: %s).').format(
					response.images.map((i) => i.type).join(', '))),
				E('p', [
					_('Please report this in'), ' ',
					support_link, '.',
				]),
				E('div', { class: 'right' }, [
					E('button', { class: 'btn', click: ui.hideModal }, _('Close')),
				]),
			]);
		}
	},

	handle202: function (response) {
		if ('queue_position' in response) {
			ui.showModal(_('Queued...'), [
				E(
					'p',
					{ class: 'spinning' },
					_('Request in build queue position %s').format(
						response.queue_position
					)
				),
			]);
		} else {
			ui.showModal(_('Building Firmware...'), [
				E(
					'p',
					{ class: 'spinning' },
					_('Progress: %s%% %s').format(
						this.steps[response.imagebuilder_status][0],
						this.steps[response.imagebuilder_status][1]
					)
				),
			]);
		}
	},

	handleError: function (response, data, firmware, request_hash) {
		response = response.json();
		const missing = this.requested_missing;
		const request_data = {
			...data,
			request_hash: request_hash,
			sha256_unsigned: this.sha256_unsigned,
			...firmware
		};
		const request_str = JSON.stringify(request_data, null, 4);
		if (typeof response.detail != "string") {
			response.detail = JSON.stringify(response.detail, null, 4);
		}
		let body = [
			E('p', {}, [
				_('First, check'), ' ',
				support_link,
				_('.  If you don\'t find a solution there, then report all of the information below.')
			]),

			E(
				'button',
				{
					class: 'btn cbi-button cbi-button-positive important',
					style: 'margin-bottom: 1em; padding: 0.2em',
					click: ui.createHandlerFn(this, function () {
						var text = ''.concat(
							// No translations in here as it's intended for the forum.
							'Server response: %s\n\n'.format(response.detail),
							this.skipped_repositories.length
								? 'Custom repositories not allowed by the server: %d\n\n'.format(this.skipped_repositories.length)
								: '',
							missing?.packages.length
								? 'Packages not found in the official repositories: %s\n\n'.format(missing.packages.join(', '))
								: '',
							detailsBlock('Request Data', request_str, true),
							detailsBlock('STDOUT', response.stdout, true),
							detailsBlock('STDERR', response.stderr, true),
						);

						navigator.clipboard.writeText(text);

						ui.showModal(_('Data copied!'), [
							E('p', [
								_('Paste the contents of the clipboard to'), ' ',
								support_link,
								'.',
							]),
							E('div', { class: 'right' }, [
								E('button', { class: 'btn', click: ui.hideModal }, _('Close')),
							]),
						]);
					}),
				},
				_('Copy error data to clipboard...')
			),

			E('p', _('Server response: %s').format(response.detail)),
			this.renderSkippedRepositories(this.skipped_repositories),
			this.renderMissingPackages(missing?.packages, missing?.version, 'failed'),
			E('p', _('Request Data:')),
			E('pre', {}, request_str),
		];

		if (response.stdout) {
			body.push(
				E('b', 'STDOUT:'),
				E('pre', response.stdout),
			);
		}

		if (response.stderr) {
			body.push(
				E('b', 'STDERR:'),
				E('pre', response.stderr),
			);
		}

		body.push(
			E('div', { class: 'right' }, [
				E('button', { class: 'btn', click: ui.hideModal }, _('Close')),
			]),
		);

		ui.showModal(_('Error building the firmware image'), body);
	},

	handleRequest: function (server, main, content, data, firmware) {
		let request_url = `${server}/api/v1/build`;
		let method = 'POST';
		let local_content = content;
		const request_hash = this.request_hash.get(server);

		/**
		 * If `request_hash` is available use a GET request instead of
		 * sending the entire object.
		 */
		if (request_hash) {
			request_url += `/${request_hash}`;
			local_content = {};
			method = 'GET';
		}

		request
			.request(request_url, { method: method, content: local_content })
			.then((response) => {
				switch (response.status) {
					case 202:
						response = response.json();

						this.request_hash.set(server, response.request_hash);

						if (main) {
							this.handle202(response);
						} else {
							let view = document.getElementById(server);
							view.innerText = `⏳	(${
								this.steps[response.imagebuilder_status][0]
							}%) ${server}`;
						}
						break;
					case 200:
						if (main == true) {
							poll.remove(this.pollFn);
							this.handle200(response, content, data, firmware);
						} else {
							poll.remove(this.rebuilder_polls[server]);
							response = response.json();
							let view = document.getElementById(server);
							let image = this.selectImage(response.images, data, firmware);
							if (!image) {
								view.innerText = '⚠️ %s'.format(server);
							} else if (image.sha256_unsigned == this.sha256_unsigned) {
								view.innerText = '✅ %s'.format(server);
							} else {
								view.replaceChildren(`⚠️ ${server} (`, E('a', {
									href: `${server}/store/${response.bin_dir}/${image.name}`
								}, [ _('Download') ]), ')');
							}
						}
						break;
					default:  // any error or unexpected responses
						if (main == true) {
							poll.remove(this.pollFn);
							this.handleError(response, data, firmware, request_hash);
						} else {
							poll.remove(this.rebuilder_polls[server]);
							document.getElementById(server).innerText = '🚫 %s'.format(
								server
							);
						}
						break;
				}
			});
	},

	handleRebuilder: function (content, data, firmware) {
		this.rebuilder_polls = {};
		for (let rebuilder of data.rebuilder) {
			this.rebuilder_polls[rebuilder] = L.bind(
				this.handleRequest,
				this,
				rebuilder,
				false,
				content,
				data,
				firmware
			);
			poll.add(this.rebuilder_polls[rebuilder], 5);
			document.getElementById('rebuilder_status').append(
				E('p', { id: rebuilder }, [ `⏳ ${rebuilder}` ])
			);
		}
		poll.start();
	},

	handleInstall: function (url, keep, sha256) {
		ui.showModal(_('Downloading...'), [
			E(
				'p',
				{ class: 'spinning' },
				_('Downloading firmware from server to browser')
			),
		]);

		request
			.get(url, {
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				responseType: 'blob',
			})
			.then((response) => {
				let form_data = new FormData();
				form_data.append('sessionid', rpc.getSessionID());
				form_data.append('filename', '/tmp/firmware.bin');
				form_data.append('filemode', '600');
				form_data.append('filedata', response.blob());

				ui.showModal(_('Uploading...'), [
					E(
						'p',
						{ class: 'spinning' },
						_('Uploading firmware from browser to device')
					),
				]);

				request
					.get(`${L.env.cgi_base}/cgi-upload`, {
						method: 'PUT',
						content: form_data,
					})
					.then((response) => response.json())
					.then((response) => {
						if (response.sha256sum != sha256) {
							ui.showModal(_('Wrong checksum'), [
								E('p', _('Error during download of firmware. Please try again')),
								E('button', { class: 'btn', click: ui.hideModal }, _('Close')),
							]);
						} else {
							ui.showModal(_('Installing...'), [
								E('div', { class: 'spinning' }, [
									E('p', _('Installing the sysupgrade image...')),
									E('p',
									_('Once the image is written, the system will reboot.')
									+ ' ' +
									_('This should take at least a minute, so please wait for the login screen.')
									),
									E('b', _('While you are waiting, do not unpower device!')),
								]),
							]);

							L.resolveDefault(callUpgradeStart(keep), {}).then((response) => {
								// Wait 10 seconds before we try to reconnect...
								let hosts = keep ? [] : ['192.168.1.1', 'openwrt.lan'];
								setTimeout(() => { ui.awaitReconnect(...hosts); }, 10000);
							});
						}
					});
			});
	},

	handleCheck: function (data, firmware) {
		this.request_hash.clear();
		this.package_indexes.clear();
		// Also invalidates checks still running for a previous dialog.
		this.missing_check++;
		this.missing_packages = null;
		this.requested_missing = null;
		let { url, revision, advanced_mode, branch } = data;
		let { version, target, profile, packages } = firmware;
		let candidates = [];

		const endpoint = version.endsWith('SNAPSHOT') ? `revision/${version}/${target}` : 'overview';
		const request_url = `${url}/api/v1/${endpoint}`;

		ui.showModal(_('Searching...'), [
			E(
				'p',
				{ class: 'spinning' },
				_('Searching for an available sysupgrade of %s - %s').format(
					version,
					revision
				)
			),
		]);

		L.resolveDefault(request.get(request_url)).then((response) => {
			if (!response || !response.ok) {
				let detail = null;
				if (response && response.responseText) {
					try {
						let body = response.json();
						if (body && body.detail)
							detail = body.detail;
					} catch (e) {}
				}

				if (detail) {
					ui.showModal(_('No upgrade available'), [
						E('p', {}, _('The upgrade server rejected the request for %s (%s):').format(version, target)),
						typeof detail === 'string'
							? E('p', {}, E('strong', {}, [ detail ]))
							: E('pre', {}, [ JSON.stringify(detail, null, 2) ]),
						E('div', { class: 'right' }, [
							E('button', { class: 'btn', click: ui.hideModal }, _('Close')),
						]),
					]);
					return;
				}

				ui.showModal(_('Error connecting to upgrade server'), [
					E('p', {}, _('Could not reach API at "%s". Please try again later.').format(request_url)),
					response && response.responseText ? E('pre', {}, [ response.responseText ]) : '',
					E('div', { class: 'right' }, [
						E('button', { class: 'btn', click: ui.hideModal }, _('Close')),
					]),
				]);
				return;
			}
			if (version.endsWith('SNAPSHOT')) {
				const remote_revision = response.json().revision;
				if (
					get_revision_count(revision) < get_revision_count(remote_revision)
				) {
					candidates.push([version, remote_revision]);
				}
			} else {
				const latest = response.json().latest;

				// ensure order: newest to oldest release
				latest.sort().reverse();

				for (let remote_version of latest) {
					let remote_branch = get_branch(remote_version);

					// already latest version installed
					if (version == remote_version) {
						break;
					}

					candidates.unshift([remote_version, null]);

					// don't offer branches older than the current
					if (branch == remote_branch) {
						break;
					}
				}
			}

			// allow to re-install running firmware in advanced mode
			if (advanced_mode == 1) {
				candidates.unshift([version, revision]);
			}

			if (candidates.length) {
				let s, o;

				// The allow list, release paths and package changes are part
				// of the overview, which snapshots don't fetch.
				const overview = version.endsWith('SNAPSHOT')
					? L.resolveDefault(request.get(`${url}/api/v1/overview`).then((r) => r.json()), {})
					: response.json();
				const repositories_notice = E('div');
				const missing_notice = E('div');
				let selection = { version: candidates[0][0], packages: Object.keys(packages).sort() };

				const updateNotices = (branches) => {
					const { allowed, skipped } = this.splitCustomRepositories(version, selection.version);
					dom.content(repositories_notice, this.renderSkippedRepositories(skipped));

					const branch = branches?.[get_branch(selection.version)];
					const count = ++this.missing_check;
					this.missing_packages = null;
					dom.content(missing_notice, '');
					if (!branch?.path)
						return;

					const { version: to_version, packages: to_packages } = selection;
					const reason = allowed.length ? 'custom'
						: (this.repositories_mode == 'disable' ? 'disabled' : '');

					// The indexes can take a few seconds to download.
					dom.content(missing_notice, E('p', { class: 'spinning' }, [
						_('Checking the packages against the official repositories of %s...').format(to_version),
					]));

					this.getPackageIndex(url, branch.path.replace('{version}', to_version), target)
						.then((available) => {
							// Ignore results of a previous selection or dialog.
							if (count != this.missing_check)
								return;
							if (!available) {
								dom.content(missing_notice, '');
								return;
							}
							const missing = this.findMissingPackages(to_packages, available, branch.package_changes);
							// Kept for the error report.
							this.missing_packages = { version: to_version, packages: missing };
							dom.content(missing_notice, this.renderMissingPackages(missing, to_version, reason));
						});
				};

				let mapdata = {
					request: {
						profile,
						version: candidates[0][0],
						packages: Object.keys(packages).sort(),
					},
				};

				let map = new form.JSONMap(mapdata, '');

				s = map.section(
					form.NamedSection,
					'request',
					'',
					'',
					_('Use defaults for the safest update')
				);
				o = s.option(form.ListValue, 'version', _('Select firmware version'));
				for (let candidate of candidates) {
					if (candidate[0] == version && candidate[1] == revision) {
						o.value(
							candidate[0],
							_('[installed] %s').format(
								candidate[1]
									? `${candidate[0]} - ${candidate[1]}`
									: candidate[0]
							)
						);
					} else {
						o.value(
							candidate[0],
							candidate[1] ? `${candidate[0]} - ${candidate[1]}` : candidate[0]
						);
					}
				}
				let branches = null;
				o.onchange = (ev, section_id, value) => {
					selection = { ...selection, version: value };
					updateNotices(branches);
				};

				if (advanced_mode == 1) {
					o = s.option(form.Value, 'profile', _('Board Name / Profile'));
					o = s.option(form.DynamicList, 'packages', _('Packages'));
					o.onchange = (ev, section_id, value) => {
						selection = { ...selection, packages: L.toArray(value) };
						updateNotices(branches);
					};
				}

				Promise.all([
					L.resolveDefault(map.render()),
					overview,
				]).then(([form_rendered, overview]) => {
					this.repository_allow_list = L.toArray(overview?.server?.repository_allow_list);
					branches = overview?.branches;
					updateNotices(branches);

					ui.showModal(_('New firmware upgrade available'), [
						E(
							'p',
							_('Currently running: %s - %s').format(
								version,
								revision
							)
						),
						form_rendered,
						repositories_notice,
						missing_notice,
						E('div', { class: 'right' }, [
							E('div', { class: 'btn', click: ui.hideModal }, _('Cancel')),
							' ',
							E(
								'button',
								{
									class: 'btn cbi-button cbi-button-positive important',
									click: ui.createHandlerFn(this, function () {
										map.save().then(() => {
											// For the error report: the shown result, if it
											// matches what is requested now.
											const checked = this.missing_packages;
											const requested = L.toArray(mapdata.request.packages);
											this.requested_missing = checked?.version == mapdata.request.version
												? { version: checked.version, packages: checked.packages.filter((name) => requested.includes(name)) }
												: null;

											this.applyPackageChanges({
												url,
												target,
												version:  mapdata.request.version,
												packages: mapdata.request.packages,
											}).then((packages) => {
												const content = {
													...firmware,
													packages: packages,
													version: mapdata.request.version,
													profile: mapdata.request.profile
												};
												this.addCustomRepositories(content, version);
												this.pollFn = L.bind(function () {
													this.handleRequest(url, true, content, data, firmware);
												}, this);
												poll.add(this.pollFn, 5);
												poll.start();
											})
											.catch(error => {
											    ui.addNotification(null, E('p', error.message));
											    ui.hideModal();
											});
										});
									}),
								},
								_('Request firmware image')
							),
						]),
					]);
				});
			} else {
				ui.showModal(_('No upgrade available'), [
					E(
						'p',
						_('The device runs the latest firmware version %s - %s').format(
							version,
							revision
						)
					),
					E('div', { class: 'right' }, [
						E('button', { class: 'btn', click: ui.hideModal }, _('Close')),
					]),
				]);
			}
		});
	},

	load: async function () {
		const config = uci.load('attendedsysupgrade');
		const promises = await Promise.all([
			L.resolveDefault(callPackagelist(), {}),
			L.resolveDefault(callSystemBoard(), {}),
			L.resolveDefault(fs.stat('/sys/firmware/efi'), null),
			config,
			config.then(() => get_custom_repositories(get_repositories_mode())),
		]);
		this.custom_repositories = promises[4];
		this.repositories_mode = get_repositories_mode();
		const data = {
			system_board: promises[1],
			advanced_mode: uci.get_first('attendedsysupgrade', 'client', 'advanced_mode') || 0,
			url: uci.get_first('attendedsysupgrade', 'server', 'url').replace(/\/+$/, ''),
			branch: get_branch(promises[1].release.version),
			revision: promises[1].release.revision,
			efi: promises[2] != null,
			rebuilder: uci.get_first('attendedsysupgrade', 'server', 'rebuilder'),
		};
		const firmware = {
			client: 'luci/' + promises[0].packages['luci-app-attendedsysupgrade'],
			packages: promises[0].packages,
			// A board can lack a name, for example x86 without DMI data.
			// owut uses this profile then, too.
			profile: promises[1].board_name ?? 'generic',
			target: promises[1].release.target,
			version: promises[1].release.version,
			diff_packages: true,
			filesystem: promises[1].rootfs_type,

			// If the user has changed the rootfs partition size via owut,
			// then make sure to keep new image the same size.  A null value
			// is interpreted by the ASU server as "default".
			rootfs_size_mb: uci.get('attendedsysupgrade', 'owut', 'rootfs_size'),
		};
		return [data, firmware];
	},

	render: function (response) {
		const data = response[0];
		const firmware = response[1];
		const mode_supported = supported_repositories_modes.includes(this.repositories_mode);

		return E('p', [
			E('h2', _('Attended Sysupgrade')),
			E(
				'p',
				_(
					'The attended sysupgrade service allows to upgrade vanilla and custom firmware images easily.'
				)
			),
			E(
				'p',
				_(
					'This is done by building a new firmware on demand via an online service.'
				)
			),
			E(
				'p',
				_('Currently running: %s - %s').format(
					firmware.version,
					data.revision
				)
			),
			mode_supported ? '' : E('div', { class: 'alert-message error' }, [
				E('p', _('The repositories mode "%h" is not supported, so no upgrade can be requested. Choose another mode in the %s.').format(
					this.repositories_mode, '<a href="%h">%h</a>'.format(
						L.url('admin/system/attendedsysupgrade/configuration'),
						_('Configuration')))),
			]),
			E(
				'button',
				{
					class: 'btn cbi-button cbi-button-positive important',
					click: ui.createHandlerFn(this, this.handleCheck, data, firmware),
					disabled: mode_supported ? null : true,
				},
				_('Search for firmware upgrade')
			),
		]);
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,
});
