#!/usr/bin/ucode
// Runs after apk has removed the RPC handlers and the application's modules.
import * as fs from 'fs';

if (getenv('IPKG_INSTROOT') || getenv('IPKG_NO_SCRIPT') == '1' || getenv('PKG_UPGRADE') == '1')
	exit(0);

for (let file in fs.glob('/tmp/luci-indexcache.*') || [])
	fs.unlink(file);
if (fs.access('/etc/init.d/rpcd'))
	system([ '/etc/init.d/rpcd', 'reload' ]);
