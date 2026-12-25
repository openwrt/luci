-- Copyright 2008 Steven Barth <steven@midlink.org>
-- Copyright 2008 Jo-Philipp Wich <jow@openwrt.org>
-- Licensed to the public under the Apache License 2.0.

module("luci.controller.openvpn", package.seeall)

function index()
	entry( {"admin", "vpn", "openvpn"}, cbi("openvpn"), _("OpenVPN") ).acl_depends = { "luci-app-openvpn" }
	entry( {"admin", "vpn", "openvpn", "basic"},    cbi("openvpn-basic"),    nil ).leaf = true
	entry( {"admin", "vpn", "openvpn", "advanced"}, cbi("openvpn-advanced"), nil ).leaf = true
	entry( {"admin", "vpn", "openvpn", "file"},     form("openvpn-file"),    nil ).leaf = true
	entry( {"admin", "vpn", "openvpn", "upload"},   post("ovpn_upload"))
end

-- Accounts with read access reach these pages as well
function has_write_access()
	local util = require("luci.util")
	local rv   = util.ubus("session", "access", {
		ubus_rpc_session = require("luci.dispatcher").context.authsession,
		scope = "access-group", object = "luci-app-openvpn",
		["function"] = "write"
	})

	return (type(rv) == "table" and rv.access == true)
end

function ovpn_upload()
	local fs      = require("nixio.fs")
	local http    = require("luci.http")
	local util    = require("luci.util")
	local uci     = require("luci.model.uci").cursor()
	local upload  = http.formvalue("ovpn_file")
	local name    = http.formvalue("instance_name2")

	if not has_write_access() then
		http.status(403, "Forbidden")
		http.write("Permission denied")
		return
	end

	local basedir = "/etc/openvpn"
	-- SECURITY FIX: Validate instance_name2 to prevent path traversal
	-- Allow only alphanumeric, underscore, and hyphen (standard UCI naming)
	if not name or not name:match("^[a-zA-Z0-9_-]+$") then
		http.status(400, "Bad Request")
		http.write("Invalid instance name")
		return
	end
	local file    = basedir.. "/" ..name.. ".ovpn"

	if not fs.stat(basedir) then
		fs.mkdir(basedir)
	end

	if name and upload then
		local fp

		http.setfilehandler(
			function(meta, chunk, eof)
				local data = chunk:gsub("\r\n", "\n")

				if not fp and meta and meta.name == "ovpn_file" then
					fp = io.open(file, "w")
				end
				if fp and data then
					fp:write(data)
				end
				if fp and eof then
					fp:close()
				end
			end
		)

		if fs.access(file) then
			if not uci:get_first("openvpn", name) then
				uci:set("openvpn", name, "openvpn")
				uci:set("openvpn", name, "config", file)
				uci:save("openvpn")
				uci:commit("openvpn")
			end
		end
	end
	http.redirect(luci.dispatcher.build_url('admin/vpn/openvpn'))
end
