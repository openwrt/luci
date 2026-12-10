// Copyright MOSSDeF, 2023 Stan Grishin <stangri@melmac.ca>
// This code wouldn't have been possible without help from:
// - [@stokito](https://github.com/stokito)
// - [@vsviridov](https://github.com/vsviridov)
// noinspection JSAnnotator

"require ui";
"require rpc";
"require form";
"require baseclass";

var pkg = {
	get Name() {
		return "https-dns-proxy";
	},
	get ReadmeCompat() {
		return "";
	},
	get URL() {
		return (
			"https://docs.mossdef.org/" +
			pkg.Name +
			"/" +
			(pkg.ReadmeCompat ? pkg.ReadmeCompat + "/" : "")
		);
	},
	get DonateURL() {
		return (
			"https://docs.mossdef.org/" +
			pkg.Name +
			"/" +
			(pkg.ReadmeCompat ? pkg.ReadmeCompat + "/" : "") +
			"#donate"
		);
	},
	templateToRegexp: function (template) {
		if (template)
			return new RegExp(
				"^" +
				template
					.split(/(\{\w+\})/g)
					.map((part) => {
						let placeholder = part.match(/^\{(\w+)\}$/);
						if (placeholder) return `(?<${placeholder[1]}>.*?)`;
						else return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
					})
					.join("") +
				"$"
			);
		return new RegExp("");
	},
	templateToResolver: function (template, args) {
		if (template) return template.replace(/{(\w+)}/g, (_, v) => args[v]);
		return null;
	},
	// HTML-escape an untrusted scalar value with LuCI's %h format specifier so
	// config-derived text (listen address, resolver URL) reflected into status
	// cannot inject markup when appended via innerHTML by E()/dom.create.
	escapeInfo: function (info) {
		return info != null && info !== "" ? "%h".format(info) : info;
	},
};

const getInitList = rpc.declare({
	object: "luci." + pkg.Name,
	method: "getInitList",
	params: ["name"],
});

const getInitStatus = rpc.declare({
	object: "luci." + pkg.Name,
	method: "getInitStatus",
	params: ["name"],
});

const getPlatformSupport = rpc.declare({
	object: "luci." + pkg.Name,
	method: "getPlatformSupport",
	params: ["name"],
});

const getProviders = rpc.declare({
	object: "luci." + pkg.Name,
	method: "getProviders",
	params: ["name"],
});

const getServiceInfo = rpc.declare({
	object: "service",
	method: "list",
	params: ["name", "verbose"],
});

const _setInitAction = rpc.declare({
	object: "luci." + pkg.Name,
	method: "setInitAction",
	params: ["name", "action"],
	expect: { result: false },
});

var RPC = {
	listeners: [],
	on: function (event, callback) {
		var pair = { event: event, callback: callback };
		this.listeners.push(pair);
		return function unsubscribe() {
			this.listeners = this.listeners.filter(function (listener) {
				return listener !== pair;
			});
		}.bind(this);
	},
	emit: function (event, data) {
		this.listeners.forEach(function (listener) {
			if (listener.event === event) {
				listener.callback(data);
			}
		});
	},
	getInitList: function (name) {
		getInitList(name).then(
			function (result) {
				this.emit("getInitList", result);
			}.bind(this)
		);
	},
	getInitStatus: function (name) {
		getInitStatus(name).then(
			function (result) {
				this.emit("getInitStatus", result);
			}.bind(this)
		);
	},
	getPlatformSupport: function (name) {
		getPlatformSupport(name).then(
			function (result) {
				this.emit("getPlatformSupport", result);
			}.bind(this)
		);
	},
	getProviders: function (name) {
		getProviders(name).then(
			function (result) {
				this.emit("getProviders", result);
			}.bind(this)
		);
	},
	getServiceInfo: function (name, verbose) {
		getServiceInfo(name, verbose).then(
			function (result) {
				this.emit("getServiceInfo", result);
			}.bind(this)
		);
	},
	setInitAction: function (name, action) {
		_setInitAction(name, action).then(
			function (result) {
				this.emit("setInitAction", result);
			}.bind(this)
		);
	},
};

