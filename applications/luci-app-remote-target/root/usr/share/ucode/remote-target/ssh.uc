'use strict';

import { access, chmod, lstat, mkdir, mkdtemp, popen, readfile, stat, unlink, writefile } from 'fs';

function resolveSshDir() {
	let home = trim(getenv('HOME') ?? '');
	if (!length(home) || home == '/') {
		let p = popen('awk -F: -v u="$(id -un)" \'$1 == u { print $6; exit }\' /etc/passwd 2>/dev/null', 'r');
		home = trim(p?.read('all') ?? '');
		p?.close();
	}
	if (!length(home) || home == '/')
		home = '/root';

	let sshDir = `${home}/.ssh`;
	if (!access(sshDir))
		mkdir(sshDir, 0700);

	if (stat(sshDir)?.type == 'directory')
		return { home, dir: sshDir };

	return { home: '/etc/remote-target', dir: '/etc/remote-target' };
}

const RESOLVED = resolveSshDir();
export const USER_HOME = RESOLVED.home;
export const DIR = RESOLVED.dir;
const KEY_FILE = `${DIR}/id_ed25519_remote_target`;
const KEY_RSA = `${DIR}/id_rsa_dropbear_remote_target`;
const KEY_RSA_OPENSSH = `${DIR}/id_rsa_remote_target`;
const KNOWN_HOSTS = `${DIR}/known_hosts_remote_target`;

let tmpDir = null;

function getTmpDir() {
	if (tmpDir && stat(tmpDir)?.type == 'directory')
		return tmpDir;

	tmpDir = mkdtemp('/tmp/remote-target.XXXXXX');
	if (tmpDir)
		chmod(tmpDir, 0700);

	return tmpDir || DIR;
}

export function shellQuote(str) {
	return "'" + join("'\\''", split(`${str ?? ''}`, "'")) + "'";
}

function probeSshCapabilities() {
	let p = popen('ssh -V 2>&1', 'r');
	let ver = p ? (p.read('all') ?? '') : '';
	p?.close();

	let isOpenSsh = index(ver, 'OpenSSH') >= 0;
	let openSshHasRsa = false;
	let openSshNoPqWarn = false;

	if (isOpenSsh) {
		let q = popen('ssh -Q HostKeyAlgorithms 2>/dev/null', 'r');
		let algos = q ? (q.read('all') ?? '') : '';
		q?.close();
		openSshHasRsa = index(split(trim(algos), '\n'), 'ssh-rsa') >= 0;
		let w = popen('ssh -G -o WarnWeakCrypto=no localhost >/dev/null 2>&1 && echo yes', 'r');
		openSshNoPqWarn = trim(w?.read('all') ?? '') == 'yes';
		w?.close();
	}

	let hasDbclient = access('/usr/bin/dbclient', 'x');
	let dbclientHasRsa = false;
	if (hasDbclient || !isOpenSsh) {
		let bin = hasDbclient ? '/usr/bin/dbclient' : '$(command -v ssh)';
		// Dropbear compiled without DROPBEAR_RSA_SHA1 omits ssh-rsa from its binary strings
		let s = popen(`grep -aq 'ssh-rsa' ${bin} 2>/dev/null && echo yes`, 'r');
		dbclientHasRsa = trim(s?.read('all') ?? '') == 'yes';
		s?.close();
	}

	return {
		isOpenSsh,
		openSshHasRsa,
		openSshNoPqWarn,
		hasDbclient,
		dbclientHasRsa,
		canConnectLegacyRsa: openSshHasRsa || dbclientHasRsa
	};
}

export const CAPS = probeSshCapabilities();

function ensureKeysFile(path, keyType, useOpenSshFormat) {
	if (access(path)) {
		let raw = readfile(path) ?? '';
		let isPemOrOpenSsh = index(raw, '-----BEGIN ') == 0;
		if (useOpenSshFormat != isPemOrOpenSsh) {
			unlink(path);
			unlink(`${path}.pub`);
		}
	}

	if (!access(path)) {
		let genCmd = useOpenSshFormat
			? `ssh-keygen -t ${keyType} ${keyType == 'rsa' ? '-b 2048' : ''} -N '' -f ${shellQuote(path)}`
			: `dropbearkey -t ${keyType} ${keyType == 'rsa' ? '-s 2048' : ''} -f ${shellQuote(path)}`;

		system(`${genCmd} >/dev/null 2>&1`);
		if (access(path))
			chmod(path, 0600);
	}
}

