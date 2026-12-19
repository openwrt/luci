'use strict';

import * as ssh from 'remote-target.ssh';

export function handle(ip, user, method, parsedParams, buildBootstrapShellPrefix, opts) {
	let p = parsedParams.path;
	let writeOpts = { ...opts, allowFallback: false };

	if ((method == 'stat' || method == 'lstat') && type(p) == 'string') {
		let qp = ssh.shellQuote(p);
		let existsExpr = (method == 'lstat') ? `[ -L ${qp} ] || [ -e ${qp} ]` : `[ -e ${qp} ]`;
		let statCmd =
			`if ${existsExpr}; then ` +
				`t=file; [ -L ${qp} ] && [ "${method}" = "lstat" ] && t=symlink || ` +
				`{ [ -d ${qp} ] && t=directory; [ -c ${qp} ] && t=char; [ -b ${qp} ] && t=block; [ -p ${qp} ] && t=fifo; [ -S ${qp} ] && t=socket; }; ` +
				`sz=$(wc -c < ${qp} 2>/dev/null || echo 0); ` +
				`printf '%s\\t%s\\n' "$t" "$sz"; ` +
			`else printf 'NOTFOUND\\n'; fi`;
		let raw = trim(ssh.run(ip, user, statCmd, null, opts));
		if (raw == 'NOTFOUND' || !length(raw))
			return { _ubus_error: 4 };
		let cols = split(raw, '\t');
		return {
			path: p,
			type: cols[0] || 'file',
			size: int(cols[1] || 0),
			mode: (cols[0] == 'directory') ? 16877 : 33261
		};
	}

	if (method == 'read' && type(p) == 'string') {
		let qp = ssh.shellQuote(p);
		let readCmd = parsedParams.base64
			? `[ -r ${qp} ] && base64 ${qp}`
			: `[ -r ${qp} ] && cat ${qp}`;
		let raw = ssh.run(ip, user, readCmd, null, opts);
		return length(raw) > 0 ? { data: raw } : { _ubus_error: 4 };
	}

	if (method == 'write' && type(p) == 'string' && type(parsedParams.data) == 'string') {
		let qp = ssh.shellQuote(p);
		let qd = ssh.shellQuote(parsedParams.data);
		let writeCmd = parsedParams.base64
			? `printf '%s' ${qd} | base64 -d > ${qp}`
			: `printf '%s' ${qd} > ${qp}`;
		ssh.run(ip, user, writeCmd, null, writeOpts);
		return { code: 0 };
	}

	if (method == 'remove' && type(p) == 'string') {
		ssh.run(ip, user, `rm -f ${ssh.shellQuote(p)}`, null, writeOpts);
		return { code: 0 };
	}

	if (method == 'exec') {
		let execCmdName = parsedParams.command;
		let execParams = [ ...(parsedParams.params ?? []) ];
		let bootstrapPrefix = '';

		if (execCmdName == '/sbin/sysupgrade' &&
		    ('-n' in execParams) &&
		    parsedParams.preserve_access !== false &&
		    length(execParams) >= 1 &&
		    execParams[length(execParams) - 1] == '/tmp/firmware.bin') {
			bootstrapPrefix = buildBootstrapShellPrefix();
			splice(execParams, length(execParams) - 1, 0, '-f', '/tmp/remote-target-bootstrap.tar.gz');
		}

		let execParts = [ ssh.shellQuote(execCmdName) ];
		for (let arg in execParams)
			push(execParts, ssh.shellQuote(arg));
		let execCmd = `${bootstrapPrefix}${join(' ', execParts)} 2>&1; printf '\\n__RC__%d' $?`;
		let raw = ssh.run(ip, user, execCmd, null, writeOpts);
		let idx = rindex(raw, '\n__RC__');
		if (idx >= 0) {
			let stdout = substr(raw, 0, idx);
			let code = int(substr(raw, idx + 7));
			return { code, stdout };
		}
		return { code: 0, stdout: raw };
	}

	return {};
};
