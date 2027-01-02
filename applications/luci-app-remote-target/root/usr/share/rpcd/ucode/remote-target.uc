'use strict';

import * as ssh from 'remote-target.ssh';
import * as discovery from 'remote-target.discovery';
import * as uci from 'remote-target.uci';
import * as hw from 'remote-target.hw';
import * as transfer from 'remote-target.transfer';

const methods = {
	discover: {
		args: { users: [] },
		call: function(req) {
			return discovery.discover(req);
		}
	},
	host_key: {
		args: { ip: 'string' },
		call: (req) => ssh.getHostKey(req.args?.ip)
	},
	trust_host_key: {
		args: { ip: 'string', fingerprints_json: 'string' },
		call: (req) => ssh.trustHostKey(req.args?.ip, req.args?.fingerprints_json)
	},
	authorize: {
		args: { ip: 'string', user: 'string', password: 'string' },
		call: (req) => ssh.authorize(req.args?.ip, req.args?.user, req.args?.password)
	},
	probe: {
		args: { ip: 'string', user: 'string', use_legacy: true },
		call: (req) => discovery.probe(req)
	},
	uci_call: {
		args: { ip: 'string', user: 'string', action: 'string', params_json: 'string', use_legacy: true },
		call: (req) => uci.handleCall(req)
	},
	hw_call: {
		args: { ip: 'string', user: 'string', object: 'string', method: 'string', params_json: 'string', use_legacy: true },
		call: (req) => hw.handleCall(req, false)
	},
	hw_call_write: {
		args: { ip: 'string', user: 'string', object: 'string', method: 'string', params_json: 'string', use_legacy: true },
		call: (req) => hw.handleCall(req, true)
	},
	upload_chunk: {
		args: { ip: 'string', user: 'string', path: 'string', data: 'string', append: true, finalize: true, use_legacy: true, free_ram: true },
		call: (req) => transfer.uploadChunk(req)
	},
	backup: {
		args: { ip: 'string', user: 'string', use_legacy: true },
		call: (req) => transfer.backup(req)
	},
	download_mtd: {
		args: { ip: 'string', user: 'string', mtd: 0, offset: 0, use_legacy: true },
		call: (req) => transfer.downloadMtd(req)
	},
	exec: {
		args: { ip: 'string', user: 'string', command: 'string', args: 'string', use_legacy: true },
		call: (req) => transfer.handleExec(req)
	}
};

return { 'remote-target': methods };