export function validateTarget(ip, user) {
	if (type(ip) != 'string' || !length(ip) || length(ip) > 253)
		return 'Invalid or missing target host';

	// Reject leading dashes (prevents SSH option injection)
	if (index(ip, '-') == 0)
		return 'Invalid target host';

	// Validate IPv4, IPv6 (hex/colons/zone-id), or RFC-1123 hostname
	let isIpv4 = match(ip, /^(\d{1,3}\.){3}\d{1,3}$/);
	let isIpv6 = match(ip, /^[0-9a-fA-F:]+(%[a-zA-Z0-9_.-]+)?$/) && index(ip, ':') >= 0;
	let isHost = match(ip, /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/);

	if (!isIpv4 && !isIpv6 && !isHost)
		return 'Invalid target IP or hostname';

	if (type(user) != 'string' || !match(user, /^[a-z_][a-z0-9_-]*$/) || length(user) > 32)
		return 'Invalid username';

	return null;
}

export function ensureKeys() {
	if (!access(DIR))
		mkdir(DIR, 0700);

	// Primary modern Ed25519 key (OpenWrt 21.02+)
	ensureKeysFile(KEY_FILE, 'ed25519', CAPS.isOpenSsh);

	// Generate a single legacy RSA key matching the active legacy transport
	if (CAPS.isOpenSsh && CAPS.openSshHasRsa)
		ensureKeysFile(KEY_RSA_OPENSSH, 'rsa', true);
	else if (CAPS.hasDbclient && CAPS.dbclientHasRsa)
		ensureKeysFile(KEY_RSA, 'rsa', false);
}

let sshSeq = 0;

function scanHostKeys(ip) {
	ensureKeys();

	if (!CAPS.isOpenSsh)
		return { error: 'OpenSSH client is required on host to inspect SSH host keys' };

	let tmp = sprintf('%s/.hostkeys.%d', getTmpDir(), ++sshSeq);
	unlink(tmp);

	let qIp = shellQuote(ip);
	let qTmp = shellQuote(tmp);
	let rsaOpt = CAPS.openSshHasRsa ? '-o HostKeyAlgorithms=+ssh-rsa ' : '';

	system(sprintf(
		'timeout -s KILL 6 ssh -T -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=%s -o GlobalKnownHostsFile=/dev/null %s-o ConnectTimeout=5 -o PreferredAuthentications=none %s </dev/null >/dev/null 2>&1',
		qTmp, rsaOpt, qIp
	));

	let output = readfile(tmp) ?? '';
	unlink(tmp);

	// Fallback to dbclient when OpenSSH lacks legacy ssh-rsa support (e.g. OpenWrt 19.07)
	if (!length(trim(output)) && CAPS.hasDbclient && CAPS.dbclientHasRsa) {
		let tmpHome = sprintf('%s/.dbhome.%d', getTmpDir(), ++sshSeq);
		let tmpSsh = `${tmpHome}/.ssh`;
		mkdir(tmpHome, 0700);
		mkdir(tmpSsh, 0700);

		system(sprintf(
			'HOME=%s timeout -s KILL 6 /usr/bin/dbclient -y -T %s true </dev/null >/dev/null 2>&1',
			shellQuote(tmpHome), qIp
		));

		output = readfile(`${tmpSsh}/known_hosts`) ?? '';
		unlink(`${tmpSsh}/known_hosts`);
		system(sprintf('rm -rf %s', shellQuote(tmpHome)));
	}

	let keys = [];
	for (let line in split(trim(output), '\n')) {
		let fields = split(trim(line), /\s+/);
		if (length(fields) < 3 ||
		    !match(fields[1], /^(ssh-ed25519|ecdsa-sha2-[A-Za-z0-9-]+|ssh-rsa)$/) ||
		    !match(fields[2], /^[A-Za-z0-9+\/]+={0,2}$/))
			continue;

		let duplicate = false;
		for (let key in keys) {
			if (key.keytype == fields[1] && key.blob == fields[2]) {
				duplicate = true;
				break;
			}
		}

		if (!duplicate)
			push(keys, {
				keytype: fields[1],
				blob: fields[2],
				line: sprintf('%s %s %s', ip, fields[1], fields[2])
			});
	}

	if (!length(keys))
		return { error: sprintf('No SSH host key was returned by %s', ip) };

	let tmpContents = '';
	for (let key in keys) {
		if (length(tmpContents))
			tmpContents += '\n';
		tmpContents += key.line;
	}
	if (writefile(tmp, tmpContents + '\n') == null) {
		unlink(tmp);
		return { error: 'Failed to store temporary SSH host keys' };
	}
	chmod(tmp, 0600);

	let fp = popen(`ssh-keygen -E sha256 -lf ${qTmp} 2>/dev/null`, 'r');
	let fingerprints = fp ? (fp.read('all') ?? '') : '';
	fp?.close();
	unlink(tmp);

	let result = [];
	for (let line in split(trim(fingerprints), '\n')) {
		let fields = split(trim(line), /\s+/);
		let fingerprint = null;
		for (let field in fields) {
			if (match(field, /^SHA256:[A-Za-z0-9+\/]+$/)) {
				fingerprint = field;
				break;
			}
		}

		if (fingerprint)
			push(result, { fingerprint, keytype: keys[length(result)]?.keytype });
	}

	if (length(result) != length(keys))
		return { error: 'Failed to calculate SSH host key fingerprints' };

	return { keys, fingerprints: result };
}