var status = baseclass.extend({
	render: function () {
		return Promise.all([
			L.resolveDefault(getInitStatus(pkg.Name), {}),
			L.resolveDefault(getProviders(pkg.Name), {}),
			L.resolveDefault(getServiceInfo(pkg.Name, true), {}),
		]).then(function (data) {
			var text;
			var reply = {
				status: (data[0] && data[0][pkg.Name]) || {
					enabled: null,
					running: null,
					force_dns_active: null,
					version: null,
				},
				providers: (data[1] && data[1][pkg.Name]) || [{ title: "empty" }],
				ubus: (data[2] && data[2][pkg.Name]) || {
					instances: {},
				},
			};
			reply.providers.sort(function (a, b) {
				return _(a.title).localeCompare(_(b.title));
			});
			reply.providers.push({
				title: "Custom",
				template: "{option}",
				params: { option: { type: "text" } },
			});

			var header = E("h2", {}, _("HTTPS DNS Proxy - Status"));
			var statusTitle = E(
				"label",
				{ class: "cbi-value-title", for: pkg.Name + "-status" },
				_("Service Status")
			);
			if (reply.status.version) {
				if (reply.status.running) {
					text = _("Version %s - Running.").format(reply.status.version);
					if (reply.status.force_dns_active) {
						text += "<br />" + _("Force DNS ports:");
						reply.status.force_dns_ports.forEach((element) => {
							text += " " + element;
						});
						text += ".";
					}
				} else {
					if (reply.status.enabled) {
						text = _("Version %s - Stopped.").format(reply.status.version);
					} else {
						text = _("Version %s - Stopped (Disabled).").format(
							reply.status.version
						);
					}
				}
			} else {
				text = _("Not installed or not found");
			}
			var statusText = E("output", { id: pkg.Name + "-status" }, text);
			var statusField = E("div", { class: "cbi-value-field" }, statusText);
			var statusDiv = E("div", { class: "cbi-value" }, [
				statusTitle,
				statusField,
			]);

			var instancesDiv = [];
			if (reply.ubus.instances && Object.keys(reply.ubus.instances).length > 0) {
				var instancesTitle = E(
					"label",
					{ class: "cbi-value-title", for: pkg.Name + "-instances" },
					_("Service Instances")
				);
				text = "";
				Object.values(reply.ubus.instances).forEach((element) => {
					var resolver;
					var address;
					var port;
					var name;
					var option;
					var found;
					element.command.forEach((param, index, arr) => {
						if (param === "-r") resolver = arr[index + 1];
						if (param === "-a") address = arr[index + 1];
						if (param === "-p") port = arr[index + 1];
					});
					resolver = resolver || "Unknown";
					address = address || "127.0.0.1";
					port = port || "Unknown";
					reply.providers.forEach((prov) => {
						let regexp = pkg.templateToRegexp(prov.template);
						if (!found && regexp.test(resolver)) {
							found = true;
							name = _(prov.title);
							let match = resolver.match(regexp);
							if (match[1] != null) {
								if (
									prov.params &&
									prov.params.option &&
									prov.params.option.options
								) {
									prov.params.option.options.forEach((opt) => {
										if (opt.value === match[1]) option = _(opt.description);
									});
									name += " (" + option + ")";
								} else {
									if (match[1] !== "") name += " (" + match[1] + ")";
								}
							}
						}
					});
					if (address === "127.0.0.1")
						text += _("%s%s%s proxy on port %s.%s").format(
							"<strong>",
							pkg.escapeInfo(name),
							"</strong>",
							pkg.escapeInfo(port),
							"<br />"
						);
					else
						text += _("%s%s%s proxy at %s on port %s.%s").format(
							"<strong>",
							pkg.escapeInfo(name),
							"</strong>",
							pkg.escapeInfo(address),
							pkg.escapeInfo(port),
							"<br />"
						);
				});
				var instancesText = E("output", { id: pkg.Name + "-instances" }, text);
				var instancesDescr = E("div", { class: "cbi-value-description" },
					_(
						"Please %sdonate%s to support development of this project.",
					).format(
						"<a href='" + pkg.DonateURL + "' target='_blank'>",
						"</a>",
					));
				var instancesField = E("div", { class: "cbi-value-field" }, [
					instancesText,
					E("br"),
					instancesDescr,
				]);
				instancesDiv = E("div", { class: "cbi-value" }, [
					instancesTitle,
					instancesField,
				]);
			}

			var btn_gap = E("span", {}, "&#160;&#160;");
			var btn_gap_long = E(
				"span",
				{},
				"&#160;&#160;&#160;&#160;&#160;&#160;&#160;&#160;"
			);
			var btn_start = E(
				"button",
				{
					class: "btn cbi-button cbi-button-apply",
					disabled: true,
					click: function (ev) {
						ui.showModal(null, [
							E(
								"p",
								{ class: "spinning" },
								_("Starting %s service").format(pkg.Name)
							),
						]);
						return RPC.setInitAction(pkg.Name, "start");
					},
				},
				_("Start")
			);

			var btn_action = E(
				"button",
				{
					class: "btn cbi-button cbi-button-apply",
					disabled: true,
					click: function (ev) {
						ui.showModal(null, [
							E(
								"p",
								{ class: "spinning" },
								_("Restarting %s service").format(pkg.Name)
							),
						]);
						return RPC.setInitAction(pkg.Name, "restart");
					},
				},
				_("Restart")
			);

			var btn_stop = E(
				"button",
				{
					class: "btn cbi-button cbi-button-reset",
					disabled: true,
					click: function (ev) {
						ui.showModal(null, [
							E(
								"p",
								{ class: "spinning" },
								_("Stopping %s service").format(pkg.Name)
							),
						]);
						return RPC.setInitAction(pkg.Name, "stop");
					},
				},
				_("Stop")
			);

			var btn_enable = E(
				"button",
				{
					class: "btn cbi-button cbi-button-apply",
					disabled: true,
					click: function (ev) {
						ui.showModal(null, [
							E(
								"p",
								{ class: "spinning" },
								_("Enabling %s service").format(pkg.Name)
							),
						]);
						return RPC.setInitAction(pkg.Name, "enable");
					},
				},
				_("Enable")
			);

			var btn_disable = E(
				"button",
				{
					class: "btn cbi-button cbi-button-reset",
					disabled: true,
					click: function (ev) {
						ui.showModal(null, [
							E(
								"p",
								{ class: "spinning" },
								_("Disabling %s service").format(pkg.Name)
							),
						]);
						return RPC.setInitAction(pkg.Name, "disable");
					},
				},
				_("Disable")
			);

			if (reply.status.enabled) {
				btn_enable.disabled = true;
				btn_disable.disabled = false;
				if (reply.status.running) {
					btn_start.disabled = true;
					btn_action.disabled = false;
					btn_stop.disabled = false;
				} else {
					btn_start.disabled = false;
					btn_action.disabled = true;
					btn_stop.disabled = true;
				}
			} else {
				btn_start.disabled = true;
				btn_action.disabled = true;
				btn_stop.disabled = true;
				btn_enable.disabled = false;
				btn_disable.disabled = true;
			}

			var buttonsTitle = E(
				"label",
				{ class: "cbi-value-title", for: pkg.Name + "-buttons" },
				_("Service Control")
			);
			var buttonsText = E("output", { id: pkg.Name + "-buttons" }, [
				btn_start,
				btn_gap,
				btn_action,
				btn_gap,
				btn_stop,
				btn_gap_long,
				btn_enable,
				btn_gap,
				btn_disable,
			]);
			var buttonsField = E("div", { class: "cbi-value-field" }, buttonsText);
			var buttonsDiv = reply.status.version
				? E("div", { class: "cbi-value" }, [buttonsTitle, buttonsField])
				: "";
			return E("div", {}, [header, statusDiv, instancesDiv, buttonsDiv]);
		});
	},
});

RPC.on("setInitAction", function (reply) {
	ui.hideModal();
	location.reload();
});

return baseclass.extend({
	status: status,
	pkg: pkg,
	getInitStatus: getInitStatus,
	getPlatformSupport: getPlatformSupport,
	getProviders: getProviders,
	getServiceInfo: getServiceInfo,
});
