'use strict';
/* global config */
'require baseclass';
'require haproxy-manager.config as config';

var sectionNames = 'global defaults frontend backend listen peers resolvers userlist mailers program cache ring log-forward log-profile fcgi-app http-errors crt-store traces acme namespace_list dynamic-update'.split(' ');
var safeName = /^[a-z0-9._:-]+$/i;
var action = /^(?:use_backend|default_backend|use-server|http-request|http-response|http-after-response|tcp-request|tcp-response|redirect|block)$/;
var balanceMethods = [ 'roundrobin', 'static-rr', 'leastconn', 'first', 'source', 'random' ];
var serverFlags = [ 'check', 'backup', 'disabled', 'enabled' ];
var serverValues = { weight: /^\d{1,3}$/, inter: /^\d+(?:us|ms|s|m|h|d)?$/, rise: /^\d+$/, fall: /^\d+$/, maxconn: /^\d+$/, slowstart: /^\d+(?:ms|s|m|h|d)?$/ };
var hostname = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.?$/i;
var pathPrefix = /^\/[a-z0-9._~%/:+@\-]*$/i;

function logicalLines(source) {
	var result = [];
	var pattern = /([^\r\n]*)(\r\n|\n|\r|$)/g;
	var item, node, number = 0;
	while ((item = pattern.exec(source)) && item[0].length) {
		number++;
		var line = item[1];
		if (!node)
			node = { line: number, from: item.index, tokens: [], complex: false };
		var continued = false;
		for (var index = 0; index < line.length;) {
			if (line[index] === '#')
				break;
			if (/\s/.test(line[index])) {
				index++;
				continue;
			}
			var start = index, value = '', quote = '', special = false;
			while (index < line.length) {
				var char = line[index];
				if (!quote && (char === '#' || /\s/.test(char)))
					break;
				if (char === '\\' && quote !== "'") {
					special = true;
					if (++index === line.length) {
						continued = true;
						break;
					}
					value += line[index++];
				}
				else if (char === quote || (!quote && (char === '"' || char === "'"))) {
					special = true;
					quote = char === quote ? '' : char;
					index++;
				}
				else {
					if (char === '$')
						special = true;
					value += char;
					index++;
				}
			}
			if (value || !continued)
				node.tokens.push({ value: value, from: item.index + start, to: item.index + index, plain: !special });
			if (quote)
				node.complex = true;
		}
		node.end = pattern.lastIndex;
		node.text = source.slice(node.from, item.index + line.length);
		node.complex = node.complex || continued;
		if (!continued) {
			node.keyword = node.tokens[0]?.value || '';
			result.push(node);
			node = null;
		}
	}
	if (node) {
		node.keyword = node.tokens[0]?.value || '';
		result.push(node);
	}
	return result;
}

function word(node, index) {
	return node.tokens[index]?.value || '';
}

function plain(node, index) {
	return !node.complex && node.tokens[index]?.plain ? word(node, index) : '';
}

function find(section, key) {
	return section.lines.filter(function(line) { return line.keyword === key; });
}

function editableAddress(value) {
	var pair = value.match(/^(\[[0-9a-f:.]+\]|[a-z0-9_.-]+):(\d{1,5})$/i);
	if (!pair || !Number(pair[2]) || Number(pair[2]) > 65535)
		return null;
	return { host: pair[1].replace(/^\[|\]$/g, ''), port: pair[2] };
}

function serverOptions(line) {
	var entries = new Map();
	for (var index = 3; index < line.tokens.length; index++) {
		var key = plain(line, index);
		if (entries.has(key))
			return null;
		if (serverFlags.includes(key))
			entries.set(key, line.tokens[index]);
		else if (Object.hasOwn(serverValues, key) && serverValues[key].test(plain(line, index + 1)))
			entries.set(key, line.tokens[++index]);
		else
			return null;
	}
	return entries;
}