function getKnownHostKeys(ip, path) {
	let known = [];
	for (let line in split(trim(readfile(path ?? KNOWN_HOSTS) ?? ''), '\n')) {
		let fields = split(trim(line), /\s+/);
		if (length(fields) >= 3 && fields[0] == ip)
			push(known, sprintf('%s %s', fields[1], fields[2]));
	}

	return known;
}

function sameHostKeys(a, b) {
	if (length(a) != length(b))
		return false;

	for (let item in a) {
		let found = false;
		for (let other in b) {
			if (item == other) {
				found = true;
				break;
			}
		}
		if (!found)
			return false;
	}

	return true;
}

export function getHostKey(ip) {
	let err = validateTarget(ip, 'root');
	if (err)
		return { error: err };

	let scanned = scanHostKeys(ip);
	if (scanned.error)
		return scanned;

	let knownKeys = getKnownHostKeys(ip);
	let scannedKeys = [];
	for (let key in scanned.keys)
		push(scannedKeys, sprintf('%s %s', key.keytype, key.blob));
	let trusted = sameHostKeys(knownKeys, scannedKeys);

	return {
		trusted,
		changed: length(knownKeys) > 0 && !trusted,
		fingerprints: scanned.fingerprints
	};
}

export function trustHostKey(ip, fingerprintsJson) {
	let err = validateTarget(ip, 'root');
	if (err)
		return { error: err };

	let requested;
	try {
		requested = json(fingerprintsJson);
	} catch (e) {
		return { error: 'Invalid SSH host key confirmation' };
	}

	if (type(requested) != 'array' || !length(requested) || length(requested) > 8)
		return { error: 'Invalid SSH host key confirmation' };
	for (let fingerprint in requested) {
		if (type(fingerprint) != 'string' || !match(fingerprint, /^SHA256:[A-Za-z0-9+\/]+$/))
			return { error: 'Invalid SSH host key confirmation' };
	}

	let scanned = scanHostKeys(ip);
	if (scanned.error)
		return scanned;

	let current = [];
	for (let key in scanned.fingerprints)
		push(current, key.fingerprint);
	if (!sameHostKeys(requested, current))
		return { error: sprintf('SSH host key for %s changed during confirmation; scan again', ip) };

	let retained = [];
	for (let line in split(trim(readfile(KNOWN_HOSTS) ?? ''), '\n')) {
		let fields = split(trim(line), /\s+/);
		if (length(fields) >= 3 && fields[0] != ip)
			push(retained, trim(line));
	}
	for (let key in scanned.keys)
		push(retained, key.line);

	let contents = join("\n", retained) + "\n";
	if (writefile(KNOWN_HOSTS, contents) == null)
		return { error: 'Failed to save SSH host key' };
	chmod(KNOWN_HOSTS, 0600);

	return { ok: true };
}

