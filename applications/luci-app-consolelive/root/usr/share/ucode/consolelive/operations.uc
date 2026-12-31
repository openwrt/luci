import { check, plain, problem } from 'consolelive.core';
import { provider, broker, ROOM } from 'consolelive.platforms';

export function perform(req, fetch) {
	let args = req.args || {};
	if (req.op == 'broker') {
		let settings = req.web ? { broker: req.options.dy_broker, broker_key: req.options.dy_broker_key } : req.options;
		return broker(settings, fetch).request(args.op, args.id, args.fields);
	}
	let account = provider(req.work, req.name, req.options, req.web, fetch);
	if (args.session)
		check(account.session() === args.session && account.authorized(), 'login');
	switch (req.op) {
	case 'refresh':
		return account.refresh();
	case 'forget':
		return account.logout();
	case 'login':
		return account.signIn(args.code);
	case 'inspect':
		if (req.web || !account.stored().nickname)
			account.identify();
		return req.web ? {} : { ...account.room(), session: account.session() };
	case 'room':
		return account.room();
	case 'grant':
		return account.grant(args.id, args.open_id);
	case 'start':
		return account.start(args.open_id, args.key);
	case 'end':
		try { account.end(args.record); }
		catch (e) {
			// A lost acknowledgement is resolved only by the same offline room.
			let room = account.room();
			check(!room.is_streaming && '' + room.room_id === args.record.room_id &&
			      room.open_id === args.record.open_id, problem(e));
		}
		return;
	case 'chat':
		let room = account.room();
		check(!room.is_banned, 'restricted');
		check(room.is_streaming, 'offline');
		let result = account.api(ROOM + 'ws-start', { post: true });
		check(account.session() === args.session && account.authorized(), 'login');
		return { room: '' + room.room_id, conn: plain(result.conn_id, 512), info: result.websocket_info };
	case 'beat':
		return account.api(ROOM + 'ws-heartbeat', { json: true, fields: { conn_id: args.conn } });
	}
	die('invalid');
};