function conditionSpan(line, start, end) {
	if (line.complex)
		return null;
	var fetch = plain(line, start);
	var isHost = /^(?:hdr\(host\)|req\.hdr\(host\))(?:,host_only)?$/.test(fetch) || /^(?:req\.ssl_sni|req_ssl_sni|ssl_fc_sni)$/.test(fetch);
	var values = plain(line, start + 1) === '-i' ? start + 2 : start + 1;
	var pattern = isHost ? hostname : /^path(?:_beg|_end|_sub)?$/.test(fetch) ? pathPrefix : null;
	var tokens = line.tokens.slice(values, end);
	if (!pattern || !tokens.length || !tokens.every(function(token) { return token.plain && pattern.test(token.value); }))
		return null;
	return { from: tokens[0].from, to: tokens[tokens.length - 1].to, values: tokens.map(function(token) { return token.value; }),
		pattern: pattern, fetch: fetch, insensitive: values === start + 2 };
}

function ruleCondition(section, line, linkedAcls) {
	if (!section.editable || line.keyword !== 'use_backend' || line.complex || !['if', 'unless'].includes(plain(line, 2)))
		return null;
	var end = line.tokens.length;
	if (plain(line, 3) === '{' && plain(line, end - 1) === '}')
		return conditionSpan(line, 4, end - 1);
	var aclName = plain(line, 3).replace(/^!/, '');
	if (end !== 4 || linkedAcls.length !== 1 || !safeName.test(aclName))
		return null;
	var definition = linkedAcls[0];
	if (section.lines.some(function(other) {
		return other !== line && other !== definition && other.text.split(/[^A-Za-z0-9_.:-]+/).includes(aclName);
	}))
		return null;
	return conditionSpan(definition, 2, definition.tokens.length);
}