function diagnoseSshError(stderr, target) {
	let err = stderr ?? '';

	// Case 1: Local OpenSSH 10.x / modern Dropbear rejected legacy ssh-rsa host key
	if (match(err, /no matching host key type found.*ssh-rsa|No matching algo hostkey|order_hostkeyalgs: no algorithms matched/i) ||
	    (match(err, /Connection closed by .* port 22/) && !CAPS.canConnectLegacyRsa)) {
		if (!CAPS.canConnectLegacyRsa) {
			return `Target ${target} only supports legacy SHA-1 (ssh-rsa) host keys (e.g. OpenWrt 19.07 / old Gluon), ` +
			       `which are disabled in this host's SSH client. Either upgrade the target firmware, or rebuild ` +
			       `Dropbear on this host with CONFIG_DROPBEAR_RSA_SHA1=y.`;
		}
		return `Target ${target} uses a legacy ssh-rsa host key. Ensure the target is using an ssh-rsa authorized key ` +
		       `(OpenWrt 19.07 Dropbear does not support ssh-ed25519 keys).`;
	}

	// Case 2: Target rejected authentication (wrong password or unauthorized public key)
	if (match(err, /Permission denied|Remote closed the connection|exited: Interrupted/i)) {
		return `Authentication failed on ${target}. Check the password or verify that this host's public key is in ` +
		       `/etc/dropbear/authorized_keys on the target (note: OpenWrt 19.07 targets require an ssh-rsa key).`;
	}

	// Case 3: Host key changed (e.g. reflashed router or reused DHCP IP)
	if (match(err, /REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/)) {
		return `SSH host key for ${target} is not trusted or has changed. Verify its fingerprint before trusting it.`;
	}

	return trim(err) || `SSH connection to ${target} failed.`;
}

function readPublicKey(path) {
	if (!access(path))
		return '';

	if (access(`${path}.pub`))
		return trim(readfile(`${path}.pub`) ?? '');

	let p = popen(`dropbearkey -y -f ${shellQuote(path)} 2>/dev/null | grep '^ssh-'`, 'r');
	let pubkey = trim(p?.read('all') ?? '');
	p?.close();
	return pubkey;
}

export function getPublicKeys() {
	ensureKeys();
	let rsaPub = '';
	if (CAPS.isOpenSsh && CAPS.openSshHasRsa)
		rsaPub = readPublicKey(KEY_RSA_OPENSSH);
	else if (CAPS.hasDbclient && CAPS.dbclientHasRsa)
		rsaPub = readPublicKey(KEY_RSA);

	return {
		pubkey: readPublicKey(KEY_FILE),
		rsa_pubkey: rsaPub,
		can_connect_legacy_rsa: CAPS.canConnectLegacyRsa
	};
}

function getDbclientHome() {
	let dbHome = `${getTmpDir()}/dbhome`;
	let dbSsh = `${dbHome}/.ssh`;
	if (!access(dbHome))
		mkdir(dbHome, 0700);
	if (!access(dbSsh))
		mkdir(dbSsh, 0700);

	let kh = readfile(KNOWN_HOSTS) ?? '';
	let targetKh = `${dbSsh}/known_hosts`;
	if (readfile(targetKh) != kh) {
		writefile(targetKh, kh);
		chmod(targetKh, 0600);
	}
	return dbHome;
}

function getControlDir() {
	let cmDir = '/tmp/remote-target-cm';
	let st = lstat(cmDir);

	if (!st) {
		if (!mkdir(cmDir, 0700))
			return null;
		st = lstat(cmDir);
	}

	if (!st || st.type != 'directory' || st.uid != 0 || (st.mode & 0777) != 0700)
		return null;

	return cmDir;
}

export function getExecPrefix(useLegacyRsa, timeoutSec) {
	let tSec = timeoutSec || 6;
	let base = `HOME=${shellQuote(USER_HOME)} timeout -s KILL ${tSec}`;
	let cmDir = getControlDir();
	let cmOpts = cmDir
		? ` -o ControlMaster=auto -o ControlPath=${shellQuote(`${cmDir}/cm-%C`)} -o ControlPersist=60`
		: '';
	let pqOpt = CAPS.openSshNoPqWarn ? ' -o WarnWeakCrypto=no' : '';
	let openSshOpts = `-T -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=${shellQuote(KNOWN_HOSTS)} -o GlobalKnownHostsFile=/dev/null${pqOpt}${cmOpts}`;

	if (useLegacyRsa) {
		if (CAPS.isOpenSsh && CAPS.openSshHasRsa)
			return `${base} ssh ${openSshOpts} -o ConnectTimeout=5 -o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedAlgorithms=+ssh-rsa -i ${shellQuote(KEY_FILE)} -i ${shellQuote(KEY_RSA_OPENSSH)}`;
		if (CAPS.hasDbclient && CAPS.dbclientHasRsa)
			return `HOME=${shellQuote(getDbclientHome())} timeout -s KILL ${tSec} /usr/bin/dbclient -i ${shellQuote(KEY_RSA)}`;
	}

	if (CAPS.isOpenSsh)
		return `${base} ssh ${openSshOpts} -o ConnectTimeout=3 -i ${shellQuote(KEY_FILE)}`;

	return `HOME=${shellQuote(getDbclientHome())} timeout -s KILL ${tSec} ssh -i ${shellQuote(KEY_FILE)}`;
}

