'use strict';
'require baseclass';
'require rpc';

var callListUsers = rpc.declare({
	object: 'luci.ksmbd',
	method: 'listUsers',
	expect: { users: [] }
});

var callSetUser = rpc.declare({
	object: 'luci.ksmbd',
	method: 'setUser',
	params: [ 'username', 'password' ]
});

var callDeleteUser = rpc.declare({
	object: 'luci.ksmbd',
	method: 'deleteUser',
	params: [ 'username', 'force' ],
	expect: { '': {} }
});

var cache = null;

function runSequential(items, fn, onEach) {
	return items.reduce(function(chain, item) {
		return chain.then(function() {
			return fn(item);
		}).then(function(res) {
			if (res && res.error)
				throw new Error(res.error);
			if (onEach)
				onEach(item);
		});
	}, Promise.resolve());
}

return baseclass.extend({
	isValidUsername: function(u) {
		return typeof u === 'string' && /^[^\x00-\x20:\x7f-][^\x00-\x20:\x7f]{0,46}$/.test(u);
	},

	getUsers: function(reload) {
		if (!cache || reload)
			cache = L.resolveDefault(callListUsers(), []);
		return cache;
	},

	setUsers: function(entries, onEach) {
		return runSequential(entries, function(entry) {
			return callSetUser(entry.username, entry.password);
		}, onEach);
	},

	deleteUsers: function(usernames, onEach) {
		return runSequential(usernames, function(username) {
			return callDeleteUser(username, false);
		}, onEach);
	}
});
