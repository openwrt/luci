'use strict';
'require baseclass';
'require validation';
'require unbound.dns as dns';

return baseclass.extend({
	/**
	 * Returns the reverse DNS name for an IPv4 or IPv6 address,
	 * or `null` if the address is invalid.
	 */
	reverseName(address) {
		const octets = validation.parseIPv4(address || '');
		if (octets)
			return octets.reverse().join('.') + '.in-addr.arpa';

		const words = validation.parseIPv6(address || '');
		if (!words)
			return null;

		return words.flatMap(word => word.toString(16).padStart(4, '0').split(''))
			.reverse().join('.') + '.ip6.arpa';
	},

	/**
	 * Returns the IPv4 or IPv6 address represented by a reverse DNS name,
	 * or `null` if the name does not identify a single address.
	 */
	address(name) {
		name = dns.normalize(name);

		if (/^(?:\d{1,3}\.){4}in-addr\.arpa$/.test(name)) {
			const address = name.split('.').slice(0, 4).reverse().join('.');
			return validation.parseIPv4(address) ? address : null;

		} else if (/^(?:[0-9a-f]\.){32}ip6\.arpa$/.test(name)) {
			const hex = name.split('.').slice(0, 32).reverse().join('');
			const address = hex.match(/..../g).join(':');
			return new URL('http://[' + address + ']').hostname.slice(1, -1);
		}

		return null;
	},

	/**
	 * Checks whether the record is a PTR with the parsed reverse name and
	 * target. Supply the reverse name in lowercase without a trailing dot.
	 */
	matches(record, name, target) {
		if (record.type?.toUpperCase() !== 'PTR')
			return false;

		return dns.normalize(record.name) === name
			&& dns.normalize(record.value) === dns.normalize(target);
	},

	/**
	 * Returns all PTR records that match both the IP address and the name
	 * of an A or AAAA record. Returns an empty array if there is no match.
	 */
	matchingPTRs(data, address) {
		const name = this.reverseName(address.value);
		return data.sections('unbound', 'record').filter(record => this.matches(record, name, address.name));
	},

	/**
	 * Checks whether an A or AAAA record matches the PTR's address and
	 * target. Pass a section ID as `except` to skip that record.
	 */
	hasAddress(data, ptr, except) {
		for (const record of data.sections('unbound', 'record')) {
			if (record['.name'] === except)
				continue;

			if (record.type !== 'A' && record.type !== 'AAAA')
				continue;

			if (this.matches(ptr, this.reverseName(record.value), record.name))
				return true;
		}

		return false;
	},

	/**
	 * Updates the UCI configuration so the current address record has a
	 * matching PTR. Pass `null` as `current` to remove the previous mapping.
	 * A PTR shared by another address record is preserved.
	 */
	sync(data, previous, current) {
		const old = this.matchingPTRs(data, previous);
		const reverse = current ? this.reverseName(current.value) : null;

		if (current && old.length && this.matches(old[0], reverse, current.name))
			return;

		const needsPTR = current && !this.matchingPTRs(data, current).length;
		const shared = old.length && this.hasAddress(data, old[0], previous['.name']);
		let id;

		if (!shared) {
			if (needsPTR && old.length)
				id = old.shift()['.name'];

			for (const record of old)
				data.remove('unbound', record['.name']);
		}

		if (!needsPTR)
			return;

		if (!id) {
			id = data.add('unbound', 'record');
			data.set('unbound', id, 'type', 'PTR');

			if (current.ttl)
				data.set('unbound', id, 'ttl', current.ttl);
		}

		data.set('unbound', id, 'name', reverse);
		data.set('unbound', id, 'value', current.name);
	}
});
