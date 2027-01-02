'use strict';
'require baseclass';

return baseclass.extend({
	/**
	 * Returns a lowercase DNS name without its trailing dot.
	 * The root stays as `.` and a missing name returns an empty string.
	 */
	normalize(name) {
		return name === '.' ? '.' : (name || '').toLowerCase().replace(/\.$/, '');
	},

	/**
	 * Returns all configured local zone sections, including disabled ones.
	 */
	zones(data) {
		return data.sections('unbound', 'local_zone');
	},

	/**
	 * Finds the most specific enabled authoritative zone for a DNS name.
	 * Returns `{ id, domain }` with the UCI section ID and its
	 * domain, or `null` if the name has no zone.
	 */
	matchingZone(name, zones) {
		name = this.normalize(name);
		let match = null;
		let root = null;

		for (const zone of zones) {
			if (zone.enabled !== '1' || zone.authoritative !== '1')
				continue;

			for (const item of L.toArray(zone.zone_name)) {
				const domain = this.normalize(item);

				if (!domain)
					continue;

				if (domain === '.') {
					root ??= { id: zone['.name'], domain };
					continue;
				}

				if (name !== domain && !name.endsWith('.' + domain))
					continue;

				if (!match || domain.length > match.domain.length)
					match = { id: zone['.name'], domain };
			}
		}

		return match ?? root;
	},

	/**
	 * Checks whether the name is a valid hostname. A trailing dot is
	 * allowed, but underscores and wildcards are not.
	 */
	validHostname(name) {
		name = this.normalize(name);
		if (!name || name.length > 253)
			return false;

		const labelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

		return name.split('.').every(label => labelPattern.test(label));
	},

	/**
	 * Checks the wildcard syntax and whether an enabled authoritative
	 * zone covers the name. Returns `true` or a validation message.
	 */
	validateWildcard(name, data) {
		const suffix = name.slice(2);
		const invalidSuffix = suffix === '.' || !this.validRecordName(suffix);

		if (!name.startsWith('*.') || invalidSuffix || this.normalize(name).length > 253)
			return _('Use a wildcard name such as *.example.com.');

		if (!this.matchingZone(name, this.zones(data)))
			return _('Create or enable a matching local authoritative zone before adding this wildcard record.');

		return true;
	},

	/**
	 * Checks proposed zones for duplicate authoritative domains or policies,
	 * CNAMEs at zone apexes and wildcards that would lose their zone.
	 * Returns the first error message or `null` if the change is valid.
	 */
	zoneChangeError(data, proposed) {
		const auth = new Set();
		const policies = new Set();

		for (const zone of proposed) {
			if (zone.enabled !== '1')
				continue;

			for (const name of L.toArray(zone.zone_name)) {
				const domain = this.normalize(name);

				if (zone.authoritative === '1') {
					if (auth.has(domain))
						return _('An authoritative zone is already enabled for %s.').format(domain);

					auth.add(domain);
				}

				if (zone.policy) {
					if (policies.has(domain))
						return _('A resolution policy is already enabled for %s.').format(domain);

					policies.add(domain);
				}
			}
		}

		const records = data.sections('unbound', 'record');

		for (const record of records) {
			if (record.type !== 'CNAME')
				continue;

			const name = this.normalize(record.name);
			if (name && auth.has(name))
				return _('This change would place CNAME record %s at an authoritative zone apex.').format(record.name);
		}

		const current = this.zones(data);

		for (const record of records) {
			if (!record.name?.startsWith('*.') || this.matchingZone(record.name, proposed))
				continue;

			if (this.matchingZone(record.name, current))
				return _('This change would leave wildcard record %s without an enabled local authoritative zone.').format(record.name);
		}

		return null;
	},

	/**
	 * Checks whether the name is a valid hostname or the DNS root (`.`).
	 */
	validZoneName(name) {
		return name === '.' || this.validHostname(name);
	},

	/**
	 * Checks whether the name is valid for a non-wildcard DNS record.
	 * The root and names with underscores are allowed.
	 */
	validRecordName(name) {
		name = this.normalize(name);
		if (name === '.')
			return true;

		if (!name || name.length > 253)
			return false;

		return name.split('.').every(label => /^[a-z0-9_-]{1,63}$/.test(label));
	},

	/**
	 * Checks a record name for valid syntax, wildcard coverage and CNAME
	 * conflicts. Ignores the record being edited when checking for conflicts.
	 * Returns `true` or a validation message.
	 */
	validateRecordName(data, sectionId, value, type) {
		if (value.startsWith('*.')) {
			const valid = this.validateWildcard(value, data);

			if (valid !== true)
				return valid;

		} else if (!this.validRecordName(value)) {
			return _('Expecting a valid DNS record name');
		}

		const name = this.normalize(value);
		const zone = this.matchingZone(name, this.zones(data));

		if (type === 'CNAME' && zone && zone.domain === name)
			return _('A CNAME record cannot be placed at an authoritative zone apex.');

		for (const record of data.sections('unbound', 'record')) {
			if (record['.name'] === sectionId || this.normalize(record.name) !== name)
				continue;

			if (type === 'CNAME' || record.type === 'CNAME')
				return _('A CNAME record must be the only record for its name.');
		}

		return true;
	}
});
