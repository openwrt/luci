'use strict';

import { glob, readfile, realpath, stat } from 'fs';
import { labels as tempLabels, collector } from 'luci.dashboard.temperature';

function _(message) { return message; }

export const labels = { ...tempLabels, other: _('Fan') };

const LIMIT = 64;

function text(path) {
	const value = readfile(path, 256);
	return value == null ? null : trim(value);
}

function classify(name, label) {
	for (let token in split(lc(`${label ?? ''} ${name ?? ''}`), /[^a-z0-9]+/))
		if (token != 'other' && exists(tempLabels, token))
			return token;
	return 'other';
}

function recordZone(bucket, key, zoneName, millideg) {
	if (!key)
		return;
	const info = bucket[key] ??= { names: [], trips: [] };
	if (!(zoneName in info.names))
		push(info.names, zoneName);
	if (millideg != null && !(millideg in info.trips))
		push(info.trips, millideg);
}

function coolingZones(root) {
	const byDevice = {}, byName = {};
	for (let dir in sort(glob(`${root}/class/thermal/thermal_zone*`) ?? [])) {
		const zoneName = text(`${dir}/type`);
		if (!zoneName)
			continue;
		for (let cdev in sort(glob(`${dir}/cdev*`) ?? [])) {
			const idx = match(cdev, /\/cdev([0-9]+)$/)?.[1];
			if (!idx)
				continue;
			const cdevDir = realpath(cdev);
			if (!cdevDir)
				continue;
			const cdevDev = realpath(`${cdevDir}/device`);
			const cdevType = text(`${cdevDir}/type`);
			const tpIdx = text(`${dir}/cdev${idx}_trip_point`);
			const tpTemp = tpIdx != null && match(tpIdx, /^[0-9]+$/) ? text(`${dir}/trip_point_${tpIdx}_temp`) : null;
			const millideg = tpTemp != null && match(tpTemp, /^-?[0-9]+$/) ? +tpTemp : null;

			recordZone(byDevice, cdevDev, zoneName, millideg);
			if (cdevType)
				recordZone(byName, replace(lc(cdevType), /_/g, '-'), zoneName, millideg);
		}
	}
	for (let bucket in [ byDevice, byName ])
		for (let key, info in bucket) {
			info.names = sort(info.names);
			info.trips = map(sort(info.trips, (a, b) => a - b), m => m / 1000.0);
		}
	return { byDevice, byName };
}

export function discover(root) {
	if (stat(`${root}/class/hwmon`)?.type != 'directory')
		return [];

	const sensors = [];
	const zones = coolingZones(root);
	for (let dir in sort(glob(`${root}/class/hwmon/hwmon*`) ?? [])) {
		const name = text(`${dir}/name`) || 'hwmon';
		const hwmonDir = realpath(dir) || dir;
		const device = realpath(`${dir}/device`) || hwmonDir;
		const zoneInfo = zones.byDevice[device] ?? zones.byDevice[hwmonDir] ?? zones.byName[replace(lc(name), /_/g, '-')];
		const zone = zoneInfo && length(zoneInfo.names) ? join(', ', zoneInfo.names) : null;
		const trips = zoneInfo && length(zoneInfo.trips) ? zoneInfo.trips : null;
		const fanPaths = sort(glob(`${dir}/fan*_input`) ?? []);
		const pwmPaths = sort(glob(`${dir}/pwm[0-9]*`) ?? []);
		const singlePair = length(fanPaths) == 1 && length(pwmPaths) == 1;

		for (let path in fanPaths) {
			const channel = match(path, /\/(fan([0-9]+))_input$/);
			if (!channel || length(sensors) >= LIMIT)
				continue;
			const chName = channel[1], chIdx = channel[2];
			const fault = `${dir}/${chName}_fault`;
			const faultVal = text(fault);
			if (faultVal == '1')
				continue;
			const label = text(`${dir}/${chName}_label`);
			const pwmCandidate = singlePair ? pwmPaths[0] : `${dir}/pwm${chIdx}`;
			const pwmLabel = text(`${pwmCandidate}_label`);
			const pwm = stat(pwmCandidate) && (singlePair || (label && pwmLabel == label))
				? pwmCandidate : null;
			const pwmEnable = pwm ? `${pwm}_enable` : null;

			push(sensors, {
				id: `${device}/${chName}`,
				path,
				fault: faultVal != null ? fault : null,
				pwm,
				pwm_enable: pwmEnable && stat(pwmEnable) ? pwmEnable : null,
				zone,
				trips,
				category: classify(name, label),
				label: label ? `${name} / ${label}` : `${name} / ${chName}`
			});
		}
	}
	return sensors;
};

export function sample(sources) {
	const sensors = [];
	let valid = 0;
	for (let source in sources) {
		const raw = source.fault && text(source.fault) == '1' ? null : text(source.path);
		const value = raw != null && match(raw, /^[0-9]+$/) ? +raw : null;
		let pwm = null;
		if (source.pwm) {
			const enable = source.pwm_enable ? text(source.pwm_enable) : null;
			if (enable == '0') {
				pwm = 100;
			}
			else {
				const rawPwm = text(source.pwm);
				if (rawPwm != null && match(rawPwm, /^[0-9]+$/) && +rawPwm <= 255)
					pwm = int((+rawPwm * 100 + 127) / 255);
			}
		}
		if (value != null)
			valid++;
		push(sensors, {
			id: source.id,
			category: source.category,
			label: source.label,
			zone: source.zone ?? null,
			trips: source.trips ?? null,
			rpm: value,
			pwm
		});
	}
	return {
		status: !length(sources) ? 'unsupported' : valid == length(sources) ? 'ok' : valid ? 'partial' : 'error',
		sensors
	};
};

export function start() {
	return collector(discover, sample, labels, 'rpm');
};
