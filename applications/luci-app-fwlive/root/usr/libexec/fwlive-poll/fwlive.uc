#!/usr/bin/ucode -S
// SPDX-License-Identifier: Apache-2.0
// rpcd waits for a JSON signature even if loading the dispatcher fails.
// Keep call execution outside the handler. Never retry a method.
let dispatch;
try {
	dispatch = loadfile(sourcepath(0, true) + '/dispatcher.uc', { raw_mode: true });
	if (ARGV[0] == 'list') {
		const schema = dispatch();
		if (type(schema) != 'object' || !length(schema))
			die('missing RPC schema');
		printf('%J\n', schema);
		exit(0);
	}
}
catch (e) {
	if (ARGV[0] == 'list')
		print('{}\n');
	exit(125);
}
dispatch();