function inspect(source) {
	var lines = logicalLines(source);
	var sections = [], current, previousDefaults;
	var ambiguous = lines.some(function(line) { return /^\.(?:if|elif|else|endif|include)\b/.test(line.keyword); });
	var defaults = new Map(), backends = new Map(), duplicates = new Map();
	lines.forEach(function(line) {
		if (sectionNames.includes(line.keyword) && line.tokens[0].plain) {
			var name = plain(line, 1);
			var inherited = line.tokens.findIndex(function(token, index) { return index > 0 && token.plain && token.value === 'from'; });
			if (inherited === 1)
				name = '';
			var key = line.keyword + '\0' + name;
			var position = (duplicates.get(key) || 0) + 1;
			current = { id: line.keyword + ':' + encodeURIComponent(name) + ':' + position, type: line.keyword, name: name, header: line, lines: [],
				key: key, inherits: inherited > -1 ? plain(line, inherited + 1) : '', previousDefaults: previousDefaults };
			sections.push(current);
			duplicates.set(key, position);
			if (line.keyword === 'defaults') {
				previousDefaults = current;
				if (name)
					defaults.set(name, defaults.has(name) ? null : current);
			}
			if ((line.keyword === 'backend' || line.keyword === 'listen') && name)
				backends.set(name, backends.has(name) ? null : current);
		}
		else if (current)
			current.lines.push(line);
	});

	function mode(section, seen) {
		if (!section || seen.has(section))
			return '';
		seen.add(section);
		var overrides = find(section, 'mode');
		if (overrides.length)
			return overrides.length === 1 ? plain(overrides[0], 1) : '';
		return mode(section.inherits ? defaults.get(section.inherits) : section.previousDefaults, seen);
	}

	sections.forEach(function(section) {
		section.mode = mode(section, new Set());
		section.editable = !ambiguous && !section.header.complex && safeName.test(section.name) && duplicates.get(section.key) === 1;
		section.binds = find(section, 'bind');
		section.references = [];
		section.acls = find(section, 'acl');
		section.rules = section.lines.filter(function(line) { return action.test(line.keyword); }).map(function(line) {
			var targetName = /^(?:use_backend|default_backend)$/.test(line.keyword) ? plain(line, 1) : '';
			var target = targetName && backends.get(targetName);
			var linkedAcls = section.acls.filter(function(acl) {
				return line.tokens.slice(2).some(function(token) { return token.value.replace(/^!/, '') === word(acl, 1); });
			});
			return { line: line, targetName: targetName, targetId: target?.id, acls: linkedAcls,
				condition: ruleCondition(section, line, linkedAcls),
				search: [ line.text ].concat(linkedAcls.map(function(acl) { return acl.text; })).join(' ') };
		});
		var servers = section.type === 'backend' || section.type === 'listen' ?
			section.lines.filter(function(line) { return /^(?:server|server-template)$/.test(line.keyword); }) : [];
		var names = new Map();
		servers.forEach(function(line) {
			var name = word(line, 1);
			names.set(name, (names.get(name) || 0) + 1);
		});
		section.servers = servers.map(function(line) {
			var address = plain(line, 2);
			var endpoint = line.keyword === 'server' && editableAddress(address);
			var serverName = plain(line, 1);
			var editable = section.editable && backends.get(section.name) === section && endpoint && safeName.test(serverName) &&
				names.get(serverName) === 1;
			return { line: line, name: word(line, 1), address: word(line, 2), endpoint: endpoint,
				editable: !!editable, options: editable ? serverOptions(line) : null };
		});
		section.addServer = section.type === 'backend' && section.editable && backends.get(section.name) === section &&
			!servers.some(function(line) { return line.complex || line.keyword === 'server-template'; });
		var balance = find(section, 'balance');
		section.balance = balance.length === 1 && balance[0].tokens.length === 2 ? plain(balance[0], 1) : '';
		section.balanceLine = balance[0];
		section.editBalance = section.editable && backends.get(section.name) === section &&
			(!balance.length || balanceMethods.includes(section.balance));
	});

	var byMode = new Map();
	sections.forEach(function(section) {
		if (section.type !== 'backend' || !section.mode || !section.editable || backends.get(section.name) !== section)
			return;
		if (!byMode.has(section.mode))
			byMode.set(section.mode, []);
		byMode.get(section.mode).push(section.name);
	});
	sections.forEach(function(section) {
		section.rules.forEach(function(rule) {
			var target = backends.get(rule.targetName);
			if (target) {
				target.references.push({ id: section.id, name: section.name, line: rule.line.line, rule: rule,
					sniInput: section.rules.some(function(r) { return /^(req\.ssl_sni|req_ssl_sni|ssl_fc_sni)$/.test(r.condition?.fetch || ''); }) });
				if (section.editable && section.mode && section.mode === target.mode && byMode.has(section.mode))
					rule.destinations = byMode.get(section.mode);
			}
		});
	});
	sections.forEach(function(s) {
		var markers = s.lines.filter(function(line) { return /^[ \t]*# hm-label:/.test(line.text); });
		s.labelLine = markers[0];
		s.label = s.labelLine?.text.replace(/^[ \t]*# hm-label:[ \t]*/, '').trim() || '';
		s.canLabel = !ambiguous && !s.header.complex && markers.length <= 1;
		s.description = find(s, 'description')[0]?.tokens.slice(1).map(function(t) { return t.value; }).join(' ') || '';
		s.fields = s.lines.flatMap(function(l) {
			if (ambiguous || l.complex || !l.tokens.every(function(t) { return t.plain; })) return [];
			var timeout = s.type === 'defaults' && l.keyword === 'timeout' && /^(connect|client|server|queue|check|tunnel|http-request|http-keep-alive)$/.test(word(l, 1));
			var limit = (s.type === 'global' || s.type === 'defaults') && l.keyword === 'maxconn';
			var idx = timeout ? 2 : 1;
			var pattern = timeout ? /^\d{1,10}(?:us|ms|s|m|h|d)?$/ : /^[1-9]\d{0,8}$/;
			if ((!timeout && !limit) || l.tokens.length !== idx + 1 || !pattern.test(word(l, idx))) return [];
			return [{ key: l.tokens.slice(0, idx).map(function(t) { return t.value; }).join(' '),
				line: l.line, token: l.tokens[idx], pattern: pattern }];
		});
	});
	return { sections: sections, ambiguous: ambiguous };
}

function displayName(s, labels) {
	if (s.label || s.description)
		return s.label || s.description;
	var raw = s.name || s.type;
	if (s.type === 'global') return labels.global;
	if (s.type === 'defaults') return labels.defaults + (s.name ? ' · ' + s.name : '');
	var sni = function(rule) { return /^(req\.ssl_sni|req_ssl_sni|ssl_fc_sni)$/.test(rule.condition?.fetch || ''); };
	var proto = s.mode === 'http' ? 'HTTP' : s.mode === 'tcp' ? 'TCP' : '';
	if (s.type === 'frontend') {
		var binds = s.binds.map(function(line) { return word(line, 1); }).filter(Boolean);
		var ports = binds.map(function(b) { return /:(\d+)$/.exec(b)?.[1]; });
		if (!binds.length || !proto) return raw;
		var kind = s.rules.some(sni) ? 'TLS / SNI' : proto;
		return kind + ' ' + (ports.length === 1 && ports[0] ? ':' + ports[0] : binds.join(', '));
	}
	if (s.type !== 'backend' || s.references.length !== 1) return raw;
	var ref = s.references[0], rule = ref.rule;
	var kind = sni(rule) || (s.mode === 'tcp' && ref.sniInput) ? 'TLS / SNI' : proto;
	var caption = '';
	if (rule.line.keyword === 'default_backend') caption = labels.defaultRoute;
	else if (rule.condition && (sni(rule) || /hdr\(host\)/.test(rule.condition.fetch)) &&
	    word(rule.line, 2) === 'if' && !word(rule.line, 3).startsWith('!')) {
		caption = rule.condition.values.join(', ');
		if (!s.servers.length && s.lines.some(function(l) {
			return !l.tokens.some(function(t) { return t.plain && (t.value === 'if' || t.value === 'unless'); }) &&
				/^\s*(tcp-request\s+content\s+reject|http-request\s+(?:deny|return\s+status\s+[45]\d\d))(?:\s|$)/.test(l.text);
		}))
			caption = labels.reject + ' · ' + caption;
	}
	return caption ? caption + (kind ? ' · ' + kind : '') : raw;
}

function editLabel(source, id, label) {
	var s = locate(source, id);
	if (!s?.canLabel || typeof label !== 'string' || /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(label))
		return null;
	label = label.trim();
	if (label.length > 160 || label.endsWith('\\')) return null;
	if (label === s.label) return source;
	var line = s.labelLine;
	if (!line) return label ? insertLine(source, s, s.header, '# hm-label: ' + label) : source;
	return config.patch(source, [ { from: line.from, to: label ? line.from + line.text.length : line.end,
		value: label ? line.text.match(/^\s*/)[0] + '# hm-label: ' + label : '' } ]);
}

function editField(source, id, number, value) {
	var field = locate(source, id)?.fields.find(function(f) { return f.line === number; });
	if (!field || !field.pattern.test(value)) return null;
	return config.patch(source, [change(field.token, value)]);
}

function bindSpan(s, l) {
	if (!s.editable || !['frontend', 'listen'].includes(s.type) || l.complex || l.tokens.length !== 2) return null;
	var token = l.tokens[1], pair = editableAddress(plain(l, 1));
	if (!pair || !config.literalIp(pair.host)) return null;
	return { host: pair.host, port: pair.port, from: token.from, to: token.to, line: l.line };
}

function removableService(model, group) {
	if (!group.length || model.ambiguous) return false;
	return group.every(function(route) {
		var matches = model.sections.filter(function(item) {
			return item.name === route.frontend && (item.type === 'listen' || item.type === 'frontend');
		});
		var s = matches[0];
		if (matches.length !== 1 || !s.editable) return false;
		if (route.kind === 'rule')
			return route.domains.length && s.rules.some(function(rule) {
				return rule.line.line === route.line && rule.line.keyword === 'use_backend' &&
					!rule.line.complex && rule.targetId && rule.targetName === route.backend;
			});
		return group.length === 1 && route.kind === 'direct' && route.bind && s.type === 'listen' &&
			s.header.tokens.length === 2 && s.servers.length && !s.references.length && !s.rules.length &&
			s.lines.every(function(l) { return !l.keyword || ['bind', 'mode', 'server', 'balance', 'description'].includes(l.keyword); }) &&
			isolated(model, s, new Set());
	});
}

function isolated(model, section, removed) {
	// Maps, Lua and computed backend names may reference a proxy without naming it in this file.
	return model.sections.every(function(s) {
		if (s.type === 'program') return false;
		return [s.header].concat(s.lines).every(function(l) {
			if (!l.keyword || removed.has(l.line) || l === section.header) return true;
			if (l.complex || /^lua-|^external-check$/.test(l.keyword) ||
			    l.keyword === 'use_backend' && !safeName.test(plain(l, 1)) ||
			    l.tokens.some(function(t) { return /\bmap(?:_[a-z0-9]+)*\(/i.test(t.value); })) return false;
			return !l.tokens.some(function(t) {
				return t.value === section.name || t.value.split(/[^A-Za-z0-9_.:-]+/).includes(section.name);
			});
		});
	});
}

function removalPlan(source, group, domain, cleanPools) {
	// Rebind to this exact draft: never patch token offsets from a prior render.
	var current = config.groups(config.parse(source)).find(function(entries) {
		return entries.length === group.length && entries.every(function(r, i) {
			return r.line === group[i].line && r.frontend === group[i].frontend && r.backend === group[i].backend &&
				r.directive === group[i].directive && r.domains.join(' ') === group[i].domains.join(' ');
		});
	});
	if (!current) return null;
	group = current;
	var model = inspect(source), removed = new Set(), changes = [], pools = [], kept = [], paths = [];
	if (!removableService(model, group)) return null;
	function drop(line) {
		if (removed.has(line.line)) return;
		removed.add(line.line);
		changes.push({ from: line.from, to: line.end, value: '' });
	}
	function dropSection(s) {
		drop(s.header);
		s.lines.forEach(function(l) {
			if (l.keyword || l === s.labelLine) drop(l);
		});
	}
	var candidates = new Set();
	for (var route of group) {
		var s = model.sections.find(function(item) { return item.name === route.frontend &&
			(item.type === 'frontend' || item.type === 'listen'); });
		if (route.kind === 'direct') {
			if (domain || s.header.line !== route.line) return null;
			paths.push({ frontend: s.name, protocol: route.protocol, binds: route.binds, fallback: '' });
			dropSection(s);
			continue;
		}
		var rule = s.rules.find(function(r) { return r.line.line === route.line; });
		if (rule.line.text.trim() !== route.directive) return null;
		var fallback = s.rules.find(function(r) { return r.line.keyword === 'default_backend'; });
		paths.push({ frontend: s.name, protocol: route.protocol, binds: route.binds, fallback: fallback?.targetName || '' });
		var remaining = domain ? route.domains.filter(function(d) { return d.toLowerCase() !== domain.toLowerCase(); }) : [];
		if (domain && remaining.length === route.domains.length) return null;
		if (remaining.length) {
			if (!route.domainSpan || !rule.condition || rule.condition.from !== route.domainSpan.from) return null;
			changes.push(config.domainPatch(route.domainSpan, remaining.join(' ')));
			continue;
		}
		drop(rule.line);
		if (rule.acls.length === 1 && rule.condition && route.domainSpan) drop(rule.acls[0]);
		candidates.add(rule.targetId);
	}
	candidates.forEach(function(id) {
		var pool = model.sections.find(function(s) { return s.id === id; });
		// Limit automatic cleanup to ordinary server pools. Keep error handlers and custom processing.
		var simple = pool.type === 'backend' && pool.editable && pool.header.tokens.length === 2 &&
			pool.servers.length && pool.lines.every(function(l) {
				return !l.keyword || ['mode','server','balance','description'].includes(l.keyword) ||
					l.keyword === 'option' && ['httpchk', 'forwardfor', 'tcp-check'].includes(plain(l, 1));
			});
		if (cleanPools && simple && isolated(model, pool, removed)) { pools.push(pool.name); dropSection(pool); }
		else kept.push(pool.name);
	});
	return { source: config.patch(source, changes), paths: paths, pools: pools, kept: kept };
}

function change(token, value) {
	return { from: token.from, to: token.to, value: value, unchanged: token.value === value };
}

function locate(source, id) {
	return inspect(source).sections.find(function(section) { return section.id === id; });
}

function editServer(source, id, number, values) {
	var section = locate(source, id);
	var server = section?.servers.find(function(entry) { return entry.line.line === number; });
	var address = config.formatEndpoint(values);
	if (!server?.editable || !address)
		return null;
	var line = server.line;
	var changes = [ change(line.tokens[2], address) ];
	var extra = [];
	if (values.weight != null) {
		var weight = String(values.weight);
		if (!server.options || !/^\d{1,3}$/.test(weight) || Number(weight) > 256)
			return null;
		var originalWeight = server.options.get('weight');
		if (originalWeight)
			changes.push(change(originalWeight, Number(weight) === Number(originalWeight.value) ? originalWeight.value : weight));
		else
			extra.push('weight ' + weight);
	}
	if (values.check != null) {
		if (!server.options)
			return null;
		var originalCheck = server.options.get('check');
		if (values.check && !originalCheck)
			extra.push('check');
		else if (!values.check && originalCheck) {
			var index = line.tokens.indexOf(originalCheck);
			changes.push({ from: line.tokens[index - 1].to, to: originalCheck.to, value: '' });
		}
	}
	if (extra.length) {
		var offset = line.tokens[line.tokens.length - 1].to;
		changes.push({ from: offset, to: offset, value: ' ' + extra.join(' ') });
	}
	return config.patch(source, changes);
}

function editBalance(source, id, method) {
	var section = locate(source, id);
	if (!section?.editBalance || !balanceMethods.includes(method))
		return null;
	if (section.balanceLine)
		return config.patch(source, [ change(section.balanceLine.tokens[1], method) ]);
	return insertLine(source, section, section.header, 'balance ' + method);
}

function editTarget(source, id, number, target) {
	var rule = locate(source, id)?.rules.find(function(entry) { return entry.line.line === number; });
	if (!rule?.destinations?.includes(target))
		return null;
	return config.patch(source, [ change(rule.line.tokens[1], target) ]);
}

function editCondition(source, id, number, value) {
	var condition = locate(source, id)?.rules.find(function(entry) { return entry.line.line === number; })?.condition;
	var terms = value.trim().split(/\s+/);
	if (!condition || !terms.every(function(term) { return condition.pattern.test(term); }))
		return null;
	return config.patch(source, [ { from: condition.from, to: condition.to, value: terms.join(' '),
		unchanged: terms.join(' ') === condition.values.join(' ') } ]);
}

function insertLine(source, section, after, directive) {
	var newline = source.slice(after.from, after.end).match(/(?:\r\n|\r|\n)$/)?.[0] || source.match(/\r\n|\n|\r/)?.[0] || '\n';
	var padding = section.lines.find(function(entry) { return /^[ \t]+\S/.test(entry.text); })?.text.match(/^[ \t]+/)[0] || '\t';
	var separator = /[\r\n]$/.test(source.slice(0, after.end)) ? '' : newline;
	return config.patch(source, [ { from: after.end, to: after.end, value: separator + padding + directive + newline } ]);
}

function addServer(source, id, values) {
	var section = locate(source, id);
	var name = values.name.trim();
	var address = config.formatEndpoint(values);
	if (!section?.addServer || !/^[a-z0-9_.-]+$/i.test(name) || !address || section.servers.some(function(entry) { return entry.name === name; }))
		return null;
	var previous = section.servers[section.servers.length - 1]?.line || section.header;
	return insertLine(source, section, previous, 'server ' + name + ' ' + address + (values.check ? ' check' : ''));
}

return baseclass.extend({
	inspect: inspect,
	removableService: removableService,
	removalPlan: removalPlan,
	displayName: displayName,
	editLabel: editLabel,
	editField: editField,
	bindSpan: bindSpan,
	editServer: editServer,
	editBalance: editBalance,
	editTarget: editTarget,
	editCondition: editCondition,
	addServer: addServer,
	balanceMethods: balanceMethods
});