export function formatFailure(stderr, target) {
	let diag = diagnoseSshError(stderr, target);
	if (!CAPS.canConnectLegacyRsa && index(diag, 'CONFIG_DROPBEAR_RSA_SHA1') >= 0) {
		return {
			code: 'dropbear_legacy_algo',
			error: diag
		};
	}
	return { error: diag };
}

export function exec(ip, user, remoteCmd, opts) {
	opts = opts || {};
	ensureKeys();

	let useLegacy = !!opts.useLegacy;
	let timeout = opts.timeout || 6;
	let qTarget = shellQuote(`${user}@${ip}`);
	let qCmd = shellQuote(remoteCmd);

	let runOnce = (legacyMode) => {
		let id = ++sshSeq;
		let prefix = getExecPrefix(legacyMode, timeout);
		let useOpenSsh = (legacyMode && CAPS.isOpenSsh && CAPS.openSshHasRsa) || (!legacyMode && CAPS.isOpenSsh);
		let cmDir = useOpenSsh ? getControlDir() : null;
		if (cmDir) {
			let lockFile = `${cmDir}/lock-${legacyMode ? 'rsa' : 'std'}-${replace(ip, /[^a-zA-Z0-9._-]/g, '_')}`;
			system(`flock -w 8 ${shellQuote(lockFile)} ${prefix} ${qTarget} true </dev/null >/dev/null 2>&1`);
		}
		let tdir = getTmpDir();
		let outFile = `${tdir}/.ssh-out.${id}`;
		let errFile = `${tdir}/.ssh-err.${id}`;
		let baseCmd = `${prefix} ${qTarget} ${qCmd} >${shellQuote(outFile)} 2>${shellQuote(errFile)}`;
		let rc;

		if (opts.stdinData != null) {
			let p = popen(baseCmd, 'w');
			if (!p) {
				unlink(outFile);
				unlink(errFile);
				return { rc: -1, stdout: '', stderr: 'Failed to open SSH stream' };
			}
			p.write(opts.stdinData);
			rc = p.close();
		} else {
			rc = system(`${baseCmd} </dev/null`);
		}

		let stdout = readfile(outFile) ?? '';
		let stderr = readfile(errFile) ?? '';
		unlink(outFile);
		unlink(errFile);

		rc = rc ?? 1;
		if (rc == 0 && match(stderr, /exited: Interrupted/i))
			rc = 255;

		return { rc, stdout, stderr };
	};

	let res = runOnce(useLegacy);

	// Automatically retry with legacy RSA if primary Ed25519 handshake/auth fails
	if (res.rc == 255 && !useLegacy && opts.allowFallback !== false && CAPS.canConnectLegacyRsa) {
		let fb = runOnce(true);
		if (fb.rc == 0) {
			fb.usedLegacy = true;
			return fb;
		}
		if (length(fb.stderr) > length(res.stderr))
			res = fb;
	}

	return res;
}

export function run(ip, user, cmd, errOut, opts) {
	user = user || 'root';
	if (validateTarget(ip, user))
		return '';

	let res = exec(ip, user, 'sh', { ...(opts ?? {}), stdinData: `${cmd}\n`, timeout: opts?.timeout ?? 6 });
	if (errOut) {
		errOut.stderr = res.stderr;
		errOut.usedLegacy = res.usedLegacy;
	}
	return (res.rc == 0) ? trim(res.stdout) : '';
}

