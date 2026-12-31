// One cancellable confirmation, shared by account login and studio grants.
// A late poll cannot replace an already submitted or cancelled reply.
import * as loop from 'uloop';
import { check, millis, problem } from 'consolelive.core';

export function challenge(options) {
	let method = options.kind, id = options.id, remote = options.broker;
	let controlsRoom = method == 'douyin' || method == 'external';
	let timer, busy = false, closed = false, cancelled = false;
	let state = { kind: method, id, until: 0, link: options.link || '', desktop: options.desktop || '' };

	function seconds() {
		return max(0, int((state.until - millis()) / 1000));
	}

	function finish(error, value, refused) {
		if (closed)
			return;
		closed = true;
		timer?.cancel();
		if (remote && !controlsRoom)
			options.api('broker', { op: 'discard', id }, () => {});
		options.done(cancelled || error, value, refused);
	}

	function validate(value) {
		if (method == 'grant')
			return options.provider.grantCallback(value, id, options.fields.open_id);
		if (method == 'oauth' || method == 'douyin_web')
			return options.provider.callback(value, id);
		if (method == 'device_login')
			check(value?.authorized === true, 'response');
		return value;
	}

	function poll() {
		if (cancelled || closed)
			return finish('cancelled');
		if (millis() >= state.until)
			return finish('expired');
		if (state.reply)
			return finish(null, state.reply);
		if (!remote) {
			timer = loop.timer(max(1, state.until - millis()), poll);
			return;
		}
		busy = true;
		options.api('broker', { op: 'poll', id }, (error, data) => {
			busy = false;
			if (closed)
				return;
			if (cancelled || state.reply || millis() >= state.until)
				return poll();
			if (error && error != 'network')
				return finish(error);
			options.warning?.(error);
			if (!error && data.state == 'ready') {
				let result;
				try { result = validate(data.result); }
				catch (e) { return finish(problem(e)); }
				return finish(null, result);
			}
			// A mobile host first reserves the job, then waits for its SDK.
			if (!error && data.state != 'waiting' && !(method == 'douyin' && data.state == 'claimed')) {
				if (data.state == 'uncertain')
					return finish('unknown_start');
				return finish(data.state == 'expired' ? 'expired' : 'denied');
			}
			timer = loop.timer(options.interval || 2000, poll);
		});
	}

	function opened(error, data) {
		busy = false;
		if (error || (remote && data.state != 'waiting'))
			return finish(error || 'broker', null, true);
		if (cancelled)
			return finish('cancelled');
		state.until = millis() + 300000;
		options.ready?.();
		poll();
	}

	state.begin = () => {
		if (remote) {
			busy = true;
			options.api('broker', { op: 'open', id, fields: { ...(options.fields || {}), kind: method } }, opened);
		}
		else
			opened();
	};
	state.cancel = reason => {
		cancelled = reason || 'cancelled';
		if (!busy)
			finish(cancelled);
	};
	state.show = () => {
		check(!closed && !cancelled && !state.reply && seconds(), 'expired');
		return { kind: method, link: state.link, desktop: state.desktop, seconds: seconds(), automatic: !!remote };
	};
	state.submit = value => {
		state.show();
		check(options.provider && !controlsRoom, 'action');
		state.reply = validate(value);
		if (!busy) {
			timer?.cancel();
			timer = loop.timer(1, poll);
		}
	};
	state.seconds = seconds;
	return state;
};
