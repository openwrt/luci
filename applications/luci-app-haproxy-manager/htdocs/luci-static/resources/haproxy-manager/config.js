'use strict';
'require baseclass';

var sections = /^(global|defaults|frontend|backend|listen|peers|resolvers|userlist|mailers|program|cache|ring|log-forward|fcgi-app|http-errors|crt-store|traces|acme|ssl-default-bind|ssl-default-server)$/;
var proxySections = /^(frontend|backend|listen)$/;
var name = /^[A-Za-z0-9_.:-]+$/;
var domain = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.?$/i;
var hostFetch = /^(?:hdr\(host\)|req\.hdr\(host\))(?:,host_only)?$/;
var sniFetch = /^(?:req\.ssl_sni|req_ssl_sni)$/;

function lex(line) {
	var tokens = [];
	var pattern = /[^\t #]+/g;
	var match;
	var input = line.split('#', 1)[0];

	// Only plain HAProxy words are editable. Keep quoted and escaped lines opaque.
	if (/['"\\$]/.test(input))
		return [];

	while ((match = pattern.exec(input)) != null)
		tokens.push({ value: match[0], from: match.index, to: pattern.lastIndex });

	return tokens;
}

function splitLines(source) {
	var lines = [];
	var pattern = /([^\r\n]*)(\r\n|\n|\r|$)/g;
	var match;

	while ((match = pattern.exec(source)) && match[0].length) {
		var line = match[1];
		var tokens = lex(line);
		var keyword = line.match(/^[ \t]*([a-z][a-z0-9_-]*)(?=[ \t#]|$)/);
		lines.push({
			text: line,
			start: match.index,
			end: pattern.lastIndex,
			number: lines.length + 1,
			keyword: keyword ? keyword[1] : '',
			tokens: tokens,
			words: tokens.map(function(token) { return token.value; })
		});
	}

	return lines;
}

function readSections(lines) {
	var result = [];
	var current;
	lines.forEach(function(line) {
		if (sections.test(line.keyword)) {
			current = { type: line.keyword, name: line.words[1] || '', header: line, lines: [] };
			result.push(current);
		}
		else if (current) {
			current.lines.push(line);
		}
	});
	return result;
}

function directives(section, keyword) {
	return section.lines.filter(function(line) { return line.keyword === keyword; });
}

function endpoint(value) {
	var parts = String(value || '').match(/^(\[[0-9a-f:.]+\]|[A-Za-z0-9_.-]+):(\d{1,5})$/i);
	if (parts && +parts[2] >= 1 && +parts[2] <= 65535)
		return { host: parts[1].replace(/^\[|\]$/g, ''), port: parts[2] };
	return null;
}

function formatEndpoint(address) {
	var host = String(address.host || '').trim().replace(/^\[|\]$/g, '');
	var port = String(address.port || '').trim();
	var value = (host.includes(':') ? '[' + host + ']' : host) + ':' + port;
	return endpoint(value) ? value : null;
}

function domainsAt(line, from, to) {
	var values = line.words.slice(from, to);
	if (!values.length || !values.every(function(value) { return domain.test(value); }))
		return null;
	return {
		values: values,
		from: line.start + line.tokens[from].from,
		to: line.start + line.tokens[to - 1].to
	};
}

function ruleDomains(section, line) {
	var words = line.words;
	if (words[2] !== 'if')
		return null;

	if (words[3] === '{' && words[words.length - 1] === '}' && words[5] === '-i') {
		var span = domainsAt(line, 6, words.length - 1);
		var protocol = hostFetch.test(words[4]) ? 'http' : sniFetch.test(words[4]) ? 'tls' : null;
		return span && protocol && { protocol: protocol, span: span, editable: true };
	}

	if (words.length !== 4 || !name.test(words[3]))
		return null;

	var aclName = words[3];
	var definitions = directives(section, 'acl');
	var acls = definitions.filter(function(candidate) {
		// Include opaque definitions of the same ACL in the ambiguity check.
		return candidate.text.trim().split(/[ \t]+/)[1] === aclName;
	});
	if (acls.length !== 1)
		return null;

	var acl = acls[0];
	var fetch = acl.words[2];
	if (acl.words[3] !== '-i' || (!hostFetch.test(fetch) && !sniFetch.test(fetch)))
		return null;

	var values = domainsAt(acl, 4, acl.words.length);
	if (!values)
		return null;

	var references = section.lines.filter(function(candidate) {
		return candidate !== line && candidate !== acl &&
			candidate.text.split(/[^A-Za-z0-9_.:-]+/).includes(aclName);
	});
	return {
		protocol: hostFetch.test(fetch) ? 'http' : 'tls',
		span: values,
		editable: !references.length && definitions.every(function(candidate) { return candidate.words.length; })
	};
}

function conditionalConfig(lines) {
	return lines.some(function(line) { return /^[ \t]*\.(?:if|elif|else|endif)\b/.test(line.text); });
}

function addresses(section) {
	if (!section)
		return [];
	return section.lines.filter(function(line) {
		return line.keyword === 'server' || line.keyword === 'server-template';
	}).map(function(line) {
		var value = line.words[2];
		var parsed = line.keyword === 'server' ? endpoint(value) : null;
		return {
			line: line,
			label: parsed ? value : line.text.trim(),
			endpoint: parsed
		};
	});
}

function parse(source) {
	var lines = splitLines(source);
	var allSections = readSections(lines);
	var proxies = allSections.filter(function(section) { return proxySections.test(section.type); });
	var backends = new Map();
	var usage = new Map();
	var opaqueReference = false;
	var routes = [];

	proxies.forEach(function(section) {
		if (section.type === 'backend' || section.type === 'listen') {
			backends.set(section.name, backends.has(section.name) ? null : section);
		}
	});

	allSections.forEach(function(section) {
		section.lines.forEach(function(line) {
			if (line.keyword !== 'use_backend' && line.keyword !== 'default_backend')
				return;
			var target = line.words[1];
			if (!target || !name.test(target))
				opaqueReference = true;
			else
				usage.set(target, (usage.get(target) || 0) + 1);
		});
	});

	var conditional = conditionalConfig(lines);
	proxies.forEach(function(section) {
		if (section.type === 'backend')
			return;

		var binds = directives(section, 'bind').map(function(line) { return line.words[1] || line.text.trim(); });
		var mode = directives(section, 'mode')[0];
		var routing = section.lines.filter(function(line) {
			return line.keyword === 'use_backend' || line.keyword === 'default_backend';
		});
		var tlsFrontend = mode && mode.words[1] === 'tcp' && routing.some(function(line) {
			var match = ruleDomains(section, line);
			return match && match.protocol === 'tls';
		});

		function describe(line, kind, backendName, backend) {
			var match = kind === 'rule' ? ruleDomains(section, line) : null;
			var servers = addresses(backend);
			var target = servers.length === 1 ? servers[0] : null;
			var canEditServer = kind !== 'rule' || match != null;
			var editableBackend = backend && backend.name && !opaqueReference && !conditional &&
				(kind === 'direct' ? !usage.has(backendName) : usage.get(backendName) === 1);
			var bindLine = directives(section, 'bind')[0];
			var simpleBind = kind === 'direct' && section.type === 'listen' && editableBackend &&
				!routing.length && binds.length === 1 && bindLine.words.length === 2 &&
				mode?.words[1] === 'tcp' && endpoint(bindLine.words[1]);

			routes.push({
				kind: kind === 'rule' && !match ? 'custom' : kind,
				protocol: match ? match.protocol : tlsFrontend ? 'tls' : (mode && mode.words[1]) || '',
				domains: match ? match.span.values : [],
				frontend: section.name || section.header.text.trim(),
				binds: binds,
				bind: simpleBind && literalIp(simpleBind.host) ? { host: simpleBind.host, port: simpleBind.port,
					from: bindLine.start + bindLine.tokens[1].from, to: bindLine.start + bindLine.tokens[1].to,
					line: bindLine.number } : null,
				backend: backendName,
				line: line.number,
				directive: line.text.trim(),
				servers: servers.map(function(server) { return server.label; }),
				rejects: !!backend && !servers.length && backend.lines.some(function(entry) {
					return /^\s*(tcp-request\s+content\s+reject|http-request\s+(?:deny|return\s+status\s+[45]\d\d))(?:\s|$)/.test(entry.text);
				}),
				domainSpan: !conditional && match && match.editable ? match.span : null,
				server: canEditServer && editableBackend && target && target.endpoint ? {
					host: target.endpoint.host,
					port: target.endpoint.port,
					from: target.line.start + target.line.tokens[2].from,
					to: target.line.start + target.line.tokens[2].to
				} : null
			});
		}

		routing.forEach(function(line) {
			var target = line.words[1] || '';
			describe(line, line.keyword === 'default_backend' ? 'default' : 'rule', target, backends.get(target));
		});

		if (section.type === 'listen' && addresses(section).length)
			describe(section.header, 'direct', section.name, backends.get(section.name));
		else if (!routing.length)
			describe(section.header, 'direct', '', null);
	});

	return routes;
}

function groups(routes) {
	var pairs = new Map();
	routes.forEach(function(route) {
		if (route.kind !== 'rule' || !route.domains.length)
			return;
		var key = route.domains.map(function(value) { return value.toLowerCase(); }).sort().join(' ');
		if (!pairs.has(key))
			pairs.set(key, []);
		pairs.get(key).push(route);
	});

	var grouped = new Set();
	return routes.flatMap(function(route) {
		if (grouped.has(route))
			return [];
		var key = route.domains.map(function(value) { return value.toLowerCase(); }).sort().join(' ');
		var pair = pairs.get(key);
		if (pair && pair.length === 2 && pair[0] === route && pair[0].protocol !== pair[1].protocol) {
			grouped.add(pair[1]);
			return [pair];
		}
		return [[route]];
	});
}

function domainPatch(span, input) {
	var values = input.trim().split(/\s+/);
	if (!values.every(function(value) { return domain.test(value); }))
		return null;
	return {
		from: span.from,
		to: span.to,
		value: values.join(' '),
		unchanged: values.join(' ') === span.values.join(' ')
	};
}

function serviceTargets(source) {
	var lines = splitLines(source);
	if (conditionalConfig(lines))
		return [];

	var allSections = readSections(lines);
	return allSections.filter(function(section) {
		return section.type === 'frontend' && name.test(section.name) &&
			allSections.filter(function(other) { return other.name === section.name; }).length === 1;
	}).flatMap(function(section) {
		var modes = directives(section, 'mode');
		var binds = directives(section, 'bind');
		var mode = modes.length === 1 && modes[0].words[1];
		var inspectDelay = section.lines.some(function(line) {
			return line.words[0] === 'tcp-request' && line.words[1] === 'inspect-delay';
		});
		var protocol = mode === 'http' ? 'http' : mode === 'tcp' && inspectDelay ? 'tls' : null;
		if (!protocol || !binds.length || binds.some(function(bind) { return !bind.words[1]; }))
			return [];

		var rules = directives(section, 'use_backend');
		var matches = rules.map(function(rule) { return ruleDomains(section, rule); });
		if (!matches.every(function(match) { return match && match.protocol === protocol; }))
			return [];

		var fallback = directives(section, 'default_backend')[0];
		var lastRule = rules[rules.length - 1];
		return [{
			id: section.name,
			protocol: protocol,
			binds: binds.map(function(bind) { return bind.words[1]; }),
			domains: matches.flatMap(function(match) { return match.span.values; }),
			offset: lastRule ? lastRule.end : fallback ? fallback.start : binds[binds.length - 1].end
		}];
	});
}

function addService(source, hostname, selections) {
	var targets = serviceTargets(source);
	var names = new Set(readSections(splitLines(source)).map(function(section) { return section.name; }));
	var newline = /\r\n/.test(source) && !/(^|[^\r])\n/.test(source) ? '\r\n' : '\n';
	var changes = [];
	var backends = [];
	var used = new Set();
	hostname = hostname.trim();

	if (!domain.test(hostname) || !selections.length)
		return null;

	for (var selection of selections) {
		var target = targets.find(function(entry) { return entry.id === selection.id; });
		var address = formatEndpoint(selection);
		if (!target || !address || used.has(target.protocol) || target.domains.some(function(value) {
			return value.toLowerCase() === hostname.toLowerCase();
		}))
			return null;

		used.add(target.protocol);
		var prefix = 'hm_' + target.protocol + '_' + hostname.replace(/[^A-Za-z0-9]/g, '_').slice(0, 40);
		var backend = prefix;
		for (var suffix = 2; names.has(backend); suffix++)
			backend = prefix + '_' + suffix;
		names.add(backend);

		var fetch = target.protocol === 'http' ? 'hdr(host),host_only' : 'req.ssl_sni';
		var before = target.offset && !/[\r\n]/.test(source.charAt(target.offset - 1)) ? newline : '';
		changes.push({
			from: target.offset, to: target.offset,
			value: before + '\tuse_backend ' + backend + ' if { ' + fetch + ' -i ' + hostname + ' }' + newline
		});
		backends.push([
			'backend ' + backend,
			'\tmode ' + (target.protocol === 'http' ? 'http' : 'tcp'),
			'\tserver srv1 ' + address + ' check'
		].join(newline));
	}

	var needsNewline = !/[\r\n]$/.test(source) && !changes.some(function(change) { return change.from === source.length; });
	return patch(source, changes) + (needsNewline ? newline : '') + newline + backends.join(newline + newline) + newline;
}

function literalIp(input) {
	var ip = String(input || '').trim();
	if (/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(ip))
		return ip.split('.').every(function(part) { return +part <= 255; }) ? ip : null;
	if (ip.startsWith('[') && ip.endsWith(']'))
		ip = ip.slice(1, -1);
	if (ip.includes(':') && /^[0-9a-f:.]+$/i.test(ip)) {
		try { return new URL('http://[' + ip + ']/').hostname.slice(1, -1); }
		catch (error) { return null; }
	}
	return null;
}

function tcpService(source, item) {
	var lines = splitLines(source);
	var sections = readSections(lines);
	var label = String(item.name || '').trim();
	var ip = literalIp(item.bindHost);
	var port = String(item.bindPort || '').trim();
	var address = formatEndpoint(item);
	if (conditionalConfig(lines))
		return { error: 'conditional' };
	if (!/^[a-z0-9_][a-z0-9_.-]{0,62}$/i.test(label) || /^(global|defaults)$/i.test(label) ||
	    sections.some(function(s) { return s.name === label; }))
		return { error: 'name' };
	var host = String(item.host || '').trim();
	if (!address || !(literalIp(host) || (domain.test(host) && !/^[\d.]+$/.test(host))))
		return { error: 'destination' };

	var socket = checkedBind(lines, ip, port);
	if (socket.error)
		return socket;
	var nl = source.includes('\r\n') && !/(^|[^\r])\n/.test(source) ? '\r\n' : '\n';
	var stanza = ['listen ' + label, '\tmode tcp', '\tbind ' + socket.value,
		'\tserver srv1 ' + address + (item.check ? ' check' : '')].join(nl);
	return { source: source + (source && !/[\r\n]$/.test(source) ? nl : '') + (source ? nl : '') + stanza + nl };
}

function checkedBind(lines, ip, port, skipLine) {
	if (!ip || !/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535)
		return { error: 'bind' };
	// Refuse a new socket when an existing Internet bind cannot be resolved statically.
	for (var line of lines.filter(function(entry) { return entry.keyword === 'bind' && entry.number !== skipLine; })) {
		if (!line.words[1])
			return { error: 'opaque' };
		for (var socket of line.words[1].split(',')) {
			if (/^(?:\/|unix@|abns@)/.test(socket))
				continue;
			var match = socket.match(/^(.*):(\d+)(?:-(\d+))?$/);
			if (!match)
				return { error: 'opaque' };
			if (+port < +match[2] || +port > +(match[3] || match[2]))
				continue;
			var other = literalIp(match[1]);
			if (!other || [ip, other].some(function(value) { return value === '0.0.0.0' || value === '::'; }) || ip === other)
				return { error: 'occupied' };
		}
	}
	return { value: formatEndpoint({ host: ip, port: +port }) };
}

function bindPatch(source, span, host, port) {
	if (host === span.host && String(port) === span.port)
		return { unchanged: true };
	var result = checkedBind(splitLines(source), literalIp(host), port, span.line);
	return result.error ? result : { from: span.from, to: span.to, value: result.value };
}

function patch(source, changes) {
	var end = source.length;
	var updated = source;
	changes.filter(function(change) { return !change.unchanged; }).sort(function(a, b) {
		return b.from - a.from;
	}).forEach(function(change) {
		if (change.from < 0 || change.to > end || change.from > change.to)
			throw new Error('Overlapping HAProxy configuration edits');
		updated = updated.slice(0, change.from) + change.value + updated.slice(change.to);
		end = change.from;
	});
	return updated;
}

return baseclass.extend({
	parse: parse,
	groups: groups,
	formatEndpoint: formatEndpoint,
	domainPatch: domainPatch,
	serviceTargets: serviceTargets,
	addService: addService,
	tcpService: tcpService,
	bindPatch: bindPatch,
	literalIp: literalIp,
	patch: patch
});
