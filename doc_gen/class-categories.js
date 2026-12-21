'use strict';

exports.handlers = {
	parseComplete({ doclets }) {
		const classes = doclets.filter(doclet => doclet.kind === 'class');
		const parents = new Set(classes.map(doclet => doclet.memberof));

		for (const doclet of classes) {
			// Keep each parent page inside the group it introduces.
			const group = parents.has(doclet.longname) ? doclet.longname : doclet.memberof;
			if (!group || doclet.tags?.some(tag => tag.title === 'category'))
				continue;

			doclet.tags ??= [];
			doclet.tags.push({ title: 'category', text: 'Classes/' + group.replaceAll('.', '/') });
		}
	}
};
