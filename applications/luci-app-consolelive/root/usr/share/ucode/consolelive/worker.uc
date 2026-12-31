import * as fs from 'fs';
import * as loop from 'uloop';
import { check, compact, problem } from 'consolelive.core';
import { perform } from 'consolelive.operations';
import { fetch } from 'consolelive.http';

loop.init();
try {
	let data = fs.stdin.read(131073);
	check(length(data) <= 131072);
	print(compact({ ok: true, value: perform(json(data), fetch) }));
}
catch (e) {
	print(compact({ ok: false, error: problem(e) }));
}