export function authorize(ip, user, pw) {
	user = user || 'root';
	pw = pw ?? '';

	let err = validateTarget(ip, user);
	if (err)
		return { error: err };

	let keys = getPublicKeys();
	let known = getKnownHostKeys(ip);
	let targetIsLegacyRsa = length(known) > 0;
	for (let entry in known) {
		if (index(entry, 'ssh-rsa ') != 0) {
			targetIsLegacyRsa = false;
			break;
		}
	}

	let selectedKey = targetIsLegacyRsa ? keys.rsa_pubkey : keys.pubkey;
	if (!selectedKey) {
		return {
			error: targetIsLegacyRsa
				? 'No local RSA public key available for legacy ssh-rsa target'
				: 'Failed to read local Ed25519 public key'
		};
	}

	let qKey = shellQuote(selectedKey);
	let keyStmts = [
		`{ grep -qxF ${qKey} "$dir/authorized_keys" || { [ ! -s "$dir/authorized_keys" ] || [ -z "$(tail -c 1 "$dir/authorized_keys")" ] || printf '\\n' >> "$dir/authorized_keys"; printf '%s\\n' ${qKey} >> "$dir/authorized_keys"; }; }`
	];

	let installFn = `install_keys() { dir="$1"; mkdir -p "$dir" && chmod 700 "$dir" && touch "$dir/authorized_keys" && chmod 600 "$dir/authorized_keys" && ${join(' && ', keyStmts)}; }`;
	let authCmd = (user == 'root')
		? `${installFn}; install_keys ~/.ssh && { [ ! -d /etc/dropbear ] || install_keys /etc/dropbear; }`
		: `${installFn}; install_keys ~/.ssh`;

	let errFile = `${getTmpDir()}/.remote-target-auth.${++sshSeq}`;
	let qTarget = shellQuote(`${user}@${ip}`);
	let qAuthCmd = shellQuote(authCmd);

	let runAuth = (useDbclientFallback) => {
		let shellCmd;
		if (CAPS.isOpenSsh && !useDbclientFallback) {
			let askpass = `${getTmpDir()}/askpass.sh`;
			if (!access(askpass)) {
				writefile(askpass, "#!/bin/sh\nprintf '%s\\n' \"$REMOTE_TARGET_PW\"\n");
				chmod(askpass, 0700);
			}
			let rsaOpt = CAPS.openSshHasRsa
				? '-o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedAlgorithms=+ssh-rsa '
				: '';
			shellCmd = `IFS= read -r REMOTE_TARGET_PW; export REMOTE_TARGET_PW; SSH_ASKPASS=${shellQuote(askpass)} SSH_ASKPASS_REQUIRE=force DISPLAY=none exec timeout -s KILL 8 ssh -o StrictHostKeyChecking=yes -o UserKnownHostsFile=${shellQuote(KNOWN_HOSTS)} -o GlobalKnownHostsFile=/dev/null ${rsaOpt}-o ConnectTimeout=5 -o PubkeyAuthentication=no ${qTarget} ${qAuthCmd} </dev/null >${shellQuote(errFile)} 2>&1`;
		} else {
			let bin = useDbclientFallback ? '/usr/bin/dbclient' : 'ssh';
			shellCmd = `IFS= read -r DROPBEAR_PASSWORD; export DROPBEAR_PASSWORD; export HOME=${shellQuote(getDbclientHome())}; exec timeout -s KILL 8 ${bin} ${qTarget} ${qAuthCmd} </dev/null >${shellQuote(errFile)} 2>&1`;
		}

		let p = popen(shellCmd, 'w');
		if (!p) {
			unlink(errFile);
			return { rc: -1, stderr: 'Failed to execute SSH process' };
		}

		p.write(`${pw}\n`);
		let rc = p.close();
		let stderr = readfile(errFile) ?? '';
		unlink(errFile);
		return { rc, stderr };
	};

	let res = runAuth(false);
	let usedLegacy = false;

	// Retry with dbclient if OpenSSH lacks ssh-rsa support and dbclient supports it
	if (res.rc != 0 && CAPS.isOpenSsh && !CAPS.openSshHasRsa && CAPS.hasDbclient && CAPS.dbclientHasRsa) {
		let fb = runAuth(true);
		if (fb.rc == 0) {
			res = fb;
			usedLegacy = true;
		} else if (length(fb.stderr) > length(res.stderr)) {
			res = fb;
		}
	}

	if (res.rc == 0)
		return usedLegacy ? { ok: true, usedLegacy: true } : { ok: true };

	if (res.rc == -9 || res.rc == 137 || res.rc == 124)
		return { error: `Connection timed out for ${user}@${ip}` };

	return formatFailure(res.stderr, `${user}@${ip}`);
}
