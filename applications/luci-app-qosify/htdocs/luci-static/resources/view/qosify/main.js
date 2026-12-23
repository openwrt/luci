// SPDX-License-Identifier: MIT
'use strict';
'require view';
'require fs';
'require ui';
'require uci';
'require poll';
'require rpc';
'require dom';
'require view.qosify.zip as zip';

var UCI_PATH='/etc/config/qosify';
var RULES_DIR='/etc/qosify/';
var DEFAULT_RULES='00-defaults.conf';
var RULES_PATH=RULES_DIR+DEFAULT_RULES;
var DSCP=['CS0','CS1','CS2','CS3','CS4','CS5','CS6','CS7','AF11','AF12','AF13','AF21','AF22','AF23','AF31','AF32','AF33','AF41','AF42','AF43','EF','VA','NQB','LE','DF'];
var OVH=['none','manual','conservative','ethernet','docsis','pppoe-ptm','bridged-ptm','pppoe-vcmux','pppoe-llcsnap','pppoa-vcmux','pppoa-llc','bridged-vcmux','bridged-llcsnap','ipoa-vcmux','ipoa-llcsnap'];
var ENCAP=['atm','noatm','ptm'];
var MODES=['diffserv3','diffserv4','diffserv8','besteffort','precedence'];
var MAP_ROWS=200;
// Bar length is (row/largest row)^BAR_EXP: the largest row fills the track and a
// 0.1% row still shows at a tenth of it, so a bulk download does not hide the rest.
var BAR_EXP=1/3;
// codepoints[] in map.c.
var DSCP_VAL={CS0:0,DF:0,LE:1,CS1:8,AF11:10,AF12:12,AF13:14,CS2:16,AF21:18,AF22:20,
	AF23:22,CS3:24,AF31:26,AF32:28,AF33:30,CS4:32,AF41:34,AF42:36,AF43:38,CS5:40,
	VA:44,NQB:45,EF:46,CS6:48,CS7:56};
// Counters order: EF first, then codepoint descending. LE (1) and CS1 (8) are
// CAKE's Background tin, so they sort below best effort; -1 is anything
// __qosify_map_dscp_value() would reject and sorts below them.
var DSCP_BULK={1:1,8:1};
// Within an AF class the lowest drop precedence leads: AF41, AF42, AF43.
function dscpRank(v){return v<0?-1000:DSCP_BULK[v]?v-100:v===46?100:v>=10&&v<=38&&!(v&1)&&(v&7)?(v&56)+8-(v&7):v;}
// Colour by sorted class name, so a class keeps its colour as the bars reorder.
function qc(n){return 'var(--qos-c-'+n+')';}
var CN_COLORS=['blue','green','orange','purple','red','cyan','brown','pink'].map(qc);
// qosify_map_stats() appends these two default slots for traffic no rule matched.
var CN_DEF={tcp_default:'dscp_default_tcp',udp_default:'dscp_default_udp'};
// A class with no codepoint to place in a tin.
var CN_NONE=qc('none');
// CAKE's DSCP to tin tables in sch_cake.c, already put through tin_order, so each
// digit is the column qosify-status prints that tin in. besteffort is one tin.
var TIN_MAP={besteffort:'0',
	precedence:'0000000011111111222222223333333344444444555555556666666677777777',
	diffserv8:'2012422212121212524242423232323262323232622262627222222272222222',
	diffserv4:'1011211101111111212121212121212131212121311131313111111131111111',
	diffserv3:'1011211101111111111111111111111111111111111121212111111121111111'};
// Colour per tin, same index as TIN_MAP and the qosify-status tin columns, so a
// class bar takes the colour of the tin its codepoint lands in. One colour per kind
// of traffic across modes: red bulk, blue best effort, yellow video, green voice;
// diffserv8 and precedence add their extra tins between them. The names are
// qosify.css tokens, so the theme supplies the colours in light and dark.
var TIN_COLORS={besteffort:['blue'],
	precedence:['blue','red','purple','yellow','orange','green','forest','pine'],
	diffserv8:['grey','red','blue','yellow','cyan','purple','green','forest'],
	diffserv4:['red','blue','yellow','green'],
	diffserv3:['red','blue','green']};
for(var tk in TIN_COLORS)TIN_COLORS[tk]=TIN_COLORS[tk].map(qc);
// q_cake.c names the tins of a three- and four-tin mode and numbers any other
// count from Tin 0, lowest priority first, as qosify-status prints them.
function unitLabel(u){return u==='bytes'?_('Bytes'):_('Packets');}
var HAS_CFG=/(^|\n)[ \t]*config[ \t]/;
function tinName(n,i){return n===3?[_('Bulk'),_('Best Effort'),_('Voice')][i]:n===4?[_('Bulk'),_('Best Effort'),_('Video'),_('Voice')][i]:_('Tin %d').format(i);}
// qosify.init handles 'alias' with add_class and 'device' with add_interface,
// so those section types share the option set of class / interface.
var OPT_DESC={
	defaults:_('List of files with port/IP/host mappings'),
	timeout:_('Default timeout for dynamically added entries'),
	dscp_default_tcp:_('Default DSCP value for TCP packets'),
	dscp_default_udp:_('Default DSCP value for UDP packets'),
	dscp_icmp:_('DSCP value for ICMP packets'),
	dscp_prio:_('DSCP value for priority-marked packets'),
	dscp_bulk:_('DSCP value for bulk-marked packets'),
	prio_max_avg_pkt_len:_('Maximum average packet length for marking a flow as priority'),
	bulk_trigger_pps:_('Number of packets per second to trigger bulk flow detection'),
	bulk_trigger_timeout:_('Time below bulk_trigger_pps threshold until a bulk flow mark is removed'),
	value:_('DSCP value for ingress and egress, where they are not set'),
	ingress:_('DSCP value for ingress'),
	egress:_('DSCP value for egress'),
	name:_('netifd interface (config interface) or netdev (config device) to enable QoS on'),
	disabled:_('Skip this section'),
	bandwidth_up:_('Uplink bandwidth (same format as tc)'),
	bandwidth_down:_('Downlink bandwidth (same format as tc)'),
	bandwidth:_('Bandwidth for both directions, where bandwidth_up or bandwidth_down is not set'),
	'if.ingress':_('Enable ingress shaping'),
	'if.egress':_('Enable egress shaping'),
	mode:_('CAKE diffserv mode'),
	nat:_('Enable CAKE NAT host detection via conntrack'),
	host_isolate:_('Enable CAKE host isolation'),
	autorate_ingress:_('Enable CAKE automatic rate estimation for ingress'),
	multiqueue:_('Use cake_mq instead of cake on devices with more than one queue'),
	overhead_type:_('CAKE overhead keyword added to options; manual uses overhead and overhead_encap'),
	overhead:_('Adds overhead <bytes> when overhead_type is manual'),
	overhead_encap:_('Adds atm, noatm or ptm when overhead_type is manual'),
	overhead_mpu:_('Adds mpu <bytes>'),
	overhead_vlan:_('Adds ether-vlan once per level (1 or 2)'),
	ingress_options:_('CAKE ingress options'),
	egress_options:_('CAKE egress options'),
	options:_('CAKE options for ingress + egress')
};
// Quick Add grids hold at most this many options per table.
var QA_COLS=7;
// tc get_rate64() units; a bare number is bits per second. Not CAKE's unlimited:
// qosify sends a set value as "bandwidth <value>", which get_rate64() refuses for
// a word, so the qdisc is not created. An empty bandwidth is what runs unlimited.
var RATE=/^\d+(\.\d+)?((k|m|g|t)?(bit|bps)|(ki|mi|gi|ti)(bit|bps))?$/i;
// interface_create() drops a name of IFNAMSIZ (16) or more, or with a quote.
var NAME_MAX=15;
// class_map has QOSIFY_MAX_CLASS_ENTRIES slots for class and alias sections.
var CLASS_MAX=16;
// true once qosify.init passes multiqueue (cake_mq); null is unknown. OpenWrt
// added it with qosify b3ee50e, which also takes port 65535 (1501e09 and beeb87e stop at 65534).
var MQ_OK=null;
function portMax(){return MQ_OK?65535:65534;}
// Before c698349 qosify masks the + flag out before it tests it; b3ee50e has the fix.
function plusHelp(){return _('Only override the DSCP value if it is zero')+(MQ_OK===false?' '+_('(this qosify build does not honour the +)'):'');}
// cmd_add_qdisc() only attaches cake_mq where /sys/class/net/<dev>/queues has more
// than one tx (egress) or rx (ingress, the ifb) queue, so a single-queue device
// such as pppoe-wan gets plain cake. MQ_DEV is that device for the quick settings
// section and MQ_MULTI whether it has several queues; null is unknown.
var MQ_DEV=null,MQ_MULTI=null;

// luci.setInitAction was dropped from luci-base in 4440b267d. rc.init cannot be
// limited to one script by an rpcd ACL, so the init script is run through
// file.exec, which the ACL grants for /etc/init.d/qosify only.
// rc.common exits with the code of the last command it ran, so a start whose
// service_started() (24.10) gives up waiting on ubus exits 1 while procd keeps
// the instance up. start, stop and restart are judged by the service state the
// callers poll afterwards; only reload, enable and disable fail on the code.
var RC_CODE_CHECKED={reload:true,enable:true,disable:true};
function callRcInit(name,action){
	return fs.exec('/etc/init.d/'+name,[action]).then(function(r){
		if(r&&r.code&&RC_CODE_CHECKED[action])throw new Error(_('%s %s exited with code %d').format(name,action,r.code));
		return r;
	});
}
// rc.list, service.list and qosify.status raise. Without reject:true a ubus
// status code (6 when the ACL no longer covers the object, 4 when it is gone)
// stays in result[0] and expect{'':{}} rewrites it to the same {} a working
// call with nothing to report returns, so a call that never ran cannot be told
// from one that ran and found nothing. Each site catches the rejection to null.
// skip_running_check keeps rc.list from forking `qosify running`, which waits
// on ubus for up to 10s while rpcd kills it after 3s.
var callRcList=rpc.declare({
	object:'rc',
	method:'list',
	params:['name','skip_running_check'],
	expect:{'':{}},
	reject:true
});
var callQosifyStatus=rpc.declare({
	object:'qosify',
	method:'status',
	expect:{'':{}},
	reject:true
});
// reload re-reads the files in the defaults list (qosify_map_reload()) and
// nothing else; check_devices re-runs qosify_iface_check(). Both return an
// empty reply, so without reject:true a failure would read as success.
var callQosifyReload=rpc.declare({
	object:'qosify',
	method:'reload',
	reject:true
});
var callQosifyCheckDevices=rpc.declare({
	object:'qosify',
	method:'check_devices',
	reject:true
});
// get_stats and dump are in qosify 1501e09 (24.10, 25.12) and master; the
// get_stats reply shape differs by build and is rendered as found.
var callQosifyStats=rpc.declare({
	object:'qosify',
	method:'get_stats',
	expect:{'':{}},
	reject:true
});
var callQosifyDump=rpc.declare({
	object:'qosify',
	method:'dump',
	expect:{'':{}},
	reject:true
});
// add takes a dscp, an optional timeout and string arrays per match type; remove
// is the same method without dscp (UBUS_METHOD_MASK). Unset arguments drop out.
var DYN_KEYS=['ipv4','ipv6','tcp_port','udp_port','dns'];
var callQosifyAdd=rpc.declare({object:'qosify',method:'add',params:['dscp','timeout'].concat(DYN_KEYS),reject:true});
var callQosifyRemove=rpc.declare({object:'qosify',method:'remove',params:DYN_KEYS,reject:true});
// get_stats zeroes what it has just reported when reset is set.
var callQosifyStatsReset=rpc.declare({object:'qosify',method:'get_stats',params:['reset'],expect:{'':{}},reject:true});
// dump type_name to the add/remove argument it came from.
var DYN_ARG={ipv4_addr:'ipv4',ipv6_addr:'ipv6',tcp_port:'tcp_port',udp_port:'udp_port',dns:'dns'};
// dump puts ports last and lists addresses learned from DNS as user entries, so ports and
// patterns are listed first and the MAP_ROWS cut falls on the addresses.
var DYN_ORD={tcp_port:0,udp_port:1,dns:2,ipv4_addr:3,ipv6_addr:4};
function dynArgs(k,v){return DYN_KEYS.map(function(x){return x===k?[v]:undefined;});}
var callIfStatus=rpc.declare({
	object:'network.interface',
	method:'status',
	params:['interface'],
	expect:{'':{}},
	reject:true
});
// A config interface resolves to its l3_device, as qosify does; down or unknown
// leaves MQ_MULTI null and the row shown.
function mqProbe(){
	var sn=ifSect(),w=(sn&&uci.get('qosify',sn.id))||{},n=w.name;
	MQ_DEV=MQ_MULTI=null;
	if(!n||MQ_OK===false)return Promise.resolve();
	return (sn.type==='device'?Promise.resolve(n):callIfStatus(n).then(function(r){return r.l3_device||null;})).then(function(d){
		if(!d||!/^[\w.@:-]+$/.test(d))return;
		return fs.list('/sys/class/net/'+d+'/queues').then(function(l){
			var tx=0,rx=0;
			l.forEach(function(e){if(/^tx-/.test(e.name))tx++;else if(/^rx-/.test(e.name))rx++;});
			MQ_DEV=d;MQ_MULTI=tx>1||rx>1;
		});
	}).catch(function(){MQ_DEV=MQ_MULTI=null;});
}
var callServiceList=rpc.declare({
	object:'service',
	method:'list',
	params:['name'],
	expect:{'':{}},
	reject:true
});
var callUciRevert=rpc.declare({
	object:'uci',
	method:'revert',
	params:['config'],
	reject:true
});
var callFilesList=rpc.declare({object:'qosify.files',method:'list',reject:true});
var callFileRead=rpc.declare({object:'qosify.files',method:'read',params:['name'],reject:true,nobatch:true});
var callFileWrite=rpc.declare({object:'qosify.files',method:'write',params:['name','data','expected'],reject:true,nobatch:true});
var callFileDelete=rpc.declare({object:'qosify.files',method:'delete',params:['name'],reject:true});
var callFileRestore=rpc.declare({object:'qosify.files',method:'restore',params:['name','data'],reject:true,nobatch:true});

// uci.unload() empties the config until the reply, so the last values stay until then
// and are kept when the call fails.
var CFG_BAD=false;
function reloadUci(){
	var old=uci.state.values.qosify,p;
	uci.unload('qosify');
	p=uci.load('qosify').then(function(){CFG_BAD=false;},function(e){CFG_BAD=true;throw e;});
	if(old)uci.state.values.qosify=old;
	return p;
}
// 0 when the file is empty, or uci cannot parse it.
function cfgCount(){return CFG_BAD?0:uci.sections('qosify').length;}
function configPath(name){return name==='qosify'?UCI_PATH:RULES_DIR+name;}
function listConfigs(){
	return callFilesList().then(function(result){
		if(result&&result.unavailable)throw new Error(_('Could not read %s. Try downloading again.').format(configPath(result.unavailable)));
		if(!result||!Array.isArray(result.files))throw new Error(_('The rules file list could not be read.'));
		result.files.sort(function(a,b){return a.name.localeCompare(b.name);});
		return result;
	});
}
function readConfig(name){
	return callFileRead(name).then(function(file){
		if(!file||typeof file.data!=='string')throw new Error(_('Read error'));
		return file;
	});
}
function configBytes(data){return Uint8Array.from(atob(data),function(c){return c.charCodeAt(0);});}
function configText(data){return new TextDecoder().decode(configBytes(data));}
function configData(text){
	var bytes=new TextEncoder().encode(text),binary='';
	for(var i=0;i<bytes.length;i++)binary+=String.fromCharCode(bytes[i]);
	return btoa(binary);
}
function readConfigText(name){
	return readConfig(name).then(function(file){return configText(file.data).replace(/\r\n/g,'\n');});
}
function restoreConfig(name,text){
	return callFileRestore(name,configData(text)).then(function(result){
		if(!result||!result.saved)throw new Error(_('Could not write %s. The file may have changed on disk.').format(configPath(name)));
	});
}

function isRunning(r){
	try{var i=r.qosify.instances;for(var k in i)if(i[k].running)return true;}catch(e){}
	return false;
}
function runPid(r){
	try{var i=r.qosify.instances;for(var k in i)if(i[k].running&&i[k].pid)return i[k].pid;}catch(e){}
	return 0;
}

function clsOpt(c){var d=c.ingress===c.egress?c.egress:(c.ingress||'-')+'/'+(c.egress||'-');return c.name+(d?' ('+d+')':'');}
function trim(s){return (s||'').trim();}
function $(id){return document.getElementById(id);}

// ingress/egress/nat/host_isolate/autorate_ingress/multiqueue reach the daemon through
// qosify.init's `add_option boolean` -> json_add_boolean -> !!atoi(), so only a
// non-zero number is true: 'true', 'on' and 'yes' all mean off.
function numBool(v,def){
	if(v==null||v==='')return !!def;
	var n=parseInt(v,10);
	return !isNaN(n)&&n!==0;
}
// `disabled` is read with config_get_bool, which accepts the word forms in
// lower case only, so 'True' or 'ON' count as unset.
function uciBool(v,def){
	if(v==null||v==='')return !!def;
	switch(String(v)){
	case '1':case 'on':case 'true':case 'yes':case 'enabled':return true;
	case '0':case 'off':case 'false':case 'no':case 'disabled':return false;
	}
	return !!def;
}
function boolNum(v){return /^-?\d+$/.test(String(v==null?'':v));}

// ubus call qosify status -> { devices:{}, interfaces:{ <name>:{ active,... } } }
function statusActive(st){
	var groups=['interfaces','devices'],i,k,t;
	for(i=0;i<groups.length;i++){
		t=st&&st[groups[i]];
		for(k in t)if(t[k]&&t[k].active)return true;
	}
	return false;
}
// The same for the one section given, whose status key is its `option name`.
function sectActive(st,sn,w){
	var t=st&&st[sn&&sn.type==='device'?'devices':'interfaces'];
	return !st?null:sn?!!(t&&t[w.name]&&t[w.name].active):statusActive(st);
}
function statusCount(st){
	var groups=['interfaces','devices'],i,k,t,n=0;
	for(i=0;i<groups.length;i++){
		t=st&&st[groups[i]];
		for(k in t)if(t[k]&&t[k].active)n++;
	}
	return n;
}

function countRules(text){
	var n=0,lines=(text||'').split('\n');
	for(var i=0;i<lines.length;i++){
		var l=lines[i],h=l.indexOf('#');
		if(h>=0)l=l.slice(0,h);
		if(trim(l))n++;
	}
	return n;
}

// ubusd drops a client whose message passes 1 MiB, and dump has 100-120 bytes for every
// port of a range. DYN_PORTS holds the ports added over ubus, which no file shows, and
// RULE_INDEX is the last file list that was read, for when a later one fails.
var DUMP_PORTS=7000,DYN_PORTS=new Set(),DYN_HUNG=false,DYN_PID=0,RULE_INDEX=null;
// A restart drops the added entries, so a new pid starts with none.
function runSeen(r){
	var pid=runPid(r);
	if(pid&&pid!==DYN_PID){if(DYN_PID){DYN_PORTS=new Set();DYN_HUNG=false;}DYN_PID=pid;}
	return isRunning(r);
}
// The dump, or null when it did not answer. A reply corrects DYN_PORTS, as a port may have
// been removed or have expired. A dump that hangs was over the limit, from ports
// added before this page was loaded, and is not asked for again.
function askDump(){
	var n=DYN_PORTS,t=performance.now();
	return callQosifyDump().then(function(r){
		if(DYN_PORTS===n)DYN_PORTS=new Set((r.entries||[]).filter(function(e){return e&&e.user&&!e.file&&/_port$/.test(e.type);}).map(function(e){return e.type+e.addr;}));
		return r;
	},function(){
		if(performance.now()-t>10000)DYN_HUNG=true;
		return null;
	});
}
function countPorts(text){
	return text.split('\n').reduce(function(n,l){
		var m=/^\s*(?:tcp|udp):(\w+)(?:-(\w+))?\s/.exec(l),a=m?dscpNum(m[1]):null,b=m&&m[2]?dscpNum(m[2]):a;
		return a!==null&&b!==null&&b>=a&&b<=65535?n+b-a+1:n;
	},0);
}
function dumpFits(index){
	return !DYN_HUNG&&((index||RULE_INDEX||{}).files||[]).reduce(function(n,f){
		var c=f.loaded===false?null:RULE_COUNTS.get(f.name);
		return n+(c?c.ports:0);
	},DYN_PORTS.size)<=DUMP_PORTS;
}

// Cached entry and port count per rules file, keyed by name; refreshed when size or mtime change.
var RULE_COUNTS=new Map();
function fillRuleCounts(index){
	if(!index||!index.files)return Promise.resolve(index);
	return Promise.all(index.files.map(function(f){
		var c=RULE_COUNTS.get(f.name);
		if(c&&c.size===f.size&&c.mtime===f.mtime)return null;
		return readConfig(f.name).then(function(file){
			var text=configText(file.data);
			RULE_COUNTS.set(f.name,{size:f.size,mtime:f.mtime,n:countRules(text),ports:countPorts(text)});
		}).catch(function(){RULE_COUNTS.delete(f.name);});
	})).then(function(){return RULE_INDEX=index;});
}

// qosify.init splits `list defaults` on whitespace before it expands globs, so a
// name with a space is written with [[:space:]] in its place, so that it still matches
// that one file only.
function rulePattern(name){
	if(!/^[A-Za-z0-9._+ -]+\.conf$/.test(name)||name.charAt(0)==='.')return null;
	return RULES_DIR+name.replace(/ /g,'[[:space:]]');
}
// Points every config defaults section at the one pattern, or adds a section when
// there is none. qosify.init reads `defaults` from each section with config_get, so
// an `option defaults` line and quoted names (config 'defaults', list 'defaults')
// count as well; they are all replaced by one `list defaults` line.
var DEF_SEC=/^\s*config\s+(['"]?)defaults\1(\s|[#;]|$)/,DEF_OPT=/^\s*(list|option)\s+(['"]?)defaults\2(\s|$)/;
function setDefaultsList(text,pattern){
	var lines=text.split('\n'),out=[],inDef=false,seen=false,done=false,i,l;
	var item="\tlist defaults '"+pattern+"'";
	// A section that had no defaults line gets one after its last option.
	function add(){
		var n=out.length;
		while(/^\s*(#|$)/.test(out[n-1]))n--;
		out.splice(n,0,item);
	}
	for(i=0;i<lines.length;i++){
		l=lines[i];
		if(/^\s*(config|package)\s/.test(l)){
			if(inDef&&!done)add();
			inDef=DEF_SEC.test(l);
			done=false;
			if(inDef)seen=true;
			out.push(l);
			continue;
		}
		if(inDef&&DEF_OPT.test(l)){
			if(!done){out.push(item);done=true;}
			continue;
		}
		out.push(l);
	}
	if(inDef&&!done)add();
	if(!seen){
		while(out.length&&out[out.length-1]==='')out.pop();
		out.push('');out.push('config defaults');out.push(item);out.push('');
	}
	return out.join('\n');
}
// Names of the files the saved config makes qosify load, from configuredRules() in the
// rpcd plugin; null when unknown.
function activeRuleNames(index){
	if(!index||!index.files)return null;
	var a=index.files.filter(function(f){return f.loaded;}).map(function(f){return f.name;});
	return index.files.some(function(f){return f.loaded==null;})?null:a;
}

var RULE_SLOT=/^0[1-5]-[A-Za-z0-9._+ -]+\.conf$/;
// base64 plus the JSON around it must fit uhttpd's 64 KB limit on a ubus POST.
var MAX_FILE=48128;
function sizeError(d){return new TextEncoder().encode(d).length>MAX_FILE?_('File too large (max 47KB)'):null;}
// The config or rules file a ZIP path stands for, or null for one a restore leaves out.
function restoreName(path){
	var m=path.replace(/\\/g,'/').match(/(?:^|\/)etc\/(?:config\/(qosify)|qosify\/([^/]+))$/),n=m?(m[1]||m[2]):null;
	return n==='qosify'||n===DEFAULT_RULES||RULE_SLOT.test(n)?n:null;
}
function readUpload(f){
	return new Promise(function(res,rej){
		if(f.size<1)return rej(_('Empty file'));
		if(f.size>MAX_FILE)return rej(_('File too large (max 47KB)'));
		var r=new FileReader();
		r.onload=function(){
			// UTF-16 is known by its byte order mark; anything else has to be valid UTF-8.
			var b=new Uint8Array(r.result),t,enc=b[0]===255&&b[1]===254?'utf-16le':b[0]===254&&b[1]===255?'utf-16be':'utf-8';
			try{t=new TextDecoder(enc,{fatal:true}).decode(b);}
			catch(e){return rej(_('File is not UTF-8 text'));}
			res(t.replace(/\r\n/g,'\n'));
		};
		r.onerror=function(){rej(_('Read error'));};
		r.readAsArrayBuffer(f);
	});
}
function validateUci(d){
	if(/\x00/.test(d))return _('Binary content rejected');
	if(!HAS_CFG.test(d))return _('No valid UCI config stanzas');
	var big=sizeError(d);
	if(big)return big;
	var hard=cfgLint(cfgOpts(d)).filter(function(x){return x.hard;});
	return hard.length?hard.map(function(x){return x.t;}).join('; '):null;
}

function validateRules(d){
	if(/\x00/.test(d))return _('Binary content rejected');
	var big=sizeError(d);
	if(big)return big;
	var lines=d.split('\n');
	for(var i=0;i<lines.length;i++){
		var l=lines[i];
		if((l.length<256?l.length:new TextEncoder().encode(l).length)>1023)return _('Line %d is longer than 1023 characters — the rule loader reads fixed-size lines and would split it, comment included').format(i+1);
	}
	return null;
}
function fmtSize(n){return n<1024?n+'B':(n/1024).toFixed(1)+'K';}
function fmtMtime(t){if(!t)return '';return new Date(t*1000).toLocaleString();}
function fmtShare(p){
	if(!p)return '0%';
	if(p<0.1)return '<0.1%';
	return '%s%%'.format(p<10?p.toFixed(1):Math.round(p));
}

// The shaping section Quick Settings edits, or null. Prefers the first enabled
// section, and accepts `config device` since qosify.init feeds both section
// types through add_interface(). An anonymous section has a synthetic .name
// (cfgXXXXXX / newXXXXXX) that never appears in the file, so name is left empty
// for it and setOpts() locates the block by per-type ordinal instead.
function ifSect(){
	var a=[];
	['interface','device'].forEach(function(t){
		var i=0;
		uci.sections('qosify',t,function(s){
			a.push({type:t,id:s['.name'],name:s['.anonymous']?'':s['.name'],idx:i++,on:!uciBool(s.disabled,false)});
		});
	});
	for(var j=0;j<a.length;j++)if(a[j].on)return a[j];
	return a.length?a[0]:null;
}
// --- Mirrors qosify.init add_interface() and cmd_add_qdisc() in interface.c ---
// nat defaults to 1 for interfaces and 0 for devices; host_isolate defaults on.
function ifCfg(s,dev){
	return {
		bw_up:s.bandwidth_up||s.bandwidth||'',
		bw_dn:s.bandwidth_down||s.bandwidth||'',
		// tc reads diffserv as diffserv4.
		mode:s.mode==='diffserv'?'diffserv4':s.mode||'diffserv4',
		ingress:numBool(s.ingress,true),
		egress:numBool(s.egress,true),
		host_isolate:numBool(s.host_isolate,true),
		autorate:numBool(s.autorate_ingress,false),
		nat:numBool(s.nat,!dev)
	};
}
function hasNat(v){return /(^|\s)nat(\s|$)/.test(v||'');}
// tc's cake parser takes overhead -64 to 256 and mpu 0 to 256.
function byteOk(v,min){return /^-?\d+$/.test(v)&&+v>=min&&+v<=256;}
// Keys the daemon will silently drop, given the rest of the section.
function ifLint(s,dev){
	var w=[],c=ifCfg(s,dev);
	if(!s.name)w.push(_('name is not set — qosify.init sends an empty device name and this section is never applied'));
	else if(String(s.name).length>NAME_MAX||/'/.test(s.name))w.push(_('name "%s" is dropped by qosify — it takes at most %d characters and no quote').format(s.name,NAME_MAX));
	if(s.mode&&s.mode!=='diffserv'&&MODES.indexOf(s.mode)<0)w.push(_('mode "%s" is not a CAKE diffserv mode — tc refuses the qdisc, so nothing is shaped although qosify reports the section active').format(s.mode));
	['bandwidth_up','bandwidth_down','bandwidth'].forEach(function(k){
		if(s[k]&&!RATE.test(String(s[k])))w.push(_('%s "%s" is not a tc rate — tc refuses the qdisc, so nothing is shaped although qosify reports the section active').format(k,s[k]));
	});
	if(s.overhead_type&&OVH.indexOf(s.overhead_type)<0)w.push(_('overhead_type "%s" is not one qosify.init knows, so no overhead is set').format(s.overhead_type));
	if(s.overhead_type==='manual'){
		if(s.overhead&&!byteOk(s.overhead,-64))w.push(_('%s "%s" is not a whole number from %d to %d — tc refuses the qdisc').format('overhead',s.overhead,-64,256));
		if(s.overhead_encap&&ENCAP.indexOf(s.overhead_encap)<0)w.push(_('overhead_encap "%s" is not atm, noatm or ptm — tc refuses the qdisc').format(s.overhead_encap));
	}
	if(s.overhead_mpu&&!byteOk(s.overhead_mpu,0))w.push(_('%s "%s" is not a whole number from %d to %d — tc refuses the qdisc').format('overhead_mpu',s.overhead_mpu,0,256));
	if(s.overhead_vlan&&!/^\d+$/.test(s.overhead_vlan))w.push(_('overhead_vlan "%s" is not 0, 1 or 2 — qosify.init adds no ether-vlan').format(s.overhead_vlan));
	if(MQ_OK===false&&numBool(s.multiqueue,false))w.push(_('multiqueue is set, but this qosify.init does not pass it to qosify'));
	if(!c.host_isolate&&c.nat){
		var ne=hasNat(s.options)||hasNat(s.egress_options);
		var ni=hasNat(s.options)||hasNat(s.ingress_options);
		if(!ne&&!ni)w.push(_('nat is not sent: qosify only emits nat/nonat inside the host_isolate branch. CAKE does accept flows plus nat — put nat in options to apply it'));
		else if(!ne||!ni)w.push(_('nat only reaches %s — put it in options, or in both ingress_options and egress_options').format(ne?'egress':'ingress'));
	}
	if(s.overhead_type!=='manual'&&(s.overhead||s.overhead_encap))w.push(_('overhead and overhead_encap are ignored unless overhead_type is manual'));
	if(!c.ingress&&!c.egress)w.push(_('ingress and egress are both 0 — nothing is shaped'));
	if(c.egress&&!c.bw_up)w.push(_('no bandwidth_up or bandwidth — egress CAKE runs unlimited'));
	if(c.ingress&&!c.bw_dn)w.push(_('no bandwidth_down or bandwidth — ingress CAKE runs unlimited'));
	['ingress','egress','nat','host_isolate','autorate_ingress','multiqueue'].forEach(function(k){
		if(s[k]!=null&&s[k]!==''&&!boolNum(s[k]))w.push(_('%s is set to "%s" — qosify converts it with atoi(), so anything but a non-zero number means off').format(k,s[k]));
	});
	if(s.disabled!=null&&s.disabled!==''&&!/^(0|1|on|off|true|false|yes|no|enabled|disabled)$/.test(String(s.disabled)))
		w.push(_('disabled is set to "%s" — config_get_bool does not recognise that, so the section stays enabled').format(s.disabled));
	return w;
}
// Locate config blocks in raw UCI text: {type,name,start,end} (end = last statement,
// as a comment below it may belong to the next section). Headers may be bare, single-
// or double-quoted — all three are valid UCI — and uci ends a token at # and treats ;
// as a statement separator, so a trailing comment or `config x; option y z` is a
// header too.
function unq(s){return String(s||'').replace(/^["']|["']$/g,'');}
function cfgSections(txt){
	var out=[],cur=null,lines=(txt||'').split('\n');
	for(var i=0;i<lines.length;i++){
		var head=lines[i].replace(/#[\s\S]*$/,'').split(';')[0];
		var m=/^\s*config\s+(\S+)(?:\s+(\S+))?\s*$/.exec(head);
		if(m){cur={type:unq(m[1]),name:unq(m[2]),start:i,end:i};out.push(cur);}
		else if(cur&&!/^\s*(#|$)/.test(lines[i]))cur.end=i;
	}
	return out;
}
// Section objects from raw UCI text for cfgLint(), read statement by
// statement as libuci does: each line is cut at an unquoted # and split at unquoted
// ;, adjacent quoted and bare parts join into one word, and a config statement opens
// a section wherever it stands. A statement with a backslash outside '' (an escape or
// line continuation) or an open quote (a multi-line value) cannot be followed line by
// line, so it is listed in '.bad' and refused by cfgLint(), as is a tc-bound key (TCK)
// that is not one value and a statement uci refuses. rpcd parses strictly, so one such
// statement makes the whole file unreadable for LuCI, while qosify.init (uci -S) drops
// or merges the section.
var TCK=/^(bandwidth(_up|_down)?|mode|(ingress_|egress_)?options|overhead(_encap|_mpu)?)$/;
function cfgStmts(l){return (l.replace(/^((?:[^'"#]|'[^']*'|"[^"]*")*)#[\s\S]*$/,'$1').match(/(?:[^'";]|'[^']*'|"[^"]*"|['"])+/g)||[]);}
function uciWords(st){
	var w=[],cur=null,m,re=/[ \t-\r]+|'([^']*)'|"([^"\\]*)"|([^ \t-\r'"\\]+)|([\s\S])/g;
	while((m=re.exec(st))){
		if(m[4]!=null)return null;
		if(/^[ \t-\r]/.test(m[0])){if(cur!=null)w.push(cur);cur=null;}
		else cur=(cur||'')+(m[1]!=null?m[1]:m[2]!=null?m[2]:m[3]);
	}
	if(cur!=null)w.push(cur);
	return w;
}
function cfgOpts(txt){
	var top={'.type':'config','.name':UCI_PATH},out=[],o=null,types=Object.create(null);
	function bad(x,k){(x['.bad']=x['.bad']||[]).push(k);}
	(txt||'').split('\n').forEach(function(l){
		// After a ; uci takes, drops or refuses the rest of the line, depending on what comes before it.
		if(/;/.test(l.replace(/'[^']*'|"[^"]*"/g,'""').replace(/#[\s\S]*$/,'')))bad(o||top,trim(l));
		cfgStmts(l).forEach(function(st){
			var w=uciWords(st),k;
			if(!w||(w.length&&!/^\s*[a-z]+(\s|$)/.test(st)))return bad(o||top,trim(st));
			if(!w.length||(w[0]==='package'&&w.length===2))return;
			if(w[0]==='config'){
				o={'.type':w[1]||'','.name':w[2]||''};out.push(o);
				if(!/^[!-~]+$/.test(w[1]||'')||w.length>3||(w[2]&&(!/^\w+$/.test(w[2])||(types[w[2]]=types[w[2]]||w[1])!==w[1])))bad(o,trim(st));
				return;
			}
			k=w[1]||'';
			if(!o||(w[0]!=='option'&&w[0]!=='list')||!/^\w+$/.test(k)||w.length>3)return bad(o||top,trim(st));
			if(w.length<3){if(TCK.test(k))bad(o,k);return;}
			if(w[0]==='list')(o[k]=[].concat(o[k]||[])).push(w[2]);
			// uci skips an empty value, so an earlier one stays.
			else if(w[2]||o[k]==null)o[k]=w[2];
		});
	});
	return top['.bad']?[top].concat(out):out;
}
// Values are spliced into a single-quoted UCI string: strip quotes and line breaks,
// or a stray newline injects arbitrary option/config lines into the file.
function qv(v){return v==null?'':String(v).replace(/['"\r\n]/g,'');}
// Set/remove options inside one config block, preserving every other byte of the
// file (comments, ordering, lists, unknown options). kv[key]===null deletes.
// idx = ordinal among sections of this type, used when name is empty (anonymous).
function setOpts(txt,type,name,idx,kv){
	txt=(txt||'').replace(/\r\n/g,'\n');
	var lines=(txt||'').split('\n'),secs=cfgSections(txt),s=null,n=0,i,k;
	for(i=0;i<secs.length;i++){
		if(secs[i].type!==type)continue;
		if(name?secs[i].name===name:n++===idx){s=secs[i];break;}
	}
	// uci merges blocks of one name and the last one wins, so editing the first has no effect.
	if(name&&secs.filter(function(x){return x.type===type&&x.name===name;}).length>1)throw new Error(_('%s is in the file more than once — edit %s directly').format(name,UCI_PATH));
	if(!s){
		var blk=["config "+type+(name?" '"+name+"'":'')];
		for(k in kv)if(kv[k]!=null)blk.push("\toption "+k+" '"+qv(kv[k])+"'");
		var t=(txt||'').trimEnd();
		return (t?t+'\n\n':'')+blk.join('\n')+'\n';
	}
	var out=[lines[s.start]],seen={};
	for(i=s.start+1;i<=s.end;i++){
		// An option name may be quoted ('bandwidth_up'), as libuci reads it.
		var lm=/^\s*list\s+(\S+)(\s|$)/.exec(lines[i]),lk=lm&&unq(lm[1]);
		if(lm&&(lk in kv))throw new Error(_('%s is a list in this section — edit %s directly').format(lk,UCI_PATH));
		var m=/^\s*option\s+(\S+)\s+([\s\S]*)$/.exec(lines[i]),ok=m&&unq(m[1]);
		if(m&&(ok in kv)){
			// Replacing the line would drop a second statement after ; or leave the rest
			// of a value that runs onto the next line.
			var st=cfgStmts(lines[i]);
			if(st.length>1||!uciWords(st[0]||''))throw new Error(_('%s is not one plain statement in this section — edit %s directly').format(ok,UCI_PATH));
			seen[ok]=1;
			var cm=/^(?:[^'"#]|'[^']*'|"[^"]*")*(#[\s\S]*)$/.exec(lines[i]);
			if(kv[ok]!=null)out.push("\toption "+ok+" '"+qv(kv[ok])+"'"+(cm?' '+cm[1]:''));
			continue;
		}
		out.push(lines[i]);
	}
	for(k in kv)if(!seen[k]&&kv[k]!=null)out.push("\toption "+k+" '"+qv(kv[k])+"'");
	return lines.slice(0,s.start).concat(out,lines.slice(s.end+1)).join('\n');
}
// Non-blocking sanity pass: flag rule targets that are neither a defined class,
// a DSCP codepoint, nor a raw numeric value.
// __qosify_map_dscp_value() parses raw values with strtoul(base 0), so a leading
// zero means octal: 077 is 63 and valid, 08 is not a number at all.
function dscpNum(v){
	if(/^0[xX][0-9a-fA-F]+$/.test(v))return parseInt(v,16);
	if(/^0[0-7]+$/.test(v))return parseInt(v,8);
	if(/^(0|[1-9]\d*)$/.test(v))return parseInt(v,10);
	return null;
}
// NQB is in qosify from 298754f, the get_stats "classes" table from 0edbc51 two
// commits on. OpenWrt went from 1501e09 (24.10, 25.12) to b3ee50e, now 143d71d
// (master), so a reply with "classes" means NQB is known, one without it means not;
// null is unknown.
var NQB_OK=null;
function nqbSeen(st){if(st)NQB_OK=!!st.classes;}
function dscpList(){return NQB_OK===false?DSCP.filter(function(d){return d!=='NQB';}):DSCP;}
// A value __qosify_map_dscp_value() takes, or a class name where
// qosify_map_dscp_value() also checks classes (cls given).
function dscpOk(v,cls){
	v=String(v).replace(/^\+/,'');
	if(cls&&cls.indexOf(v)>=0)return true;
	if(dscpList().indexOf(v)>=0)return true;
	var n=dscpNum(v);
	return n!==null&&n<64;
}
// Match keys qosify_map_parse_line() loads: ports 1-portMax() (strtoul base 0),
// one address for inet_pton(), or a dns pattern.
function portOk(p){
	var a=p.split('-'),x=dscpNum(a[0]),y=a.length>1?dscpNum(a[1]):x;
	return a.length<3&&x!==null&&y!==null&&x>=1&&y>=x&&y<=portMax();
}
function ip4Ok(a){return /^((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.|$)){4}$/.test(a)&&!/\.$/.test(a);}
function ip6Ok(a){
	if(!/^[0-9a-fA-F:.]+$/.test(a)||a.indexOf(':')<0)return false;
	try{new URL('http://['+a+']/');return true;}catch(e){return false;}
}
function matchOk(k){
	// musl's regcomp() refuses a pattern that starts with a repetition, so no entry is made.
	if(/^(dns|dns_c|dns_q):./.test(k))return !/^[^:]*:\/[*+?{]/.test(k);
	if(/^(tcp|udp):/.test(k))return portOk(k.slice(4));
	if(k.indexOf(':')>=0)return ip6Ok(k);
	if(k.indexOf('.')>=0)return ip4Ok(k);
	return false;
}
function ruleWarn(txt,names){
	var w=[],bad=[],bare=[],xtra=[],mt=[],up=[],lines=(txt||'').split('\n');
	function add(a,v){if(a.length<5&&a.indexOf(v)<0)a.push(v);}
	for(var i=0;i<lines.length;i++){
		var l=lines[i],h=l.indexOf('#');
		if(h>=0)l=l.slice(0,h);
		if(!trim(l))continue;
		// The loader's isspace() is ASCII only: a no-break space or BOM is part of a field.
		l=trim(l.replace(/[^\S\t-\r ]/g,'?'));
		var f=l.split(/\s+/);
		if(f.length<2){add(bare,String(i+1));continue;}
		if(f.length>2){add(xtra,String(i+1));continue;}
		if(!matchOk(f[0]))add(mt,String(i+1));
		else if(/^dns(_[cq])?:.*[A-Z]/.test(f[0]))add(up,String(i+1));
		if(!dscpOk(f[1],names))add(bad,f[1].replace(/^\+/,''));
	}
	if(bare.length)w.push(_('No DSCP target on line %s — qosify skips single-field lines').format(bare.join(', ')));
	if(xtra.length)w.push(_('More than two fields on line %s — qosify reads the rest of the line as the DSCP value and skips it').format(xtra.join(', ')));
	if(mt.length)w.push(_('Match not loaded by qosify on line %s — ports 1-%d, one IPv4/IPv6 address (no CIDR or %%zone), or dns:, dns_c:, dns_q: (a dns:/ regex cannot start with *, +, ? or {)').format(mt.join(', '),portMax()));
	// __qosify_map_set_entry() looks a pattern up as written but stores it in lower case.
	if(up.length)w.push(_('Capital letters in the dns pattern on line %s — qosify drops such a pattern on every second reload, so write it in lower case').format(up.join(', ')));
	if(bad.length)w.push(_('Unknown class/DSCP target: %s').format(bad.join(', '))+(NQB_OK===false&&bad.indexOf('NQB')>=0?' '+_('(this qosify build has no NQB)'):''));
	return w;
}
// dscp_* and class values in config sections (uci.get objects or cfgOpts()).
// Defaults-level dscp_prio/dscp_bulk/dscp_icmp failing makes qosify_ubus_config()
// return before the interfaces are applied; the rest is dropped quietly.
// cmd_add_qdisc() pastes bandwidth, mode and the options unquoted into a tc
// command run with sh -c as root, and qosify.init folds overhead, overhead_encap
// and overhead_mpu into options. From qosify 143d71d (master) check_str() drops a
// value with any byte outside TCV, a mode falling back to diffserv4; 1501e09
// (24.10, 25.12) refuses only a quote. No tc rate or CAKE keyword needs more, so
// TCV holds on every build, a list checked as config_get joins it, with spaces.
var TCV=/^[A-Za-z0-9._ -]*$/;
// The integer keys go through jshn's atoll(), which keeps only leading digits.
var INTK=['timeout','prio_max_avg_pkt_len','bulk_trigger_pps','bulk_trigger_timeout'];
// qosify keeps the flow keys in 8 and 16 bits, and qosify_map_gc() multiplies timeout
// by 1000 in an int.
var INTMAX={timeout:2147483,prio_max_avg_pkt_len:65535,bulk_trigger_pps:65535,bulk_trigger_timeout:255};
function cfgLint(secs){
	var w=[],cls=[],al=[],val=Object.create(null),nc=0;
	secs.forEach(function(s){
		if(s['.type']!=='class'&&s['.type']!=='alias')return;
		nc++;
		if(!s['.name'])return;
		// uci merges blocks of one name, and the last value wins.
		if(val[s['.name']])nc--;
		else (s['.type']==='class'?cls:al).push(s['.name']);
		var v=val[s['.name']]=val[s['.name']]||{};
		for(var k in s)if(s[k]!=='')v[k]=s[k];
	});
	// qosify.init sends class sections, then alias sections, in file order.
	cls=cls.concat(al);
	if(nc>CLASS_MAX)w.push({load:true,t:_('%d class and alias sections — qosify has %d class slots, so %s and the rules using them are dropped').format(nc,CLASS_MAX,cls.slice(CLASS_MAX).join(', ')||'-')});
	// A class whose codepoint does not parse is freed and leaves its slot to the next one.
	cls=cls.filter(function(c){
		return ['ingress','egress'].every(function(k){var v=val[c][k]||val[c].value;return !v||dscpOk(v);});
	}).slice(0,CLASS_MAX);
	secs.forEach(function(s){
		var t=s['.type'],n=s['.name']||t;
		(s['.bad']||[]).forEach(function(k){w.push({hard:true,t:_('%s: "%s" is refused by uci or cannot be checked — use config, option or list, names of letters, digits and _ not shared by two section types, and one plain or fully quoted value with no backslash').format(n,k)});});
		if(t==='defaults'||t==='class'||t==='alias')INTK.forEach(function(k){
			// A timeout of -1 is ~0 in qosify: the entry does not expire.
			if(s[k]==null||s[k]===''||(k==='timeout'&&String(s[k])==='-1'))return;
			if(!/^-?\d+$/.test(String(s[k])))w.push({t:_('%s: %s "%s" is not a whole number — qosify.init passes it through atoll(), which keeps only the leading digits').format(n,k,s[k])});
			else if(k==='timeout'&&+s[k]>INTMAX[k])w.push({t:_('%s: timeout %s is above %d — the timer in qosify overflows and the daemon can hang').format(n,s[k],INTMAX[k])});
			else if(+s[k]<0||+s[k]>INTMAX[k])w.push({t:_('%s: %s %s is not from 0 to %d — qosify cuts it to a different value or ignores it').format(n,k,s[k],INTMAX[k])});
		});
		if(t==='interface'||t==='device'){
			['bandwidth_up','bandwidth_down','bandwidth','mode','ingress_options','egress_options','options','overhead','overhead_encap','overhead_mpu'].forEach(function(k){
				if(s[k]&&!TCV.test([].concat(s[k]).join(' ')))w.push({hard:true,t:_('%s: %s may only contain letters, digits, spaces, dots, underscores and hyphens — qosify 143d71d (snapshots) drops it otherwise, and 24.10 and 25.12 paste it into a tc command run with sh -c as root').format(n,k)});
			});
		}
		else if(t==='defaults'){
			['dscp_prio','dscp_bulk','dscp_icmp'].forEach(function(k){
				if(s[k]!=null&&s[k]!==''&&!dscpOk(s[k],cls))w.push({hard:true,t:_('%s: %s "%s" is not a class, codepoint or 0-63 — qosify rejects the whole config and interface changes are not applied').format(n,k,s[k])});
			});
			['dscp_default_tcp','dscp_default_udp'].forEach(function(k){
				if(s[k]!=null&&s[k]!==''&&!dscpOk(s[k],cls))w.push({t:_('%s: %s "%s" is not a class, codepoint or 0-63 — qosify ignores it').format(n,k,s[k])});
				else if(s[k]&&cls.indexOf(String(s[k]).replace(/^\+/,''))<0)w.push({t:_('%s: %s "%s" marks nothing — in qosify only a class name here marks the traffic no rule matches').format(n,k,s[k])});
			});
		}
		else if(t==='class'||t==='alias'){
			['ingress','egress'].forEach(function(k){
				var v=s[k]||s.value;
				if(v&&!dscpOk(v))w.push({t:_('%s: %s "%s" is not a codepoint or 0-63 — qosify drops this class and the rules using it').format(n,k,v)});
			});
			['dscp_prio','dscp_bulk'].forEach(function(k){
				if(s[k]!=null&&s[k]!==''&&!dscpOk(s[k],cls))w.push({t:_('%s: %s "%s" is not a class, codepoint or 0-63 — qosify turns off dscp_prio and dscp_bulk detection for this class').format(n,k,s[k])});
			});
			// An unset dscp_bulk or dscp_prio is 0xff, which no class slot matches.
			[['bulk_trigger_pps','dscp_bulk'],['prio_max_avg_pkt_len','dscp_prio']].forEach(function(p){
				if(+s[p[0]]>0&&!s[p[1]])w.push({t:_('%s: %s is set without %s — qosify then leaves matching packets unmarked').format(n,p[0],p[1])});
			});
		}
	});
	return w;
}
// E() and dom.content() set a lone string child as innerHTML and append array
// members as text nodes. Messages and cells carry values from the config, the
// rules file and qosify's replies, so every string goes in as text.
function tx(v){return typeof v==='string'?[v]:v;}

var noteSeen={};
function notify(msg,kind){
	var key=String(msg),old=noteSeen[key];
	// Only while it is on screen: Dismiss fades a note out, then removes it.
	if(old&&old.isConnected&&!old.classList.contains('fade-out'))return null;
	var n=ui.addNotification(null,E('p',{},tx(key)),kind||'info');
	if(!n)return null;
	noteSeen[key]=n;
	var ms=(kind==='danger')?10000:(kind==='warning')?8000:5000;
	setTimeout(function(){
		if(noteSeen[key]===n)delete noteSeen[key];
		if(n&&n.parentNode)n.parentNode.removeChild(n);
	},ms);
	return n;
}

// Stock LuCI markup: themes style .cbi-section, .table, .label and
// .cbi-value already, so qosify.css only draws the section boxes.
function badge(kind,t){return E('span',{'class':kind?'label '+kind:'label'},tx(t));}
function desc(t){return E('div',{'class':'cbi-value-description'},tx(t));}
function sdesc(t){return E('div',{'class':'cbi-section-descr'},tx(t));}
function kvRow(k,v,id){return E('tr',{'class':'tr'},[E('td',{'class':'td left','width':'33%'},tx(k)),E('td',{'class':'td left','id':id||null},tx(v))]);}
function kvTable(rows,id){return E('table',{'class':'table','id':id||null},rows);}
function emRow(t){return E('tr',{'class':'tr placeholder'},E('td',{'class':'td'},E('em',{},tx(t))));}
function emP(t){return E('p',{},E('em',{},tx(t)));}
function gridTable(head,rows,empty){
	return E('table',{'class':'table cbi-section-table'},[E('tr',{'class':'tr cbi-section-table-titles'},head.map(function(h){return E('th',{'class':'th'},h);}))]
		.concat(rows.length?rows.map(function(r){return E('tr',{'class':'tr cbi-section-table-row'},r.map(function(c,i){return E('td',{'class':'td','data-title':head[i]},c);}));}):[emRow(empty)]));
}
// A section that folds, its open state kept for the browser session.
function fold(id,title,kids,open){
	var k='qosify.fold.'+id,st=null,d;
	try{st=sessionStorage.getItem(k);}catch(e){}
	d=E('details',{'class':'cbi-section','id':id,'open':(st==null?open:st==='1')?'':null},[E('summary',{},E('h3',{},title))].concat(kids));
	d.addEventListener('toggle',function(){try{sessionStorage.setItem(k,d.open?'1':'0');}catch(e){}});
	return d;
}
function refBox(title,note,rows){
	return E('details',{},[E('summary',{},title),note?E('p',{},note):'',
		rows.length?E('table',{'class':'table'},rows.map(function(r){return kvRow(E('code',{},[document.createTextNode(r[0])]),[document.createTextNode(r[1])]);})):'']);
}
function sect(title,kids,attrs){
	var a=attrs||{};
	a=Object.assign({},a,{'class':'cbi-section'+(a['class']?' '+a['class']:'')});
	return E('div',a,[E('h3',{'id':a.id?a.id+'-title':null},title)].concat(kids||[]));
}
function colTable(cols,kids){
	var sum=cols.reduce(function(t,c){return t+c[1];},0);
	return E('table',{'class':'table','style':'table-layout:fixed'},[E('colgroup',{},cols.map(function(c){
		return E('col',{'style':'width:'+(c[1]*100/sum).toFixed(2)+'%'});}))].concat(kids));
}
function colHead(cols,id){
	return E('div',{'class':'qhead','id':id||null},colTable(cols,E('tr',{'class':'tr table-titles'},
		cols.map(function(c){return E('th',{'class':c[2]?'th qn':'th left'},c[0]);}))));
}
// E() builds HTML elements; the tin donuts are SVG, which needs its namespace.
function svgE(tag,attr){
	var e=document.createElementNS('http://www.w3.org/2000/svg',tag);
	for(var k in attr)e.setAttribute(k,attr[k]);
	return e;
}
function valRow(lbl,el){
	var n=Array.isArray(el)?el[0]:el;
	if(n&&!n.id&&n.querySelector)n=n.querySelector('[id]');
	return E('div',{'class':'cbi-value'},[E('label',{'class':'cbi-value-title','for':(n&&n.id)||null},lbl),E('div',{'class':'cbi-value-field'},el)]);
}

// Remember the size/mtime an editor was loaded from, so a save can tell the
// difference between "the user changed this" and "something else changed the
// file underneath us".
function stampFile(el,st){
	el.dataset.mtime=st?String(st.mtime):'';
	el.dataset.size=st?String(st.size):'';
}
function fileMoved(el,st){
	if(!el||el.dataset.mtime==null)return false;
	var m=st?String(st.mtime):'',z=st?String(st.size):'';
	return el.dataset.mtime!==m||el.dataset.size!==z;
}

// Closes the progress dialog only while it is still the one shown: LuCI's login prompt,
// or a dialog on the page opened meanwhile, may have replaced it.
var busyBox=null;
function busyModal(title,kids){busyBox=kids[0];return ui.showModal(title,kids);}
function busyDone(){if(busyBox&&busyBox.isConnected)ui.hideModal();busyBox=null;}

function confirmDialog(title,text,label,negative){
	return new Promise(function(resolve){
		var done=function(v){ui.hideModal();resolve(v);};
		ui.showModal(title,[
			E('p',{},tx(text)),
			E('div',{'class':'right'},[
				E('button',{'class':'cbi-button','click':function(){done(false);}},_('Cancel')),
				' ',
				E('button',{'class':'cbi-button '+(negative?'cbi-button-negative':'cbi-button-action'),'click':function(){done(true);}},label||_('Continue'))
			])
		]);
	});
}

// Footstrap changes pages without a reload, so window outlives the view: one listener
// for the open page, rather than one more per visit.
var openPage=null;
window.addEventListener('resize',function(){if(openPage)openPage.fitEditor();});

return view.extend({
	handleSaveApply:null,handleSave:null,handleReset:null,
	currentTab:'ov',
	readonly:false,

	load:function(){
		var self=this;
		self.ruleDrafts=new Map();
		self.staged=new Map();
		self.ruleFiles=null;
		self.ruleName='';
		CFG_BAD=false;
		return Promise.all([
			uci.load('qosify').catch(function(){return null;}).then(function(r){return r&&mqProbe().then(function(){return r;});}),
			this.gatherCtx(true),
			callQosifyStats().then(nqbSeen,function(){}),
			L.resolveDefault(fs.read('/etc/init.d/qosify'),null).then(function(t){if(t!=null)MQ_OK=/add_option boolean multiqueue/.test(t);})
		]).then(function(d){
			return self.updateRuleFiles(d[1].files).then(function(){return d;});
		});
	},

	render:function(d){
		var self=this,ctx=d[1];

		this.readonly=!L.hasViewPermission();

		if(d[0]===null)notify(_('The qosify UCI configuration could not be loaded — class and interface lists may be incomplete.'),'warning');
		else this.lintAll(true).forEach(function(t){notify(t,'warning');});

		var root=E('div',{'class':'cbi-map','id':'qos-app'});
		root.appendChild(E('link',{'rel':'stylesheet','href':L.resource('view/qosify/qosify.css')}));
		root.appendChild(E('h2',{},_('qosify')));
		root.appendChild(E('div',{'class':'cbi-map-descr'},_('Traffic shaping and DSCP classification via qosify')));

		var names={ov:'overview',cf:'config',ru:'rules',ad:'advanced',st:'status',cn:'counters'};
		var hash=(location.hash||'').slice(1),want='ov',k;
		for(k in names)if(names[k]===hash)want=k;

		var group=E('div',{});
		[['ov',_('Overview'),this.tabOverview(ctx)],
		 ['cf',_('Config'),this.tabConfig(ctx)],
		 ['ru',_('Rules'),this.tabRules(ctx)],
		 ['st',_('Status'),this.tabStatus(ctx)],
		 ['cn',_('Counters'),this.tabCounters(ctx)],
		 ['ad',_('Advanced'),this.tabAdvanced(ctx)]].forEach(function(t){
			var pane=t[2];
			pane.setAttribute('data-tab',t[0]);
			pane.setAttribute('data-tab-title',t[1]);
			if(t[0]===want)pane.setAttribute('data-tab-active','true');
			pane.addEventListener('cbi-tab-active',function(){
				self.currentTab=t[0];
				try{history.replaceState(history.state,'','#'+names[t[0]]);}catch(e){}
				// The Status tab costs a fork per active interface, so it is fetched
				// when it is opened rather than on every page load; initTabGroup fires
				// this from a requestAnimationFrame, so the pane is in the DOM.
				if(t[0]==='st')self.refreshStatus();
				if(t[0]==='cn')self.refreshCounters();
				if(t[0]==='ru'){self.refreshDyn();self.refreshRuleFiles();}
				if(t[0]==='ad')self.refreshRuleFiles();
				self.fitEditor();
			});
			group.appendChild(pane);
		});
		root.appendChild(group);
		ui.tabs.initTabGroup(group.childNodes);
		this.currentTab=want;
		openPage=this;
		root.firstChild.addEventListener('load',function(){self.fitEditor();});

		if(this.readonly){
			this.applyReadonly(root);
			notify(_('You have read-only access to this page, so editing and service control are disabled.'),'warning');
		}

		this.installPollers();
		return root;
	},

	// Each tab ticks at luci.main.pollinterval, only while it is open. Overview
	// is six ubus calls and no forks; Status and Counters fork qosify-status,
	// which runs tc twice per active interface, so a slow box raises that interval.
	// Poll.step() holds the next tick until the promise this returns settles, and
	// refreshStatus()/refreshCounters() drop a call overlapping the one fired on
	// tab open, so a fork slower than the interval skips ticks instead of stacking up.
	installPollers:function(){
		var self=this;
		poll.add(function(){if(self.currentTab!=='ov'||self._n)return;return self.refreshOverview();});
		poll.add(function(){if(self.currentTab!=='st'||self._n)return;return self.refreshStatus();});
		poll.add(function(){if(self.currentTab!=='cn'||self._n)return;return self.refreshCounters();});
		poll.add(function(){if(self.currentTab!=='ru'||self._n)return;return Promise.all([self.refreshDyn(),self.refreshRuleFiles()]);});
	},

	tabOverview:function(ctx){
		return E('div',{'id':'qos-ov'},[
			E('div',{'class':'cbi-section','id':'qos-svc-sect'},this.buildSvcSect(ctx)),
			E('div',{'class':'cbi-section','id':'qos-qs-sect'},this.buildQsSect(ctx)),
			E('div',{'class':'cbi-section','id':'qos-cfg-sect'},this.buildCfgSect(ctx)),
			this.buildSvcActs(ctx)
		]);
	},

	buildSvcSect:function(ctx){
		return [E('h3',{},_('Service')),this.renderSvcTable(ctx)];
	},

	buildCfgSect:function(ctx){
		return [E('h3',{},_('Files')),this.renderCfgFiles(ctx)];
	},

	buildQsSect:function(ctx){
		var self=this;
		var sn=ifSect();
		var w=(sn&&uci.get('qosify',sn.id))||{};
		// Save writes to the section shown here, whatever the config holds by then.
		// Blank when the file is there but did not load: a save would clear the options in it.
		self._qs={sn:sn,bw:w.bandwidth,blank:!uci.state.values.qosify&&(!ctx.files||!!ctx.files.config),dataset:{orig:'1'}};
		// The form shows the last values that loaded, so a save asks first when these are not in the file.
		stampFile(self._qs,CFG_BAD?null:ctx.cfgStat);
		var enChecked=(w['.name']!=null&&!uciBool(w.disabled,false));
		function chk(name,val){return E('input',{'type':'checkbox','class':'cbi-input-checkbox','id':'q-'+name,'data-q':name,'checked':val?'checked':null});}
		function txt(name,val,ph){return E('input',{'type':'text','class':'cbi-input-text','id':'q-'+name,'data-q':name,'value':val||'','placeholder':ph||''});}
		function sel(name,val,opts,def){
			val=qv(val);
			var s=E('select',{'class':'cbi-input-select','id':'q-'+name,'data-q':name}),sv=val||def,known=false;
			if(def==null)s.appendChild(E('option',{'value':''},'--'));
			opts.forEach(function(o){var a={'value':o};if(sv===o){a.selected='selected';known=true;}s.appendChild(E('option',a,o));});
			if(val&&!known)s.appendChild(E('option',{'value':val,'selected':'selected'},[_('%s (current)').format(val)]));
			return s;
		}
		function num(name,val,ph){var e=txt(name,val,ph);e.type='number';return e;}
		function pane(id,title,rows,top,cls){
			return E('div',{'data-tab':id,'data-tab-title':title,'data-tab-active':id===self._qsTab?'true':null},
				E('div',{'class':'qs-box cbi-section-node'+(cls?' '+cls:'')},(top||[]).concat(rows.map(function(r){return Array.isArray(r)?valRow(r[0],r[1]):r;}))));
		}

		var enBadge=E('span',{'id':'q-en-badge'});
		this.updateEnBadge(enBadge,ctx,enChecked,sn,w);
		// qosify.init passes `option name` to add_interface(); without it the daemon
		// gets an empty device and the section is never applied. Only `config
		// interface` is named after the netifd interface; a `config device` names a
		// netdev (the shipped config has `config device wandev` with `option name
		// wan`), so its section name is never a safe prefill.
		var isDev=!!(sn&&sn.type==='device');
		// qosify.init falls back to option bandwidth for an unset direction.
		var bwPh=w.bandwidth?_('%s (from bandwidth)').format(w.bandwidth):_('e.g. %s').format('850mbit');
		// CAKE is only given nat/nonat when host_isolate is on; otherwise it gets
		// flow isolation and nat has no effect at all.
		var hiCb=chk('host_isolate',numBool(w.host_isolate,true));
		var natNote=desc(_('Only sent with host isolation on — add nat to common CAKE options to force it'));
		natNote.classList.add('qs-note');
		hiCb.addEventListener('change',function(){natNote.style.display=hiCb.checked?'none':'';});
		natNote.style.display=hiCb.checked?'none':'';
		// qosify.init only reads overhead and overhead_encap under overhead_type manual.
		var ovSel=sel('overhead',w.overhead_type,OVH,'none');
		var manRows=[valRow(_('Manual overhead'),[num('ovh_bytes',w.overhead,'--'),desc(_('Sent to CAKE as overhead, in bytes.'))]),
			valRow(_('Encapsulation overhead'),[sel('overhead_encap',w.overhead_encap,ENCAP),desc(_('Sent to CAKE as atm, noatm or ptm.'))])];
		function syncOvh(){manRows.forEach(function(r){r.style.display=ovSel.value==='manual'?'':'none';});}
		ovSel.addEventListener('change',syncOvh);
		syncOvh();
		var grp=E('div',{'class':'qs-panes'},[
			pane('qs-basic',_('Basic'),[
				[_('QoS Enabled'),[E('span',{'class':'qs-ctl'},[chk('enabled',enChecked),' ',enBadge]),desc(_('Unticked sets disabled 1 and qosify skips this section.'))]],
				[isDev?_('Device'):_('Interface'),[txt('name',w.name||(sn?(isDev?'':sn.name):'wan'),_('e.g. %s').format(isDev?'eth0':'wan')),desc(isDev?_('Netdev to enable QoS on. Required.'):_('netifd interface to enable QoS on. Required.'))]],
				[_('Upload bandwidth'),[txt('bw_up',w.bandwidth_up,bwPh),desc(_('Uplink bandwidth, same format as tc. Set just below line speed.'))]],
				[_('Download bandwidth'),[txt('bw_down',w.bandwidth_down,bwPh),desc(_('Downlink bandwidth, same format as tc. Set just below line speed.'))]],
				[_('Queueing mode'),[sel('mode',w.mode,MODES,'diffserv4'),desc(OPT_DESC.mode)]]
			]),
			pane('qs-shaping',_('Shaping'),[
				[_('Download shaping'),[chk('ingress',numBool(w.ingress,true)),desc(OPT_DESC['if.ingress'])]],
				[_('Upload shaping'),[chk('egress',numBool(w.egress,true)),desc(OPT_DESC['if.egress'])]],
				[_('Automatic download rate'),[chk('autorate',numBool(w.autorate_ingress,false)),desc(OPT_DESC.autorate_ingress)]],
				[_('NAT awareness'),[chk('nat',numBool(w.nat,!isDev)),desc(OPT_DESC.nat),natNote]],
				[_('Host isolation'),[hiCb,desc(OPT_DESC.host_isolate)]]
			].concat(MQ_OK===false||MQ_MULTI===false?[]:[[_('Multiqueue CAKE'),[chk('multiqueue',numBool(w.multiqueue,false)),desc(OPT_DESC.multiqueue)]]])),
			pane('qs-overhead',_('Overhead'),[
				[_('Overhead preset'),[ovSel,desc(_('CAKE overhead keyword. Use none if unsure.'))]],
				manRows[0],
				manRows[1],
				[_('Minimum packet unit (MPU)'),[num('overhead_mpu',w.overhead_mpu,'--'),desc(_('Sent to CAKE as mpu, in bytes.'))]],
				[_('VLAN tags'),[sel('overhead_vlan',w.overhead_vlan,['0','1','2'],'0'),desc(_('Sent to CAKE as ether-vlan, once per tag.'))]]
			]),
			pane('qs-advanced',_('Advanced'),[
				[_('Ingress CAKE options'),[txt('ing_opts',w.ingress_options,_('e.g. %s').format('triple-isolate memlimit 32mb')),desc(_('CAKE ingress options, space separated.'))]],
				[_('Egress CAKE options'),[txt('egr_opts',w.egress_options,_('e.g. %s').format('wash')),desc(_('CAKE egress options, space separated.'))]],
				[_('Common CAKE options'),[txt('opts',w.options,_('e.g. %s').format('overhead 46 memlimit 32mb')),desc(OPT_DESC.options)]]
			],null,'qs-wide')
		]);
		// Every pane is marked, as the sub tabs share LuCI's stored tab id with the page tabs.
		if(!grp.querySelector('[data-tab-active="true"]'))grp.firstChild.setAttribute('data-tab-active','true');
		grp.childNodes.forEach(function(p){p.addEventListener('cbi-tab-active',function(){self._qsTab=p.getAttribute('data-tab');});});
		// initTabGroup puts the tab menu before grp in its parent, so grp needs one.
		var wrap=E('div',{},grp);
		ui.tabs.initTabGroup(grp.childNodes);
		return [
			E('h3',{},tx(_('%s quick settings').format(sn?sn.type+(sn.name?' '+sn.name:''):'interface wan'))),
			wrap,
			E('div',{'class':'cbi-page-actions'},
				E('button',{'class':'cbi-button cbi-button-apply','click':function(){return self.saveQuick();}},_('Save & Apply')))
		];
	},

	// The controls sit once, at the bottom of Overview, rather than under every tab.
	buildSvcActs:function(ctx){
		var self=this,acts=E('div',{'class':'cbi-page-actions','id':'qos-svc-btns'},
			E('button',{'id':'qos-btn-auto','click':function(){return self.svcAction(self._auto?'disable':'enable');}}));
		// Reload is the init script's reload_service(), a full ubus config push.
		// Reload Rules re-reads the mapping files alone and leaves the qdiscs and
		// interface config untouched -- what a rules edit actually needs.
		[['start','cbi-button-apply',_('Start')],['restart','cbi-button-action',_('Restart')],
		 ['reload','cbi-button-reload',_('Reload')],['maps','cbi-button-reload',_('Reload Rules'),1],
		 ['stop','cbi-button-negative',_('Stop')]].forEach(function(b){
			acts.appendChild(document.createTextNode(' '));
			acts.appendChild(E('button',{'class':'cbi-button '+b[1],'id':'qos-btn-'+b[0],'title':b[3]?_('Re-read the mapping files only'):null,
				'click':function(){return b[3]?self.mapReload():self.svcAction(b[0]);}},b[2]));
		});
		this.svcButtons(ctx,acts);
		return acts;
	},

	// Buttons that do not apply to the current state are disabled. Unknown is not
	// Missing: with the state unknown the actions stay clickable, so a stale ACL
	// answers with the call's own error instead of a bar of dead buttons.
	svcButtons:function(ctx,root){
		var ro=this.readonly||ctx.hasInit===false,un=ctx.running==null,b,
			g=function(id){return root?root.querySelector('#'+id):$(id);};
		if((b=g('qos-btn-auto')))this.autoButton(ctx,b);
		[['start',!ctx.running],['restart',ctx.running],['reload',ctx.running],['stop',ctx.running]].forEach(function(x){
			if((b=g('qos-btn-'+x[0])))b.disabled=ro||!(un||x[1]);
		});
		// Reload Rules is a ubus call, so it needs the daemon up but not the init script.
		if((b=g('qos-btn-maps')))b.disabled=this.readonly||ctx.running===false;
	},

	fillSect:function(id,nodes){
		var el=$(id);
		if(!el)return;
		dom.content(el,'');
		nodes.forEach(function(n){el.appendChild(n);});
		this.applyReadonly(el);
	},

	applyReadonly:function(el){
		if(!this.readonly||!el)return;
		el.querySelectorAll('input,select,textarea,button').forEach(function(x){
			if(!x.getAttribute('data-ro-ok'))x.setAttribute('disabled','');
		});
	},

	// true reached, false timed out, null the last service.list went unanswered:
	// an unanswered call says nothing about qosify, so it never counts as stopped.
	waitForState:function(want,timeoutMs){
		var deadline=Date.now()+(timeoutMs||3000);
		function tick(){
			return callServiceList('qosify').then(isRunning,function(){return null;}).then(function(up){
				if(up===want)return true;
				if(Date.now()>=deadline)return up===null?null:false;
				return new Promise(function(res){setTimeout(res,400);}).then(tick);
			});
		}
		return tick();
	},

	waitForRunning:function(timeoutMs){return this.waitForState(true,timeoutMs);},
	waitForStopped:function(timeoutMs){return this.waitForState(false,timeoutMs);},

	// The config is already written and uci reloaded by the time this runs, so an
	// unanswered service.list must not abort the apply and leave qosify on the old
	// config: the init script is a write ACL entry and answers when the read half does not.
	applyService:function(){
		var self=this;
		return callServiceList('qosify').then(isRunning,function(){return null;}).then(function(run){
			if(run==null)return callRcInit('qosify','restart').then(function(){return self.pushConfig();});
			if(run)return callRcInit('qosify','reload');
			return callRcInit('qosify','start').then(function(){
				return self.waitForRunning(4000);
			}).then(function(up){
				if(up==null)throw new Error(_('rpcd is not answering for qosify, so the service state is unknown.'));
				if(!up)throw new Error(_('qosify did not come up — check the system log'));
				return self.pushConfig();
			});
		});
	},

	// applyService() starts a stopped qosify, so an action that does not say Apply only
	// reaches a running one. Resolves with true when qosify got the change.
	applyIfUp:function(){
		var self=this;
		return callServiceList('qosify').then(isRunning,function(){return true;}).then(function(run){
			return run?self.applyService().then(function(){return true;}):false;
		});
	},

	// qosify.init in 25.12 and master pushes its config from service_running(),
	// which procd runs on its own, asynchronously, after the instance starts; on
	// 24.10 service_started() does it. reload pushes it once the ubus object is
	// up, so the config is in place before the shaping check reads the status;
	// the same config again sets up the same shaping, though the class counters restart.
	pushConfig:function(){
		// 10 s, as long as qosify.init itself waits for the ubus object.
		var n=25;
		function tick(){
			return callQosifyStatus().then(function(){return callRcInit('qosify','reload');},function(){
				if(--n<=0)throw new Error(_('qosify did not appear on ubus, so its config was not applied — press Reload'));
				return new Promise(function(r){setTimeout(r,400);}).then(tick);
			});
		}
		return tick();
	},

	updateEnBadge:function(el,ctx,enChecked,sn,w){
		var active=sectActive(ctx.status,sn,w);
		if(active==null&&(enChecked||!sn)){el.className='label warning';dom.content(el,_('Status Unknown'));}
		else if(active){el.className='label success';dom.content(el,_('Active'));}
		else if(ctx.running&&enChecked){el.className='label warning';dom.content(el,_('Enabled — Not Shaping (check config)'));}
		else if(enChecked){el.className='label warning';dom.content(el,_('Enabled — Not Running'));}
		else{el.className='label danger';dom.content(el,_('Disabled'));}
	},

	svcNodes:function(ctx){
		// Unknown is not Missing: a call rpcd did not answer says nothing about qosify.
		function tri(v,f){return v==null?badge('warning',_('Unknown')):f(v);}
		var run;
		if(ctx.running==null)run=badge('warning',_('Unknown'));
		else if(ctx.running&&ctx.active==null)run=badge('warning',_('Running — Shaping Unknown'));
		else if(ctx.running&&ctx.active)run=badge('success',_('Running & Shaping'));
		else if(ctx.running)run=badge('warning',_('Running — Not Shaping'));
		else run=badge('danger',_('Not Running'));
		// One line for the condition behind the Unknowns in the table: it goes on the
		// first row that reads Unknown, rather than on a row that is known or on
		// every row it reaches.
		var note=ctx.rpcOk===false?E('em',{},
			_('rpcd is not answering for qosify — check the ACL in /usr/share/rpcd/acl.d and restart rpcd')):null;
		function mark(n,unk){if(!note||!unk)return n;var w=[n,' ',note];note=null;return w;}
		return {
			// Keyed in display order, so the note lands on the first Unknown shown.
			run:mark(run,ctx.running==null),
			up:ctx.uptime!=null?'%t'.format(Math.floor(ctx.uptime)):'-',
			auto:mark(tri(ctx.enabled,function(v){return badge(v?'success':'danger',v?_('Enabled'):_('Disabled'));}),ctx.enabled==null),
			shaped:mark(tri(ctx.shaped,function(v){return v?N_(v,'%d interface','%d interfaces').format(v):E('em',{},_('none'));}),ctx.shaped==null),
			init:mark(tri(ctx.hasInit,function(v){return badge(v?'success':'danger',v?_('Available'):_('Missing'));}),ctx.hasInit==null)
		};
	},

	ruleSetNode:function(ctx){
		var a=activeRuleNames(ctx.files);
		if(a==null)return badge('warning',_('Unknown'));
		if(!a.length)return E('em',{},ctx.files.other?_('files outside /etc/qosify'):_('none'));
		return E('span',{},a.map(function(x,i){return [i?', ':'',E('code',{},[x])];}).reduce(function(m,x){return m.concat(x);},[]));
	},

	// Status, then the per-interface rows from ubus call qosify status, which cost
	// no forks, then the init script.
	renderSvcTable:function(ctx){
		var n=this.svcNodes(ctx),rows=[
			kvRow(_('Status'),n.run),
			kvRow(_('Uptime'),n.up),
			kvRow(_('Autostart'),n.auto),
			kvRow(_('Shaping'),n.shaped),
			kvRow(_('Active rule set'),this.ruleSetNode(ctx))
		];
		['interfaces','devices'].forEach(function(g){
			var t=ctx.status&&ctx.status[g],k,e;
			for(k in t){
				e=t[k]||{};
				rows.push(kvRow((g==='devices'?_('device %s'):_('interface %s')).format(k),[
					badge(e.active?'success':'danger',e.active?_('active'):_('inactive')),' ',
					_('device: %s, ingress: %s, egress: %s').format(e.ifname||'-',e.ingress?_('yes'):_('no'),e.egress?_('yes'):_('no'))]));
			}
		});
		rows.push(kvRow(E('code',{},'/etc/init.d/qosify'),n.init));
		return kvTable(rows,'qos-svc-tbl');
	},

	// Rows follow the configured interfaces, so the table is swapped whole; it
	// holds no input or focus.
	updateSvcTable:function(ctx){
		var t=$('qos-svc-tbl');
		if(t)t.parentNode.replaceChild(this.renderSvcTable(ctx),t);
		this.svcButtons(ctx);
	},

	// The label is the state, so with the state unknown there is nothing to toggle.
	// The click reads _auto, so a tick that changes the state changes the action.
	autoButton:function(ctx,el){
		this._auto=ctx.enabled;
		el.disabled=this.readonly||ctx.enabled==null||!ctx.hasInit;
		if(ctx.enabled==null){
			el.className='cbi-button';
			el.title=_('Autostart state unknown — rpcd did not answer');
			dom.content(el,_('Unknown'));
			return;
		}
		el.className='cbi-button '+(ctx.enabled?'cbi-button-positive':'cbi-button-negative');
		el.title=ctx.enabled?_('Click to disable autostart'):_('Click to enable autostart');
		dom.content(el,ctx.enabled?_('Enabled'):_('Disabled'));
	},

	renderCfgFiles:function(ctx){
		var self=this;
		var secN=cfgCount();
		function row(path,st,ok,n){
			return [E('code',{},path),st?(ok?badge('success',_('Valid')):badge('warning',_('Found (empty or invalid)'))):ctx.files?badge('danger',_('Missing')):badge('warning',_('Unknown')),
				st?n:'-',st?fmtSize(st.size):'-',st?fmtMtime(st.mtime):'-'];
		}
		return gridTable([_('File'),_('Status'),_('Entries'),_('Size'),_('Modified')],[
			row(UCI_PATH,ctx.cfgStat,secN>0,N_(secN,'%d section','%d sections').format(secN))
		].concat(ctx.files?ctx.files.files.map(function(file){
			var state=self.ruleDrafts.get(file.name),c=RULE_COUNTS.get(file.name);
			var n=state&&state.base!=null&&state.mtime===file.mtime&&state.size===file.size?countRules(state.original):
				(c&&c.size===file.size&&c.mtime===file.mtime?c.n:null);
			return [E('code',{},[RULES_DIR+file.name]),
				file.loaded==null?badge('warning',_('Unknown')):file.loaded?badge('success',_('Active')):badge('warning',_('Not active')),
				n==null?'-':N_(n,'%d rule','%d rules').format(n),fmtSize(file.size),fmtMtime(file.mtime)];
		}):[]));
	},

	tabConfig:function(ctx){
		var self=this;
		var section=E('div',{'id':'qos-cf'});
		var classes=this.getClasses();
		var dscpChoices=classes.map(function(c){return c.name;}).concat(dscpList());
		function head(p,a,b){
			p.qaCells=[[_('section type'),E('select',{'class':'cbi-input-select','id':'qac-'+p.id.slice(9)+'-type','aria-label':_('section type')},
				[E('option',{'value':a},'config '+a),E('option',{'value':b},'config '+b)])],
				[_('section name'),E('input',{'type':'text','class':'cbi-input-text','id':'qac-'+p.id.slice(9)+'-name','placeholder':_('section name'),'aria-label':_('section name')})]];
		}
		function add(p){return E('button',{'class':'cbi-button cbi-button-add','click':function(){return self.qacAdd(p);}},_('Add'));}
		var qa=E('div',{'class':'qa'});

		// config defaults — add_defaults() in qosify.init
		var qadDef=E('div',{'id':'qac-opts-defaults'});
		this.qaInput(qadDef,'defaults','list','/etc/qosify/*.conf');
		this.qaNum(qadDef,'timeout','3600');
		this.qaSelect(qadDef,'dscp_default_tcp',dscpChoices);
		this.qaSelect(qadDef,'dscp_default_udp',dscpChoices);
		this.qaSelect(qadDef,'dscp_icmp',dscpChoices);
		this.qaSelect(qadDef,'dscp_prio',dscpChoices);
		this.qaSelect(qadDef,'dscp_bulk',dscpChoices);
		this.qaNum(qadDef,'prio_max_avg_pkt_len','500');
		this.qaNum(qadDef,'bulk_trigger_pps','100');
		this.qaNum(qadDef,'bulk_trigger_timeout','5');

		// config class / config alias — add_class()
		var qadCls=E('div',{'id':'qac-opts-class'});
		head(qadCls,'class','alias');
		this.qaSelect(qadCls,'value',dscpList());
		this.qaSelect(qadCls,'ingress',dscpList());
		this.qaSelect(qadCls,'egress',dscpList());
		this.qaSelect(qadCls,'dscp_prio',dscpChoices);
		this.qaSelect(qadCls,'dscp_bulk',dscpChoices);
		this.qaNum(qadCls,'prio_max_avg_pkt_len','500');
		this.qaNum(qadCls,'bulk_trigger_pps','100');
		this.qaNum(qadCls,'bulk_trigger_timeout','5');

		// config interface / config device — add_interface()
		var qadIf=E('div',{'id':'qac-opts-interface'});
		head(qadIf,'interface','device');
		this.qaInput(qadIf,'name','option','wan');
		this.qaSelect(qadIf,'disabled',['0','1']);
		this.qaInput(qadIf,'bandwidth_up','option','100mbit');
		this.qaInput(qadIf,'bandwidth_down','option','100mbit');
		this.qaInput(qadIf,'bandwidth','option','100mbit');
		this.qaSelect(qadIf,'mode',MODES);
		this.qaSelect(qadIf,'ingress',['0','1']);
		this.qaSelect(qadIf,'egress',['0','1']);
		this.qaSelect(qadIf,'nat',['0','1']);
		this.qaSelect(qadIf,'host_isolate',['0','1']);
		this.qaSelect(qadIf,'autorate_ingress',['0','1']);
		if(MQ_OK!==false)this.qaSelect(qadIf,'multiqueue',['0','1']);
		this.qaSelect(qadIf,'overhead_type',OVH);
		this.qaNum(qadIf,'overhead','44');
		this.qaSelect(qadIf,'overhead_encap',ENCAP);
		this.qaNum(qadIf,'overhead_mpu','84');
		this.qaSelect(qadIf,'overhead_vlan',['0','1','2']);
		this.qaInput(qadIf,'ingress_options','option','triple-isolate');
		this.qaInput(qadIf,'egress_options','option','triple-isolate wash');
		this.qaInput(qadIf,'options','option','overhead 44 mpu 84');

		// Each stanza type folds on its own; the option reference is read back out
		// of the form, so the two can never disagree.
		[[qadDef,'defaults','config defaults',_('dscp_prio, dscp_bulk, prio_max_avg_pkt_len, bulk_trigger_pps and bulk_trigger_timeout do nothing in config defaults on qosify up to 143d71d — set them in config class. dscp_default_tcp and dscp_default_udp mark traffic only when they name a class.'),''],
		 [qadCls,'class','config class / config alias',_('Section name is the class name that rules and dscp_* values refer to. qosify.init reads config alias the same way as config class.'),''],
		 [qadIf,'interface','config interface / config device',_('config device takes the same options, with name set to a netdev. nat defaults to 1 for interfaces and 0 for devices.'),'if.']
		].forEach(function(p){
			var opts=p[0].qaCells.filter(function(c){return c[1].hasAttribute('data-opt');});
			self.qaGrid(p[0],p[0].qaCells);
			qa.appendChild(fold('qos-qa-'+p[1],_('Quick Add: %s').format(p[2]),[p[0],E('div',{'class':'qa-foot'},[
				refBox(_('Options'),p[3],opts.map(function(c){return [c[0],OPT_DESC[p[4]+c[0]]||OPT_DESC[c[0]]||''];})),add(p[1])])],false));
		});
		qa.appendChild(fold('qos-qa-ref',_('Reference'),[
			this.classRef('qos-cls-cfg'),
			refBox(_('DSCP values'),_('DSCP codepoints: CS0–CS7, AF11–AF43, EF, VA, NQB, LE, DF (NQB needs qosify from June 2026; 24.10 and 25.12 do not have it). A raw value from 0 to 63 is accepted too, and any dscp_* value may also name a class. Prefix with + to override only when the DSCP field is zero (as described from qosify c698349; 24.10 and 25.12 do not honour it).'),[]),
			refBox(_('Defaults'),_('Defaults qosify applies when a key is absent — interface: mode diffserv4, ingress 1, egress 1, nat 1, host_isolate 1, autorate_ingress 0, multiqueue 0. device: identical except nat 0. defaults: timeout 3600, dscp_default_tcp/udp unset (traffic no rule matches keeps its mark; only a class name here marks it), dscp_prio/dscp_bulk/dscp_icmp unset, bulk_trigger_pps/bulk_trigger_timeout/prio_max_avg_pkt_len 0 (disabled).'),[])
		],false));
		section.appendChild(qa);
		section.addEventListener('toggle',function(){self.fitEditor();},true);
		section.appendChild(this.editorSect('qos-config-ta',UCI_PATH,ctx.cfgRaw,ctx.cfgStat,function(){return self.clearCfg();},function(){return self.saveConfig();}));
		return section;
	},



	qaId:function(parent,opt){return (parent.id||'qac')+'-'+opt;},
	qaGrid:function(parent,cells){
		var n=Math.ceil(cells.length/QA_COLS),cols=Math.ceil(cells.length/n),w='width:'+(100/cols).toFixed(2)+'%',i,c;
		for(i=0;i<cells.length;i+=cols){
			c=cells.slice(i,i+cols);
			while(c.length<cols)c.push(['','']);
			parent.appendChild(E('table',{'class':'table cbi-section-table'},[
				E('tr',{'class':'tr cbi-section-table-titles'},c.map(function(x){return E('th',{'class':'th','style':w,'title':x[0]},x[0]);})),
				E('tr',{'class':'tr cbi-section-table-row'},c.map(function(x){return E('td',{'class':'td','style':w,'data-title':x[0]},x[1]);}))
			]));
		}
		return parent;
	},
	qaCell:function(parent,opt,el){(parent.qaCells=parent.qaCells||[]).push([opt,el]);},
	qaInput:function(parent,opt,pre,ph){
		this.qaCell(parent,opt,E('input',{
			'id':this.qaId(parent,opt),'class':'cbi-input-text','data-opt':opt,'data-pre':pre,'type':'text','aria-label':opt,
			'value':pre==='list'?ph:'','placeholder':pre==='list'?'':ph
		}));
	},
	qaSelect:function(parent,opt,opts){
		var s=E('select',{'id':this.qaId(parent,opt),'class':'cbi-input-select','data-opt':opt,'aria-label':opt},E('option',{'value':''},'--'));
		opts.forEach(function(o){s.appendChild(E('option',{'value':o},[o]));});
		this.qaCell(parent,opt,s);
	},
	qaNum:function(parent,opt,ph){
		this.qaCell(parent,opt,E('input',{'id':this.qaId(parent,opt),'class':'cbi-input-text','data-opt':opt,'type':'number','min':'0','placeholder':ph,'aria-label':opt}));
	},

	lock:function(){this._n=(this._n||0)+1;},
	unlock:function(){this._n=Math.max(0,(this._n||0)-1);},


	// qosify.init runs add_class() over both `class` and `alias`, so alias names
	// are equally valid rule targets and dscp_* values. ingress/egress fall back
	// to `value`, mirroring "${ingress:-$value}" in add_class(). A direction left
	// unset is sent as an empty string, which qosify reads as 0, so it marks CS0.
	getClasses:function(){
		var arr=[];
		['class','alias'].forEach(function(t){
			uci.sections('qosify',t,function(s){
				arr.push({name:s['.name'],alias:t==='alias',
					ingress:s.ingress||s.value||'CS0',egress:s.egress||s.value||'CS0',
					dscp_prio:s.dscp_prio||'',dscp_bulk:s.dscp_bulk||'',
					prio_max_avg_pkt_len:s.prio_max_avg_pkt_len||'',
					bulk_trigger_pps:s.bulk_trigger_pps||'',
					bulk_trigger_timeout:s.bulk_trigger_timeout||''});
			});
		});
		return arr;
	},

	refreshClasses:function(){
		var classes=this.getClasses(),sel=$('qar-cls'),cur,self=this;
		if(sel){
			cur=sel.value;
			dom.content(sel,classes.map(function(c){return E('option',{'value':c.name},[clsOpt(c)]);}));
			if(cur&&classes.some(function(c){return c.name===cur;}))sel.value=cur;
		}
		['qos-cls-cfg','qos-cls-ru'].forEach(function(id){
			var b=$(id);
			if(b)dom.content(b,self.classRows(classes));
		});
		var names=classes.map(function(c){return c.name;}).concat(dscpList()),dy=$('qdy-dscp');
		if(dy){cur=dy.value;dom.content(dy,names.map(function(o){return E('option',{'value':o},[o]);}));if(names.indexOf(cur)>=0)dy.value=cur;}
		['qac-opts-defaults','qac-opts-class'].forEach(function(id){
			var p=$(id);if(!p)return;
			var ss=p.querySelectorAll('select[data-opt^="dscp_"]');
			for(var i=0;i<ss.length;i++){
				var s=ss[i],cur=s.value;
				dom.content(s,[E('option',{'value':''},'--')].concat(names.map(function(o){return E('option',{'value':o},[o]);})));
				s.value=cur;
			}
		});
	},

	classRows:function(classes){
		if(!classes.length)return emRow(_('No classes defined in %s').format(UCI_PATH));
		return classes.map(function(c){
			return kvRow(E('code',{},[c.name]),_('ingress %s, egress %s').format(c.ingress||'-',c.egress||'-')+(c.alias?' '+_('(alias)'):''));
		});
	},

	classRef:function(id){
		return E('details',{},[E('summary',{},_('Classes')),E('table',{'class':'table'},E('tbody',{'id':id},this.classRows(this.getClasses())))]);
	},

	// Sizes the open editor so the page fits the window. At the window's height the
	// page overflows by exactly what sits above and below the editor, so the space
	// left is the window less that. Material and footstrap's sidebar layout scroll a
	// box inside the page, not the document, so the overflow is read there too.
	// Measured on the next frame, never in the handler: ui.tabs.switchTab() walks the
	// panes in document order and fires cbi-tab-active from inside that loop, so every
	// pane after the new one is still data-tab-active when it runs. Coming back from
	// Advanced, the last tab, scrollHeight counted that pane too and the editor lost
	// its whole height -- in practice collapsing to the 160px floor. One frame later
	// the switch has finished and only the open pane is laid out. Repeat calls
	// coalesce, so a resize drag measures once per frame.
	fitEditor:function(){
		var self=this;
		if(self._fitReq)cancelAnimationFrame(self._fitReq);
		self._fitReq=requestAnimationFrame(function(){
			self._fitReq=0;
			var ta=$({cf:'qos-config-ta',ru:'qos-rules-ta'}[self.currentTab]),w=window.innerHeight;
			if(!ta||!ta.offsetParent)return;
			ta.style.height=w+'px';
			var over=document.documentElement.scrollHeight-w,e;
			for(e=ta.parentNode;e!==document.body;e=e.parentNode)
				if(/auto|scroll/.test(getComputedStyle(e).overflowY))over=Math.max(over,e.scrollHeight-e.clientHeight);
			ta.style.height=Math.max(160,w-over)+'px';
		});
	},

	editorSect:function(id,path,text,st,clear,save,attrs){
		// As text, not innerHTML, which decodes &amp; and the like in the file.
		var ta=E('textarea',{'id':id,'class':'cbi-input-textarea','style':'width:100%','rows':28,'spellcheck':'false','wrap':'off','aria-label':path},[text||'']);
		ta.dataset.orig=text||'';
		stampFile(ta,st);
		return sect(path,[
			ta,
			E('div',{'class':'cbi-page-actions'},[
				E('button',{'class':'cbi-button cbi-button-reset','click':clear},_('Clear')),' ',
				E('button',{'class':'cbi-button cbi-button-apply','click':save},_('Save & Apply'))
			])
		],attrs);
	},

	tabRules:function(ctx){
		var self=this;
		var section=E('div',{'id':'qos-ru'});
		var qarType=E('select',{'class':'cbi-input-select','id':'qar-type','aria-label':_('match'),'change':function(){self.qarPlaceholder();}});
		[['tcp:','tcp:<port>[-<endport>]'],['udp:','udp:<port>[-<endport>]'],['both:','tcp: + udp:'],['dns:','dns:<pattern>'],['dnsr:','dns:/<regex>'],['dns_c:','dns_c:<pattern>'],['dns_cr:','dns_c:/<regex>'],['dns_q:','dns_q:<pattern>'],['dns_qr:','dns_q:/<regex>'],['ipv4:',_('IPv4 address, e.g. 1.1.1.1')],['ipv6:',_('IPv6 address, e.g. ff01::1')]].forEach(function(o){
			qarType.appendChild(E('option',{'value':o[0]},[document.createTextNode(o[1])]));
		});
		var qarCls=E('select',{'class':'cbi-input-select','id':'qar-cls','aria-label':'dscp'},this.getClasses().map(function(c){return E('option',{'value':c.name},[clsOpt(c)]);}));
		var qr=[[_('match'),5,qarType],['',8,E('input',{'type':'text','class':'cbi-input-text','id':'qar-val','aria-label':_('value'),'placeholder':_('e.g. %s').format('4500')})],
			['dscp',6,qarCls],['+',1,E('input',{'type':'checkbox','class':'cbi-input-checkbox','id':'qar-prio','aria-label':plusHelp(),'title':plusHelp()})],
			['',2,E('button',{'id':'qos-rule-add','class':'cbi-button cbi-button-add','click':function(){return self.qarAdd();}},_('Add'))]];
		// Two folds side by side in look: Quick Add writes the rules file, Dynamic
		// Entries the running daemon; the line under each title says which.
		section.appendChild(E('div',{'class':'qa'},[fold('qos-qa-rule',_('Quick Add'),[
			sdesc(_('Adds a line to the editor below; Save & Apply writes it to the rules file, so it is kept.')),
			colTable(qr,[E('tr',{'class':'tr cbi-section-table-titles'},qr.map(function(c){return E('th',{'class':'th','title':c[0]},c[0]);})),
				E('tr',{'class':'tr cbi-section-table-row'},qr.map(function(c){return E('td',{'class':'td','data-title':c[0]},c[2]);}))]),
			E('div',{'class':'qa-foot'},[refBox(_('Mapping file syntax'),_('Each line has two whitespace separated fields, match and dscp. dscp can be a raw value, a codepoint like CS0, or a class name. DNS entries are compared in the order in which they are specified, using the first matching entry.'),[
				['tcp:<port>[-<endport>]',_('TCP single port, or range from <port> to <endport>')],
				['udp:<port>[-<endport>]',_('UDP single port, or range from <port> to <endport>')],
				['<ipaddr>',_('IPv4 address, e.g. 1.1.1.1')],
				['<ipv6addr>',_('IPv6 address, e.g. ff01::1')],
				['dns:<pattern>',_('fnmatch() pattern supporting * and ? as wildcard characters')],
				['dns:/<regex>',_('POSIX.2 extended regular expression for matching hostnames. For every dns: form qosify reads the DNS replies on the shaped device and the lookups dnsmasq reports; names resolved over DoH or DoT past the router are not seen.')],
				['dns_c:...',_('Meant to match cname entries only; qosify up to 143d71d loads it like dns:...')],
				['dns_q:...',_('Same as dns:... (accepted by qosify, but not in its README)')],
				['+<dscp>',plusHelp()]
			]),
			this.classRef('qos-cls-ru')])
		],false),this.dynSect()]));
		section.addEventListener('toggle',function(){self.fitEditor();},true);
		var select=E('select',{'id':'qos-rule-file','class':'cbi-input-select','data-ro-ok':'1',
			'change':function(){return self.selectRule(this.value);}},this.ruleOptions());
		select.value=this.ruleName;
		select.disabled=!this.ruleFiles||!this.ruleFiles.files.length;
		var editor=this.editorSect('qos-rules-ta',_('Rules editor'),'',null,
			function(){return self.clearRules();},function(){return self.saveRules();},{'class':'qos-box','id':'qos-ru-ed'});
		var controls={select:select,info:E('div',{'id':'qos-rule-info','aria-live':'polite'}),
			text:editor.querySelector('textarea'),buttons:Array.from(editor.querySelectorAll('button'))};
		controls.buttons.push(section.querySelector('#qos-rule-add'));
		this.ruleControls=controls;
		controls.text.setAttribute('data-ro-ok','1');
		controls.text.addEventListener('input',function(){self.updateRuleDraft(controls.text.value);});
		controls.active=E('input',{'type':'checkbox','class':'cbi-input-checkbox','id':'qos-rule-active','checked':'checked','data-ro-ok':'1'});
		var activeRow=E('div',{'class':'qos-ru-active'},[E('label',{'for':'qos-rule-active'},[controls.active,' ',
			_('Make this the active rule set on Save & Apply (qosify then loads only this file)')])]);
		editor.insertBefore(E('div',{'class':'qos-ru-head'},[valRow(_('Rules file'),select),activeRow,controls.info]),controls.text);
		section.appendChild(editor);
		this.renderRuleEditor(true);
		return section;
	},

	// ubus call qosify add/remove. The entries live in the running daemon only:
	// a reload keeps them, a restart drops them. dump lists them with user set. One on
	// a match from the files overrides it, and loses its timeout when they load again.
	dynSect:function(){
		var self=this,d=uci.sections('qosify','defaults')[0]||{};
		var qr=[[_('match'),4,E('select',{'class':'cbi-input-select','id':'qdy-type','aria-label':_('match')},DYN_KEYS.map(function(k){return E('option',{'value':k},k);}))],
			['',8,E('input',{'type':'text','class':'cbi-input-text','id':'qdy-val','aria-label':_('value'),'placeholder':_('e.g. %s').format('1.1.1.1')})],
			['dscp',5,E('select',{'class':'cbi-input-select','id':'qdy-dscp','aria-label':'dscp'},this.getClasses().map(function(c){return c.name;}).concat(dscpList()).map(function(o){return E('option',{'value':o},[o]);}))],
			['+',1,E('input',{'type':'checkbox','class':'cbi-input-checkbox','id':'qdy-prio','aria-label':plusHelp(),'title':plusHelp()})],
			[_('timeout'),4,E('input',{'type':'number','min':'-1','max':INTMAX.timeout,'class':'cbi-input-text','id':'qdy-tmo','aria-label':_('timeout'),'placeholder':d.timeout||'3600'})],
			['',2,E('button',{'class':'cbi-button cbi-button-add','click':function(){return self.dynAdd();}},_('Add'))]];
		var f=fold('qos-dyn-sect',_('Dynamic Entries'),[
			sdesc(_('Added to the running qosify at once and not saved: a qosify restart drops it. A port or dns entry expires after its timeout (the defaults timeout when left empty); an address stays at least 300 s longer, and as long as it has traffic. One on a match from the rules file overrides that rule, and once the rules are loaded again it stays until you remove it.')),
			colTable(qr,[E('tr',{'class':'tr cbi-section-table-titles'},qr.map(function(c){return E('th',{'class':'th','title':c[0]},c[0]);})),
				E('tr',{'class':'tr cbi-section-table-row'},qr.map(function(c){return E('td',{'class':'td','data-title':c[0]},c[2]);}))]),
			E('div',{'id':'qos-dyn'},emP(_('Loading...')))],false);
		f.addEventListener('toggle',function(){if(f.open)self.refreshDyn(true);});
		return f;
	},

	// qosify_map_set_entry() skips a value it cannot parse and still answers 0, so
	// the value is checked here as the rules file is.
	dynAdd:function(){
		var self=this,k=$('qdy-type').value,v=trim($('qdy-val').value),c=$('qdy-dscp').value,t=trim($('qdy-tmo').value);
		if(k==='dns')v=v.toLowerCase();
		var ok=k==='ipv4'?ip4Ok(v):k==='ipv6'?ip6Ok(v):k==='dns'?/^\S+$/.test(v):portOk(v);
		if(!ok){notify(_('"%s" is not a value qosify accepts for %s.').format(v,k),'danger');return;}
		if(t&&t!=='-1'&&!(/^\d+$/.test(t)&&+t>0&&+t<=INTMAX.timeout)){notify(_('timeout must be 1 to %d seconds, or -1 for never.').format(INTMAX.timeout),'danger');return;}
		if(!c){notify(_('No classes defined. Add classes in the Config tab first.'),'danger');return;}
		self.lock();
		return callQosifyAdd.apply(null,[($('qdy-prio').checked?'+':'')+c,t?+t:undefined].concat(dynArgs(k,v))).then(function(){
			if(trim($('qdy-val').value)===v)$('qdy-val').value='';
			if(/_port$/.test(k)){
				var q=v.split('-').map(dscpNum);
				DYN_PORTS=new Set(DYN_PORTS);
				for(var i=q[0];i<=q[q.length-1];i++)DYN_PORTS.add(k+i);
			}
			notify(_('Entry added.'),'info');
		},function(e){notify(_('Add failed: %s').format(e),'danger');}).finally(function(){self.unlock();return self.refreshDyn(true);});
	},

	dynRemove:function(type,addr){
		var self=this;
		self.lock();
		return callQosifyRemove.apply(null,dynArgs(DYN_ARG[type],addr)).then(function(){
			notify(_('Entry removed.'),'info');
		},function(e){notify(_('Remove failed: %s').format(e),'danger');}).finally(function(){self.unlock();return self.refreshDyn(true);});
	},

	// One service list and one dump per tick, only while Rules and the fold are open.
	refreshDyn:function(force){
		var self=this,box=$('qos-dyn'),f=$('qos-dyn-sect');
		if(!box||(!force&&(self.currentTab!=='ru'||(f&&!f.open)))||(self._dy&&!force))return Promise.resolve();
		// A forced refresh (after an add or remove) waits for the one in flight and
		// then runs again, so it never reads a dump taken before the change.
		if(self._dy)return self._dy.then(function(){return self.refreshDyn(true);});
		self._dy=callServiceList('qosify').then(runSeen,function(){return null;}).then(function(run){
			if(!run||!dumpFits(self.ruleFiles))return [run,null];
			return askDump().then(function(r){return [run,r];});
		}).then(function(d){self.fillDyn(box,d[0],d[1]);}).finally(function(){self._dy=null;});
		return self._dy;
	},

	// Rebuilt when the listing changes, otherwise only the timeouts are rewritten,
	// so the scroll position and a pending click survive a tick.
	fillDyn:function(box,run,r){
		var self=this,cols=[[_('type'),14],[_('match'),38],['dscp',14],[_('timeout'),14,1],['',10,1]],rows,sig;
		if(!run||!r){
			box.qosSig=null;
			dom.content(box,emP(run==null?_('rpcd is not answering for qosify, so the service state is unknown.'):!run?_('qosify is not running. Start from the Overview tab.'):
				!dumpFits(self.ruleFiles)?_('Not listed: the rules cover too many ports for dump to answer.'):_('dump did not answer.')));
			return;
		}
		rows=(r.entries||[]).filter(function(e){return e&&e.user&&DYN_ARG[e.type];})
			.sort(function(a,b){return DYN_ORD[a.type]-DYN_ORD[b.type];}).slice(0,MAP_ROWS+1);
		if(!rows.length){box.qosSig=null;dom.content(box,emP(_('No dynamic entries.')));return;}
		sig=rows.map(function(e){return [e.type,e.addr,e.dscp,e.file].join(',');}).join('\n');
		if(box.qosSig!==sig){
			var sb=$('qos-dyn-box'),st=sb?sb.scrollTop:0,trs;
			box.qosSig=sig;
			box.qosCells=[];
			trs=rows.slice(0,MAP_ROWS).map(function(e){
				var a=String(e.addr),c=E('td',{'class':'td qn'});
				box.qosCells.push(c);
				return E('tr',{'class':'tr'},[E('td',{'class':'td'},[e.type]),
					E('td',{'class':'td','title':a},[E('code',{},[a]),e.file?' '+_('(over file)'):'']),
					E('td',{'class':'td'},[e.dscp||'-']),c,
					E('td',{'class':'td qn'},self.readonly?'':E('button',{'class':'cbi-button cbi-button-remove','click':function(){return self.dynRemove(e.type,a);}},_('Remove')))]);
			});
			dom.content(box,[E('div',{'class':'qbox'},[colHead(cols,'qos-dyn-head'),E('div',{'id':'qos-dyn-box'},colTable(cols,trs))]),
				rows.length>MAP_ROWS?emP(_('The first %d entries are shown.').format(MAP_ROWS)):'']);
			$('qos-dyn-box').scrollTop=st;
		}
		rows.slice(0,MAP_ROWS).forEach(function(e,i){
			var t=e.timeout!=null?'%t'.format(e.timeout):_('never'),c=box.qosCells[i];
			if(c.textContent!==t)c.textContent=t;
		});
		var mb=$('qos-dyn-box'),mh=$('qos-dyn-head');
		if(mb&&mh)mh.style.paddingRight=Math.max(0,mb.offsetWidth-mb.clientWidth)+'px';
	},

	tabAdvanced:function(ctx){
		var self=this;
		var box={'class':'qos-box'};
		return E('div',{'id':'qos-ad'},[
			sect(_('Config and rules files'),[
				sdesc(_('Make a rules file active, download, upload over or delete it. qosify loads the active rules file only; %s is the base set and cannot be deleted.').format(DEFAULT_RULES)),
				E('div',{'id':'qos-ad-files'},[self.fileTable(ctx.files)]),
				E('div',{'class':'cbi-page-actions'},[
					self.newRuleButton(),' ',
					E('button',{'class':'cbi-button cbi-button-apply','id':'qos-ad-apply','disabled':'','title':_('Pick a file with Upload first'),'click':function(){return self.applyStaged();}},_('Upload & Apply')),' ',
					E('button',{'class':'cbi-button','data-ro-ok':'1','click':function(){
						var button=this;
						button.disabled=true;
						return self.downloadBackup().finally(function(){button.disabled=false;});
					}},_('Download all configs (.zip)')),' ',
					self.restoreButton()
				])
			],{'class':'qos-box','id':'qos-ad-bk'}),
			sect(_('Maintenance'),[
				sdesc(_('Re-runs the daemon\'s own device pass.')),
				gridTable([_('Action'),_('Description')],[
					[_('Re-check devices'),_('Every shaped section is looked up again, one whose device now exists is started and one whose device has gone is stopped. Nothing is reported back by the call — the result shows in the Service table on the Overview tab.')]
				]),
				E('div',{'class':'cbi-page-actions'},
					E('button',{'class':'cbi-button cbi-button-action','id':'qos-btn-chkdev','click':function(){return self.checkDevices();}},_('Check Devices')))
			],box),
			sect(_('Defaults'),[
				sdesc(_('Restore qosify defaults and make %s the only active rules file. Other rules files stay on disk. Shaping is left disabled.').format(DEFAULT_RULES)),
				gridTable([_('File'),_('Replaced with')],[
					[E('code',{},UCI_PATH),_('qosify package template')],
					[E('code',{},RULES_PATH),_('qosify package template')]
				]),
				E('div',{'class':'cbi-page-actions'},
					E('button',{'class':'cbi-button cbi-button-negative','click':function(){return self.resetDefaults();}},_('Reset')))
			],box)
		]);
	},

	useRuleFile:function(name){
		var self=this;
		self.lock();
		busyModal(_('Saving'),[E('p',{},_('Switching the active rule set and reloading qosify...'))]);
		var written=false;
		return self.activateRules(name).then(function(){
			written=true;
			return self.applyIfUp();
		}).then(function(){
			notify(_('%s is now the active rule set.').format(name),'info');
		}).catch(function(e){
			notify(written||e.written?_('%s was saved, but qosify could not apply it: %s').format(UCI_PATH,e):_('Could not switch rule set: %s').format(e),'danger');
		}).then(function(){return self.refreshOverview();}).finally(function(){busyDone();self.unlock();});
	},

	// The default file is never deleted, so deleting the only active file falls back
	// to it first and qosify is never left pointing at nothing.
	deleteRuleFile:function(name){
		var self=this;
		return confirmDialog(_('Delete rules file'),
			_('%s is deleted from the router and cannot be restored. Download it first if you need a copy.').format(RULES_DIR+name),
			_('Delete'),true).then(function(go){
			if(!go)return null;
			var on=true,written=false;
			self.lock();
			busyModal(_('Deleting'),[E('p',{},[_('Deleting %s and reloading qosify...').format(name)])]);
			// Read now: the Advanced tab is not polled, so the list on screen can be old.
			return listConfigs().then(function(index){
				var a=activeRuleNames(index);
				on=!a||a.indexOf(name)>=0;
				return a&&a.length===1&&on?self.activateRules(DEFAULT_RULES):null;
			}).then(function(){
				return callFileDelete(name);
			}).then(function(){
				written=true;
				self.ruleDrafts.delete(name);
				RULE_COUNTS.delete(name);
				// Not for a file qosify does not load.
				if(on)return self.applyIfUp();
			}).then(function(){
				notify(_('%s deleted.').format(name),'info');
			}).catch(function(e){
				notify(written?_('%s was deleted, but qosify could not apply it: %s').format(name,e):_('Could not delete %s: %s').format(name,e.written?_('%s was saved, but qosify could not apply it: %s').format(UCI_PATH,e):e),'danger');
			}).then(function(){return self.refreshOverview();}).finally(function(){busyDone();self.unlock();});
		});
	},

	fileTable:function(index){
		var self=this,act=activeRuleNames(index)||[],known=activeRuleNames(index)!=null;
		function btn(label,cls,off,fn,lbl){
			var tip=lbl?lbl:null;
			return E('button',{'class':'cbi-button '+cls+' qos-fbtn','disabled':off||self.readonly?'':null,'title':tip,'aria-label':tip,'click':fn},label);
		}
		function row(name,path,status,entries,st,rules){
			// Make active leaves this file as the only one, so it stays on offer while several are loaded.
			var on=rules&&act.length===1&&act[0]===name;
			var canUp=name==='qosify'||name===DEFAULT_RULES||RULE_SLOT.test(name);
			var fi=E('input',{'type':'file','style':'display:none','change':function(){
				var f=fi.files[0];
				fi.value='';
				if(f)self.stageFile(name,f);
			}});
			var picked=self.staged.get(name);
			if(picked)status=E('span',{},[status,' ',E('em',{'title':picked.name},[_('→ %s').format(picked.name)]),' ',
				E('button',{'class':'cbi-button qos-fclr','title':_('Remove this file from the upload'),'aria-label':_('Remove this file from the upload'),'click':function(){self.stageFile(name,null);}},'×')]);
			return [E('code',{},[path]),status,entries,st?fmtSize(st.size):'-',st?fmtMtime(st.mtime):'-',
				E('span',{'class':'qos-facts'},[
					// Only a rules file in /etc/qosify can be active; the config row keeps an
					// empty slot so the other buttons stay in their columns.
					rules?btn(on?_('Active'):_('Make active'),'cbi-button-action'+(on?' qos-fon':''),on||!known||!rulePattern(name),function(){return self.useRuleFile(name);},on?_('%s is the active rules file').format(name):_('Make %s active').format(name)):
						E('span',{'class':'qos-fbtn qos-fgap','aria-hidden':'true'}),
					self.dlBtn(name),
					fi,btn(_('Upload'),'',!canUp,function(){fi.click();},_('Upload over %s').format(name==='qosify'?UCI_PATH:name)),
					btn(_('Delete'),'cbi-button-negative',!rules||name===DEFAULT_RULES,function(){return self.deleteRuleFile(name);},name===DEFAULT_RULES?_('%s is the base set and cannot be deleted').format(name):_('Delete %s').format(name))
				])];
		}
		if(index)self.staged.forEach(function(f,name){
			if(name!=='qosify'&&!index.files.some(function(x){return x.name===name;}))self.staged.delete(name);
		});
		var secN=cfgCount(),rows=[row('qosify',UCI_PATH,index&&index.config?(secN?badge('success',_('Valid')):badge('warning',_('Found (empty or invalid)'))):index?badge('danger',_('Missing')):badge('warning',_('Unknown')),
			N_(secN,'%d section','%d sections').format(secN),index&&index.config,false)];
		if(index)index.files.forEach(function(file){
			var c=RULE_COUNTS.get(file.name),n=c&&c.size===file.size&&c.mtime===file.mtime?c.n:null;
			rows.push(row(file.name,RULES_DIR+file.name,!known?badge('warning',_('Unknown')):act.indexOf(file.name)>=0?badge('success',_('Active')):badge('warning',_('Not active')),
				n==null?'-':N_(n,'%d rule','%d rules').format(n),file,true));
		});
		return gridTable([_('File'),_('Status'),_('Entries'),_('Size'),_('Modified'),_('Actions')],rows);
	},

	// Files picked per row wait here, so the config and a rules file can go up together.
	staged:new Map(),

	stagedUi:function(){
		var b=$('qos-ad-apply'),n=this.staged.size;
		if(!b)return;
		b.disabled=this.readonly||!n;
		dom.content(b,n?_('Upload & Apply (%d)').format(n):_('Upload & Apply'));
	},

	stageFile:function(name,f){
		if(f)this.staged.set(name,f);else this.staged.delete(name);
		var files=$('qos-ad-files');
		if(files)dom.content(files,this.fileTable(this.ruleFiles));
		this.stagedUi();
	},

	// The config goes first, so ruleWarn() sees the uploaded classes. Every file is read
	// and checked before anything is written, and qosify reloads once at the end.
	applyStaged:function(){
		var self=this,items=Array.from(self.staged.entries());
		if(!items.length)return null;
		items.sort(function(a,b){return (a[0]==='qosify'?0:1)-(b[0]==='qosify'?0:1);});
		var dirty=items.some(function(it){var d=self.ruleDrafts.get(it[0]);return d&&d.text!==d.original;});
		return confirmDialog(_('Upload files'),
			items.map(function(it){return configPath(it[0])+' ← '+it[1].name;}).join('; ')+'. '+
			_('These files on the router are replaced and qosify is reloaded. Download a copy first if you need one.')+
			(dirty?' '+_('Unsaved changes to a file in the Rules editor are discarded.'):''),
			_('Upload and apply'),true).then(function(go){
			if(!go)return null;
			self.lock();
			busyModal(_('Uploading'),[E('p',{},_('Reading and validating files...'))]);
			var data={};
			return Promise.all(items.map(function(it){
				return readUpload(it[1]).then(function(d){
					var e=it[0]==='qosify'?validateUci(d):validateRules(d);
					if(e)throw new Error(configPath(it[0])+': '+e);
					data[it[0]]=d;
				});
			})).then(function(){
				return self.writeFiles(items.map(function(it){return [it[0],data[it[0]]];}));
			}).then(function(warns){
				self.staged.clear();
				notify((warns.applied?_('%s uploaded, qosify reloaded.'):_('%s uploaded.')).format(items.map(function(it){return configPath(it[0]);}).join(' & ')),'info');
				warns.forEach(function(t){notify(t,'warning');});
			}).catch(function(e){
				if(e.saved&&e.saved.length===items.length)self.staged.clear();
				notify(e.saved?e.message:_('Upload failed: %s').format(e),'danger');
			}).then(function(){
				return self.refreshAll();
			}).finally(function(){busyDone();self.unlock();self.stagedUi();});
		});
	},

	// Writes checked [name,text] pairs, the config first, and reloads qosify once.
	// Resolves with the rule warnings to show, with .applied set when qosify was reloaded.
	// An error after the first write has the written names in .saved and in its message.
	writeFiles:function(list){
		var self=this,warns=[],done=[],config=false;
		return list.reduce(function(p,it){
			return p.then(function(){
				var name=it[0],d=it[1];
				if(name==='qosify'){
					config=true;
					// Reverted after the write: uci cannot load, or revert, a broken or missing file.
					return restoreConfig('qosify',d).then(function(){
						done.push(name);
						return callUciRevert('qosify');
					}).then(function(){
						return reloadUci();
					});
				}
				ruleWarn(d,self.getClasses().map(function(c){return c.name;})).forEach(function(t){warns.push(t);});
				return restoreConfig(name,d).then(function(){
					done.push(name);
					self.ruleDrafts.delete(name);
					RULE_COUNTS.delete(name);
				});
			});
		},Promise.resolve()).then(function(){
			// The default rule set uploaded on its own replaces the active set, as Reset does.
			if(list.length===1&&list[0][0]===DEFAULT_RULES)return self.activateRules(DEFAULT_RULES,true);
		}).then(function(){
			// Read after the writes: a glob in list defaults can match a new file as well.
			// With the list unknown, qosify is reloaded.
			return config?null:listConfigs().catch(function(){return null;});
		}).then(function(index){
			var a=activeRuleNames(index);
			if(!a||list.some(function(it){return a.indexOf(it[0])>=0;}))
				return self.applyService().then(function(){warns.applied=true;});
		}).then(function(){return warns;}).catch(function(e){
			if(!done.length)throw e;
			var msg=done.length<list.length?_('%s was saved but the rest was not, and qosify was not reloaded: %s'):_('%s was saved, but qosify could not apply it: %s');
			throw Object.assign(new Error(msg.format(done.map(configPath).join(', '),e.message||e),{cause:e}),{saved:done});
		});
	},

	// A backup .zip holds etc/config/qosify and etc/qosify/*.conf, maybe under a
	// folder when it was zipped again. Only the files Upload & Apply takes are used,
	// each checked the same way; nothing is written unless every one passes.
	restoreButton:function(){
		var self=this;
		var fi=E('input',{'type':'file','accept':'.zip,application/zip','style':'display:none','change':function(){
			var f=fi.files[0];
			fi.value='';
			if(f)return self.restoreBackup(f);
		}});
		return E('span',{},[fi,E('button',{'class':'cbi-button','disabled':this.readonly?'':null,'click':function(){fi.click();}},
			_('Restore from .zip…'))]);
	},

	restoreBackup:async function(f){
		var list=[],skipped=[];
		try{
			if(f.size>1048576)throw new Error(_('File too large (max 1MB)'));
			var decoder=new TextDecoder('utf-8',{fatal:true}),seen={};
			var entries=await zip.read(await f.arrayBuffer(),64,MAX_FILE,restoreName);
			entries.forEach(function(e){
				var name=restoreName(e.path);
				if(!name){skipped.push(e.path);return;}
				if(seen[name])throw new Error(_('%s is in the ZIP more than once.').format(configPath(name)));
				seen[name]=true;
				var d;
				try{d=decoder.decode(e.bytes).replace(/\r\n/g,'\n');}
				catch(err){throw new Error(_('%s: %s').format(configPath(name),_('Binary content rejected')),{cause:err});}
				// A rules file can be saved empty in the editor, so a backup can hold one.
				if(!d.length&&name==='qosify')throw new Error(_('%s: %s').format(configPath(name),_('Empty file')));
				var v=name==='qosify'?validateUci(d):validateRules(d);
				if(v)throw new Error(configPath(name)+': '+v);
				list.push([name,d]);
			});
			if(!list.length)throw new Error(_('The ZIP holds no qosify config or rules files.'));
		}
		catch(e){
			notify(_('Restore failed: %s').format(e.message||e),'danger');
			return;
		}
		var self=this;
		list.sort(function(a,b){return (a[0]==='qosify'?0:1)-(b[0]==='qosify'?0:1);});
		var paths=list.map(function(it){return configPath(it[0]);}).join(', ');
		var dirty=list.some(function(it){var d=self.ruleDrafts.get(it[0]);return d&&d.text!==d.original;});
		var go=await confirmDialog(_('Restore from .zip'),
			_('From %s: %s.').format(f.name,paths)+' '+
			_('These files on the router are replaced and qosify is reloaded. Other rules files are kept. Download a copy first if you need one.')+
			(skipped.length?' '+_('Left out of the restore: %s').format(skipped.join(', '))+'.':'')+
			(dirty?' '+_('Unsaved changes to a file in the Rules editor are discarded.'):''),
			_('Restore and apply'),true);
		if(!go)return;
		self.lock();
		busyModal(_('Restoring'),[E('p',{},_('Writing files and reloading qosify...'))]);
		try{
			var warns=await self.writeFiles(list);
			notify((warns.applied?_('%s restored, qosify reloaded.'):_('%s restored.')).format(paths),'info');
			if(skipped.length)notify(_('Left out of the restore: %s').format(skipped.join(', ')),'warning');
			warns.forEach(function(t){notify(t,'warning');});
		}
		catch(e){
			notify(e.saved?e.message:_('Restore failed: %s').format(e.message||e),'danger');
		}
		try{
			await self.refreshAll();
			// The restored config can name a rules file that was left out.
			var act=activeRuleNames(self.ruleFiles);
			if(skipped.length&&act&&!act.length)notify(_('No rules file in /etc/qosify is active. Use Make active to load one.'),'warning');
		}
		finally{busyDone();self.unlock();}
	},

	freeSlots:function(){
		var used=(this.ruleFiles?this.ruleFiles.files:[]).map(function(x){return x.name.slice(0,3);});
		return ['01','02','03','04','05'].filter(function(n){return used.indexOf(n+'-')<0;});
	},

	// A new rules file takes a free slot 01 to 05, so it sorts after 00-defaults.conf.
	newRuleButton:function(){
		var self=this;
		var fi=E('input',{'type':'file','style':'display:none','change':function(){
			var f=fi.files[0];
			fi.value='';
			if(f)self.newRuleDialog(f);
		}});
		return E('span',{},[fi,E('button',{'class':'cbi-button','disabled':this.readonly?'':null,'click':function(){
			if(!self.freeSlots().length){
				notify(_('All five extra rules slots (01 to 05) are in use. Delete a file first.'),'warning');
				return;
			}
			fi.click();
		}},_('Upload new rules file…'))]);
	},

	newRuleDialog:function(f){
		var self=this;
		var base=f.name.replace(/^\d+-/,'').replace(/\.conf$/i,'').replace(/[^A-Za-z0-9._+ -]/g,'-')||'rules';
		var slot=E('select',{'class':'cbi-input-select','id':'qos-new-slot'},self.freeSlots().map(function(n){return E('option',{'value':n},n);}));
		var nm=E('input',{'type':'text','class':'cbi-input-text','id':'qos-new-name','value':base});
		ui.showModal(_('Upload new rules file'),[
			E('p',{},_('Saved in /etc/qosify as NN-name.conf. Files load in number order, after %s.').format(DEFAULT_RULES)),
			E('div',{'class':'cbi-value'},[E('label',{'class':'cbi-value-title','for':'qos-new-slot'},_('Slot')),slot]),
			E('div',{'class':'cbi-value'},[E('label',{'class':'cbi-value-title','for':'qos-new-name'},_('Name')),nm]),
			E('div',{'class':'right'},[
				E('button',{'class':'cbi-button','click':function(){ui.hideModal();}},_('Cancel')),' ',
				E('button',{'class':'cbi-button cbi-button-action','click':function(){
					var name=slot.value+'-'+trim(nm.value)+'.conf';
					if(!RULE_SLOT.test(name)){notify(_('Use only letters, digits, space and . _ + - in the name.'),'danger');return;}
					ui.hideModal();
					return self.createRule(name,f);
				}},_('Upload'))
			])
		]);
	},

	createRule:function(name,f){
		var self=this;
		self.lock();
		busyModal(_('Uploading'),[E('p',{},[_('Reading and validating %s...').format(f.name)])]);
		var warns=[],on=false,written=false;
		return readUpload(f).then(function(d){
			var e=validateRules(d);
			if(e)throw new Error(e);
			ruleWarn(d,self.getClasses().map(function(c){return c.name;})).forEach(function(t){warns.push(t);});
			// The free slots can be out of date, and restore replaces a file of that name.
			return listConfigs().then(function(index){
				if(index.files.some(function(x){return x.name===name;}))throw new Error(_('%s already exists.').format(RULES_DIR+name));
				return restoreConfig(name,d);
			});
		}).then(function(){
			written=true;
			return listConfigs();
		}).then(function(index){
			// The stock list defaults /etc/qosify/*.conf matches the new file as well.
			var a=activeRuleNames(index);
			on=a?a.indexOf(name)>=0:null;
			return on?self.applyIfUp():null;
		}).then(function(sent){
			notify((sent?_('%s uploaded, qosify reloaded.'):on===false?_('%s uploaded. It is not active yet: use Make active to load it.'):_('%s uploaded.')).format(RULES_DIR+name),'info');
			warns.forEach(function(t){notify(t,'warning');});
		}).catch(function(e){
			notify(written?_('%s was saved, but qosify could not apply it: %s').format(RULES_DIR+name,e):_('Upload failed: %s').format(e),'danger');
		}).then(function(){return self.refreshAll();}).finally(function(){busyDone();self.unlock();});
	},

	downloadBlob:function(b,name){
		var url=URL.createObjectURL(b);
		var a=E('a',{'href':url,'download':name,'style':'display:none'});
		document.body.appendChild(a);
		a.click();
		setTimeout(function(){
			URL.revokeObjectURL(url);
			a.remove();
		},2000);
	},

	dlBtn:function(name){
		var self=this;
		var tip=_('Download %s').format(name==='qosify'?UCI_PATH:name);
		return E('button',{'class':'cbi-button cbi-button-action','data-ro-ok':'1','title':tip,'aria-label':tip,'click':function(){
			return readConfig(name).then(function(file){
				self.downloadBlob(new Blob([configBytes(file.data)],{type:'application/octet-stream'}),name);
			}).catch(function(e){
				notify(_('Could not read %s: %s').format(configPath(name),e),'danger');
			});
		}},_('Download'));
	},

	downloadBackup:async function(){
		try{
			var first=await listConfigs(),files=[];
			var names=['qosify'].concat(first.files.map(function(f){return f.name;}));
			for(var i=0;i<names.length;i++){
				var name=names[i],path=configPath(name);
				// ZIP tools on Windows can interpret backslashes as path separators.
				if(name.indexOf('\\')>=0)
					throw new Error(_('The file name %s cannot be stored safely in ZIP.').format(name));
				try{
					var file=await readConfig(name);
					files.push({path:path.slice(1),bytes:configBytes(file.data)});
				}
				catch(e){
					throw new Error(_('Could not read %s. Try downloading again.').format(path), { cause: e });
				}
			}
			var last=await listConfigs();
			var lastNames=last.files.map(function(f){return f.name;});
			var missing=names.slice(1).find(function(n){return lastNames.indexOf(n)<0;});
			if(missing||!last.config)
				throw new Error(_('Could not read %s. Try downloading again.').format(configPath(missing||'qosify')));
			if(lastNames.length!==first.files.length)
				throw new Error(_('The rules file list changed. Try downloading again.'));

			var now=new Date();
			function pad(n){return String(n).padStart(2,'0');}
			var label=[now.getFullYear(),pad(now.getMonth()+1),pad(now.getDate())].join('-')+'_'
				+[pad(now.getHours()),pad(now.getMinutes()),pad(now.getSeconds())].join('-');
			this.downloadBlob(zip.create(files,now),'qosify-backup-'+label+'.zip');
		}
		catch(e){notify(_('Backup failed: %s').format(e.message||e),'danger');}
	},

	tabStatus:function(ctx){
		var section=E('div',{'id':'qos-st'});
		var fs1=sect(_('qosify-status'));
		var body=E('div',{'id':'qos-st-body'},[
			E('pre',{'id':'qos-st-pre','style':'display:none'}),
			E('div',{'id':'qos-st-msg'})
		]);
		this.fillStatus(body,ctx);
		fs1.appendChild(body);
		section.appendChild(fs1);
		return section;
	},

	// ubus call qosify get_stats. Master adds ebpf_map_entries, last_reload_time,
	// dns_cache and classes/dscp/dns tables; 24.10 (1501e09) returns
	// qosify_map_stats() at the top level, one table per class, packets only.
	// Only what the reply contains is rendered.
	isCounter:function(v){return !!v&&typeof v==='object'&&(v.packets!=null||v.bytes!=null);},
	// qosify_map_get_ebpf_entry_count() sums the IPv4 and IPv6 address maps only.
	// One line under the class bars; 1501e09 sends none of these, so there is none.
	infoNodes:function(st){
		var out=[];
		function add(k,v){out.push(out.length?' · ':'',E('code',{},k),' '+v);}
		if(st.ebpf_map_entries!=null)add('ebpf_map_entries',String(st.ebpf_map_entries));
		if(st.last_reload_time)add('last_reload_time',fmtMtime(st.last_reload_time));
		if(st.dns_cache)add('dns_cache','size %d, hits %d, misses %d'.format(st.dns_cache.size||0,st.dns_cache.hits||0,st.dns_cache.misses||0));
		return out.length?E('p',{'class':'qos-cn-info'},out):null;
	},

	// dump lists port, address and DNS entries, but pattern_stats is the only
	// per-entry counter the datapath keeps, so only DNS patterns are listed; the
	// rest is class totals. A raw DSCP as a number, -1 for anything
	// __qosify_map_dscp_value() would reject (strtoul base 0, below 64).
	dscpVal:function(v){
		var s=String(v==null?'':v).replace(/^\+/,'').toUpperCase(),n;
		if(DSCP_VAL[s]!=null)return DSCP_VAL[s];
		n=dscpNum(s);
		return n===null||n>=64?-1:n;
	},
	// What each class marks with; ingress and egress already fall back to value.
	dscpMarks:function(){
		var m={};
		this.getClasses().forEach(function(c){
			m[c.name]=(c.ingress===c.egress)?c.ingress:c.ingress+'/'+c.egress;
		});
		return m;
	},
	dscpRanks:function(){
		var m={},self=this;
		this.getClasses().forEach(function(c){m[c.name]=dscpRank(self.dscpVal(c.egress||c.ingress));});
		return m;
	},
	// DNS rows, the most traffic first by the measure, then by dscpRank(). Entries
	// added over ubus (user, no file) carry a timeout and follow the file entries,
	// so the MAP_ROWS cut falls on them. With one CAKE mode a row's bar takes the
	// colour of the tin its dscp lands in.
	mapRows:function(entries,dns){
		var rows=[],dyn=[],cls=this.dscpRanks(),self=this,f=this.cnPk?'packets':'bytes',
			m=this.cakeModes(),mode=m.length===1&&MODES.indexOf(m[0])>=0?m[0]:null,i,e,a,rk,t;
		for(i=0;i<entries.length;i++){
			e=entries[i]||{};
			if(e.type!=='dns')continue;
			a=(e.user&&!e.file)?dyn:rows;
			rk=String(e.dscp==null?'':e.dscp).replace(/^\+/,'');
			t=mode?this.tinOf(mode,rk):-1;
			a.push({type:e.type,addr:e.addr,dscp:e.dscp,file:!!e.file,user:!!e.user,
				timeout:e.timeout,ix:a.length,n:dns&&dns[e.addr]?Number(dns[e.addr][f])||0:0,
				color:mode?(t<0?CN_NONE:TIN_COLORS[mode][t]):'',
				rk:cls[rk]!=null?cls[rk]:dscpRank(self.dscpVal(rk))});
		}
		function byTraffic(x,y){return y.n-x.n||y.rk-x.rk||x.ix-y.ix;}
		return rows.sort(byTraffic).concat(dyn.sort(byTraffic));
	},
	// The tin a class or codepoint lands in under mode, a class by its egress
	// codepoint as the class bars place it; -1 for a value qosify would reject.
	tinOf:function(mode,d){
		var c=this.getClasses().filter(function(x){return x.name===d;})[0],v=this.dscpVal(c?c.egress||c.ingress:d);
		return v<0?-1:+TIN_MAP[mode].charAt(v);
	},
	// dns is the get_stats dns table keyed by pattern; a pattern with no traffic is
	// omitted from it, so it is zero once the table exists.
	// hits counts every matching lookup, packets the pattern_id in the address map
	// entry, which __qosify_map_set_entry() only writes when the DSCP changes.
	// The signature covers the listing's shape only, not the map entry total:
	// qosify adds and expires address entries for DNS results all the time, and
	// with the total in it the table was rebuilt on nearly every tick. While it
	// holds, the traffic and timeout cells and the footer are set in place.
	mapSig:function(rows){
		var out=String(rows.length),i,r;
		for(i=0;i<rows.length&&i<MAP_ROWS;i++){
			r=rows[i];
			out+='\n'+[r.addr,r.dscp,r.file,r.user,r.timeout!=null].join(',');
		}
		return out;
	},

	// qosify_map_dump() emits timeout for user entries only; no column without one.
	// Header and rows are two fixed-layout tables sharing column widths: the
	// header sits above the scroll box, so nothing scrolls under it, and is
	// padded by the scrollbar width so the columns line up.
	mapNodes:function(rows){
		var cells=this._mapCells=[],wcol=rows.some(function(r){return r.timeout!=null;}),
			cols=[['dns',30],['dscp',12],[_('file / user'),10],['',15],[_('hits / packets / bytes'),28,1]];
		if(wcol)cols.push([_('timeout'),12,1]);
		var trs=rows.slice(0,MAP_ROWS).map(function(r){
			var src=[],a=String(r.addr!=null?r.addr:'-'),c={f:E('div'),t:E('td',{'class':'td qn'}),w:wcol?E('td',{'class':'td qn'}):null};
			if(r.file)src.push('file');
			if(r.user)src.push('user');
			cells.push(c);
			return E('tr',{'class':'tr'},[E('td',{'class':'td','title':a},E('code',{},[a])),
				E('td',{'class':'td'},[r.dscp||'-']),E('td',{'class':'td'},src.join(', ')||'-'),
				E('td',{'class':'td'},E('div',{'class':'cbi-progressbar'},c.f)),c.t,c.w||'']);
		});
		return E('div',{'class':'qbox'},[colHead(cols,'qos-cn-map-head'),E('div',{'id':'qos-cn-map-box'},colTable(cols,trs))]);
	},

	// Bars are linear against the busiest row shown, a non-zero row kept at 1%.
	mapValues:function(rows,dns){
		var lg=$('qos-cn-map-sect-title'),t,max=0;
		rows.slice(0,MAP_ROWS).forEach(function(r){if(r.n>max)max=r.n;});
		(this._mapCells||[]).forEach(function(c,i){
			var r=rows[i],e=(dns&&dns[r.addr])||{},t,w;
			t=!dns?'-':[Number(e.hits||0).toLocaleString(),Number(e.packets||0).toLocaleString(),'%1024.2mB'.format(e.bytes||0)].join(' / ');
			w=r.timeout!=null?'%t'.format(r.timeout):'-';
			if(c.t.textContent!==t)c.t.textContent=t;
			if(c.w&&c.w.textContent!==w)c.w.textContent=w;
			c.f.style.width=(max&&r.n?Math.max(r.n/max*100,1):0).toFixed(2)+'%';
			c.f.style.background=r.color;
		});
		t=rows.length>MAP_ROWS?_('DNS Entries (%d of %d)').format(MAP_ROWS,rows.length):_('DNS Entries (%d)').format(rows.length);
		if(lg&&lg.textContent!==t)lg.textContent=t;
		var mb=$('qos-cn-map-box'),mh=$('qos-cn-map-head');
		if(mb&&mh)mh.style.paddingRight=Math.max(0,mb.offsetWidth-mb.clientWidth)+'px';
	},

	// One service list and one get_stats, then dump alongside qosify-status: the
	// map listing's traffic column reads the stats just fetched, so both are
	// chained after them, and qosify-status is only forked while qosify runs.
	// Master always opens the dns table, so its absence identifies the build
	// rather than a quiet period: 25.12 and 24.10 (1501e09) have none, so dump is
	// not called and DNS Entries stays hidden, and it shows by itself on any build
	// that gains the table. fillMap() skips the rebuild while its signature is
	// unchanged, so the one-entry-per-port dump costs a compare, not a redraw. Past
	// DUMP_PORTS dump is not called, and the dns table lists the rules with traffic.
	refreshCounters:function(force){
		var self=this;
		if(self.currentTab!=='cn'||(self._cn&&!force))return Promise.resolve();
		// As in refreshDyn(), a forced refresh runs again after the one in flight.
		if(self._cn)return self._cn.then(function(){return self.refreshCounters(true);});
		self._cn=Promise.all([
			callServiceList('qosify').catch(function(){return null;}),
			callQosifyStats().catch(function(){return null;})
		]).then(function(d){
			var ctx={running:d[0]?runSeen(d[0]):null,stats:d[1]};
			self._cnStats=ctx.running?ctx.stats:null;
			if(ctx.stats)self._cnDns=ctx.stats.dns!=null;
			nqbSeen(ctx.stats);
			self.fillCounters(ctx);
			return Promise.all([self._cnDns&&dumpFits(self.ruleFiles)?askDump():null,ctx.running,
				ctx.running&&!self.readonly?L.resolveDefault(fs.exec('/usr/sbin/qosify-status',[]),null):null]);
		}).then(function(r){
			self.fillTins(r[1],r[2]);
			var dns=self._cnStats&&self._cnStats.dns;
			if(!r[0]&&dns&&!dumpFits(self.ruleFiles))
				r[0]={entries:Object.keys(dns).map(function(k){return {type:'dns',addr:k,dscp:dns[k].dscp};})};
			self.fillMap(r[0],dns,r[1]);
		}).finally(function(){self._cn=null;});
		return self._cn;
	},

	// The measure picks bytes or packets for the donuts, bars and shares; the
	// tables keep both figures.
	tabCounters:function(){
		var self=this;
		return E('div',{'id':'qos-cn'},[
			E('div',{'id':'qos-cn-measure'},[E('label',{'for':'qos-cn-unit'},_('Measure')),
				E('select',{'id':'qos-cn-unit','class':'cbi-input-select','change':function(ev){self.cnPk=ev.target.value==='packets';self.redrawCounters();}},
					[E('option',{'value':'bytes'},_('Bytes')),E('option',{'value':'packets'},_('Packets'))])]),
			sect(_('Traffic by CAKE Tin'),E('div',{'id':'qos-cn-tins'},emP(_('Loading...'))),{'id':'qos-cn-tin-sect','style':'display:none'}),
			sect(_('Traffic by Class'),[E('div',{'id':'qos-cn-msg'}),E('div',{'id':'qos-cn-bars'}),
				E('p',{'id':'qos-cn-note','class':'qos-cn-info','style':'display:none'},[_('qosify reports packets only per class.')]),
				E('div',{'id':'qos-cn-info'})]),
			sect(_('DNS Entries'),E('div',{'id':'qos-cn-map'},emP(_('Loading...'))),{'id':'qos-cn-map-sect','style':'display:none'}),
			sect(_('Traffic by DSCP'),E('div',{'id':'qos-cn-dscp'}),{'id':'qos-cn-dscp-sect','style':'display:none'}),
			E('div',{'class':'cbi-page-actions'},E('button',{'class':'cbi-button cbi-button-negative','id':'qos-btn-cnreset','disabled':'',
				'click':function(){return self.resetCounters();}},_('Reset counters')))
		]);
	},

	// A new measure draws again from the last replies, with no new calls.
	redrawCounters:function(){
		this.drawBars();
		this.drawTins();
		if(this._cnDns&&this._mapDump)this.fillMap(this._mapDump,this._cnStats&&this._cnStats.dns);
	},

	// get_stats with reset zeroes the counters it reports: the classes, and on
	// newer qosify the DSCP and DNS tables and the DNS cache hits. tc owns the tin
	// counters, which only a new qdisc clears.
	resetCounters:function(){
		var self=this;
		return confirmDialog(_('Reset counters'),_('Zero qosify\'s own counters (get_stats)? The CAKE tin counters belong to tc and are kept.'),_('Reset counters'),true).then(function(go){
			if(!go)return null;
			self.lock();
			return callQosifyStatsReset(true).then(function(){
				notify(_('Counters reset.'),'info');
			},function(e){notify(_('Reset failed: %s').format(e),'danger');}).finally(function(){self.unlock();return self.refreshCounters(true);});
		});
	},

	// get_stats dscp: every packet by the DSCP read back from it after the
	// classifier, with the tin colours and order of the class chart. A value no
	// codepoint names is keyed 0x%02x (qosify_dscp_name()) and kept under that key.
	dscpTotals:function(t,mode){
		var rows=[],pk=0,bytes=null,self=this,byTin=MODES.indexOf(mode)>=0;
		Object.keys(t).sort().forEach(function(k,ix){
			if(!t[k]||t[k].packets==null||self.dscpVal(k)<0)return;
			var v=self.dscpVal(k),tn=byTin&&v>=0?+TIN_MAP[mode].charAt(v):-1;
			pk+=t[k].packets;
			if(t[k].bytes!=null)bytes=(bytes||0)+t[k].bytes;
			rows.push({name:k,pk:t[k].packets,bytes:t[k].bytes,tin:tn,rk:dscpRank(v),
				color:!byTin?CN_COLORS[ix%CN_COLORS.length]:tn<0?CN_NONE:TIN_COLORS[mode][tn]});
		});
		rows.sort(function(a,b){return b.tin-a.tin||b.rk-a.rk||(a.name<b.name?-1:1);});
		rows.pk=pk;
		rows.bytes=bytes;
		return this.measure(rows);
	},

	// tcp_default/udp_default count what no rule matched while dscp_default_tcp/udp
	// names no class. dscp_lookup_class() leaves those packets unmarked whatever
	// codepoint is set, so they are placed with CS0. A default naming a class sends
	// that traffic to the class itself and leaves the slot idle, so it is skipped.
	defMarks:function(){
		var d=uci.sections('qosify','defaults')[0]||{},cls=this.getClasses().map(function(c){return c.name;}),m={},k,v;
		for(k in CN_DEF){
			v=d[CN_DEF[k]]?String(d[CN_DEF[k]]):'CS0';
			if(cls.indexOf(v.replace(/^\+/,''))<0)m[k]='CS0';
		}
		return m;
	},
	// Cumulative totals since the config was last applied, EF first and bulk last.
	// Grouped and coloured by the tin the class's egress codepoint lands in under
	// mode, highest priority tin first as the donut tables are, then by codepoint within
	// a tin. With no single mode to fold by, codepoint order and a colour per name.
	classTotals:function(st,mode){
		var cls=st&&st.classes,k,rows=[],names=[],pk=0,bytes=null,self=this,
			fold=MODES.indexOf(mode)>=0,rank=this.dscpRanks(),mark=this.dscpMarks(),tin={},def=this.defMarks();
		if(fold)this.getClasses().forEach(function(c){
			var v=self.dscpVal(c.egress||c.ingress);
			tin[c.name]=v<0?-1:+TIN_MAP[mode].charAt(v);
		});
		for(k in def){
			var dv=this.dscpVal(def[k]);
			mark[k]=def[k];
			rank[k]=dscpRank(dv);
			if(fold)tin[k]=dv<0?-1:+TIN_MAP[mode].charAt(dv);
		}
		if(!cls){
			cls={};
			for(k in st)if(self.isCounter(st[k]))cls[k]=st[k];
		}
		for(k in cls)if(cls[k].packets!=null&&(!CN_DEF[k]||def[k]))names.push(k);
		names.sort();
		names.forEach(function(n,ix){
			var v=cls[n].packets||0;
			pk+=v;
			if(cls[n].bytes!=null)bytes=(bytes||0)+cls[n].bytes;
			var t=tin[n]!=null?tin[n]:-1;
			rows.push({name:n,pk:v,bytes:cls[n].bytes,tin:t,
				color:!fold?CN_COLORS[ix%CN_COLORS.length]:t<0?CN_NONE:TIN_COLORS[mode][t],
				mark:mark[n]||'',rk:rank[n]!=null?rank[n]:-1000});
		});
		rows.sort(function(a,b){return b.tin-a.tin||b.rk-a.rk||(a.name<b.name?-1:1);});
		rows.pk=pk;
		rows.bytes=bytes;
		return this.measure(rows);
	},
	// The figure for bars, shares and donuts: bytes where the reply has them,
	// unless Packets is picked. rows.total sums it; rows.pk and rows.bytes stay
	// for the table columns.
	measure:function(rows){
		var b=!this.cnPk&&rows.bytes!=null;
		rows.unit=b?'bytes':'packets';
		rows.total=0;
		rows.forEach(function(r){r.v=b?r.bytes||0:r.pk;rows.total+=r.v;});
		return rows;
	},

	// The CAKE mode behind each shaped direction. cmd_add_qdisc() writes mode, then
	// options, then the direction's options, and tc keeps the last mode keyword.
	// cmd_add_ingress() attaches the classifier before it checks ingress, so an
	// unshaped ingress is still counted.
	cakeModes:function(){
		var r=[];
		['interface','device'].forEach(function(t){
			uci.sections('qosify',t,function(s){
				if(uciBool(s.disabled,false)||!s.name)return;
				var c=ifCfg(s,t==='device');
				[[c.egress,s.egress_options],[c.ingress,s.ingress_options]].forEach(function(d){
					if(!d[0])return;
					var mode=c.mode;
					(String(s.options||'')+' '+String(d[1]||'')).split(/\s+/).forEach(function(w){if(MODES.indexOf(w)>=0)mode=w;});
					if(r.indexOf(mode)<0)r.push(mode);
				});
			});
		});
		return r;
	},

	// qosify-status, as the Status tab prints it: tc -s qdisc for each shaped
	// direction, under an egress or ingress status: line. The 25.12 script asks for
	// the root qdisc only, and a cake_mq root has no tins: its children keep them.
	// q_cake.c prints a column per tin in tin_order, lowest priority first, so a
	// column is a TIN_COLORS index; rows are reversed to put the highest priority
	// tin first, as the class bars are. Qdiscs of one direction running the same
	// mode are summed tin by tin, so a direction gets a group per mode it runs.
	cakeTins:function(txt){
		var blk=[],grp=[],key={},b=null,dir=null;
		String(txt||'').split('\n').forEach(function(l){
			var m,w;
			if(/^===== (?:interface|device) \S+: /.test(l))b=dir=null;
			else if((m=l.match(/^(egress|ingress) status:$/))){b=null;dir=m[1];}
			else if(/^qdisc /.test(l)){
				w=l.split(/\s+/).filter(function(x){return MODES.indexOf(x)>=0;});
				b=dir&&/^qdisc cake(_mq)? /.test(l)?{dir:dir,mode:w.pop()}:null;
				if(b)blk.push(b);
			}
			else if(b&&!b.names&&/^\s+(Bulk|Tin 0)\b/.test(l))b.names=l.trim().split(/\s{2,}/);
			else if(b&&b.names&&(m=l.match(/^  (pkts|bytes|drops|marks)\s+(.*)$/)))
				b[m[1]]=m[2].trim().split(/\s+/).map(Number);
		});
		blk.forEach(function(b){
			if(!b.names||!b.pkts)return;
			var k=b.dir+'|'+b.mode+'|'+b.names.join('|'),g=key[k];
			if(!g)grp.push(g=key[k]={dir:b.dir,mode:b.mode,names:b.names,pkts:[],bytes:[],drops:[],marks:[]});
			['pkts','bytes','drops','marks'].forEach(function(f){
				if(!b[f])g[f]=null;
				else if(g[f])b[f].forEach(function(v,i){g[f][i]=(g[f][i]||0)+v;});
			});
		});
		return grp.map(function(g){
			var c=TIN_COLORS[g.mode],n=g.names.length,rows=g.names.map(function(t,i){
				return {name:t,pk:g.pkts[i]||0,bytes:g.bytes?g.bytes[i]||0:null,
					drops:g.drops?g.drops[i]||0:null,marks:g.marks?g.marks[i]||0:null,
					color:c&&c.length===n?c[i]:CN_COLORS[i%CN_COLORS.length]};
			}).reverse();
			rows.dir=g.dir;
			rows.mode=g.mode;
			rows.pk=rows.reduce(function(t,r){return t+r.pk;},0);
			rows.bytes=g.bytes?rows.reduce(function(t,r){return t+r.bytes;},0):null;
			return rows;
		});
	},

	// A compact box, header table above the rows as on DNS Entries: name, codepoint
	// where a row has one, a .cbi-progressbar, then packets and bytes under the
	// names get_stats uses and the share, with a total row. Bars and shares follow
	// the measure. Built again only when the rows or columns change; otherwise
	// cells and bar widths are set in place. Length is (row/largest row)^BAR_EXP,
	// a non-zero row kept at 1%.
	drawChart:function(box,rows,empty,head){
		var total=rows.total||0,max=0,c=box.qosChart,sig,
			dcol=rows.some(function(r){return r.mark;}),
			bcol=rows.bytes!=null;
		if(!rows.length){box.qosChart=null;dom.content(box,emP(empty));return;}
		rows.forEach(function(r){if(r.v>max)max=r.v;});
		sig=[dcol,bcol].concat(rows.map(function(r){return r.name;})).join('\n');
		function td(n,t){return E('td',{'class':n?'td qn':'td left','data-title':t});}
		function set(el,v){if(el&&el.textContent!==v)el.textContent=v;}
		function num(n){return Number(n||0).toLocaleString();}
		if(!c||c.sig!==sig){
			var cols=[[head,20]];
			if(dcol)cols.push(['dscp',10]);
			cols.push(['',34],[_('packets'),13,1]);
			if(bcol)cols.push([_('bytes'),13,1]);
			cols.push([_('share'),9,1]);
			c=box.qosChart={sig:sig,rows:[]};
			var trs=rows.map(function(){
				var o={name:td(0,head),dscp:dcol?td(0,'dscp'):null,fill:E('div'),pkt:td(1,_('packets')),
					bytes:bcol?td(1,_('bytes')):null,share:td(1,_('share'))};
				o.tr=E('tr',{'class':'tr'},[o.name,o.dscp||'',
					E('td',{'class':'td'},E('div',{'class':'cbi-progressbar'},o.fill)),
					o.pkt,o.bytes||'',o.share]);
				c.rows.push(o);
				return o.tr;
			});
			c.tot={pkt:td(1,_('packets')),bytes:bcol?td(1,_('bytes')):null};
			trs.push(E('tr',{'class':'tr qt'},[E('td',{'class':'td left'},_('total')),dcol?E('td',{'class':'td'}):'',E('td',{'class':'td'}),
				c.tot.pkt,c.tot.bytes||'',E('td',{'class':'td qn'},'100%')]));
			dom.content(box,E('div',{'class':'qbox'},[colHead(cols),colTable(cols,trs)]));
		}
		rows.forEach(function(r,i){
			var o=c.rows[i],share=total?(r.v/total)*100:0,
				len=max&&r.v?Math.max(Math.pow(r.v/max,BAR_EXP)*100,1):0;
			set(o.name,r.name);
			if(o.name.title!==r.name)o.name.title=r.name;
			set(o.dscp,r.mark||'');
			set(o.pkt,num(r.pk));
			if(o.bytes)set(o.bytes,'%1024.2mB'.format(r.bytes||0));
			set(o.share,fmtShare(share));
			o.fill.style.width=len.toFixed(2)+'%';
			o.fill.style.background=r.color;
		});
		set(c.tot.pkt,num(rows.pk));
		if(c.tot.bytes)set(c.tot.bytes,'%1024.2mB'.format(rows.bytes));
	},

	// Traffic by Class under one CAKE mode: a row per tin with its total, highest
	// priority first, and under it a row per class, busiest first, its bar against
	// the busiest class's. Tins and classes without traffic are left out. One
	// auto-layout table, so the names and figures keep their width and the bars
	// take the rest. Rebuilt only when the mode, the tins, the classes, their marks or
	// order or the unit change; otherwise figures and widths are set in place.
	drawGroups:function(box,rows,mode){
		var grp=[],by={},max=0,c=box.qosChart,sig,n=TIN_COLORS[mode].length,b=rows.unit==='bytes';
		function set(el,v){if(el.textContent!==v)el.textContent=v;}
		function fig(v){return b?'%1024.2mB'.format(v):Number(v).toLocaleString();}
		function pct(v){return fmtShare(rows.total?v/rows.total*100:0);}
		function names(l){return l.map(function(r){return r.name+' '+r.mark;}).join();}
		if(!rows.length){box.qosChart=null;dom.content(box,emP(_('No per-class counters.')));return;}
		rows.forEach(function(r){
			var g=by[r.tin];
			if(!r.v)return;
			if(!g)grp.push(g=by[r.tin]={tin:r.tin,rows:[],v:0});
			g.rows.push(r);
			g.v+=r.v;
			if(r.v>max)max=r.v;
		});
		if(!grp.length){box.qosChart=null;dom.content(box,emP(_('No class traffic yet.')));return;}
		grp.forEach(function(g){
			g.rows.sort(function(x,y){return y.v-x.v||y.rk-x.rk||(x.name<y.name?-1:1);});
		});
		sig=['tin',mode,rows.unit].concat(grp.map(function(g){return g.tin+':'+names(g.rows);})).join('\n');
		if(!c||c.sig!==sig){
			var trs=[E('tr',{'class':'tr table-titles'},[E('th',{'class':'th left'},_('tin / class')),E('th',{'class':'th qos-bar'}),
				E('th',{'class':'th qn'},unitLabel(rows.unit)),E('th',{'class':'th qn'},_('share'))])];
			c=box.qosChart={sig:sig,grp:[]};
			grp.forEach(function(g){
				var o={val:E('td',{'class':'td qn'}),share:E('td',{'class':'td qn'}),cls:[]};
				c.grp.push(o);
				trs.push(E('tr',{'class':'tr qos-grp'},[E('td',{'class':'td left'},[E('span',{'class':'qos-sw','style':'background:'+g.rows[0].color}),g.tin<0?'-':tinName(n,g.tin)]),
					E('td',{'class':'td qos-bar'}),o.val,o.share]));
				g.rows.forEach(function(r){
					var k={bar:E('div',{'style':'background:'+r.color}),val:E('td',{'class':'td qn'}),share:E('td',{'class':'td qn'})};
					o.cls.push(k);
					trs.push(E('tr',{'class':'tr qos-in'},[E('td',{'class':'td left'},[E('code',{},[r.name]),E('span',{'class':'qos-mk'},[' '+(r.mark||'')])]),
						E('td',{'class':'td qos-bar'},E('div',{'class':'cbi-progressbar'},k.bar)),k.val,k.share]));
				});
			});
			c.tot=E('td',{'class':'td qn'});
			trs.push(E('tr',{'class':'tr qt'},[E('td',{'class':'td left'},_('total')),E('td',{'class':'td qos-bar'}),c.tot,E('td',{'class':'td qn'},'100%')]));
			dom.content(box,E('div',{'class':'qbox'},E('table',{'class':'table qos-cls'},trs)));
		}
		grp.forEach(function(g,i){
			var o=c.grp[i];
			set(o.val,fig(g.v));
			set(o.share,pct(g.v));
			g.rows.forEach(function(r,j){
				o.cls[j].bar.style.width=Math.max(r.v/max*100,1).toFixed(2)+'%';
				set(o.cls[j].val,fig(r.v));
				set(o.cls[j].share,pct(r.v));
			});
		});
		set(c.tot,fig(rows.total));
	},

	// One CAKE mode groups the classes by tin; with none or several, a bar per class.
	drawBars:function(){
		var st=this._cnStats,box=$('qos-cn-bars'),m=this.cakeModes(),mode=m.length===1?m[0]:null,rows;
		if(!box)return;
		var ds=$('qos-cn-dscp'),dss=$('qos-cn-dscp-sect'),dt=st&&st.dscp,note=$('qos-cn-note');
		if(st){
			rows=this.classTotals(st,mode);
			if(MODES.indexOf(mode)>=0)this.drawGroups(box,rows,mode);
			else this.drawChart(box,rows,_('No per-class counters.'),_('class'));
		}
		else{box.qosChart=null;dom.content(box,'');}
		// 1501e09 (24.10, 25.12) counts packets only per class, so with Bytes picked
		// the bars stay in packets and the note says why.
		if(note)note.style.display=rows&&rows.length&&rows.unit!=='bytes'&&!this.cnPk?'':'none';
		// 1501e09 (24.10, 25.12) has no dscp table, so the section stays hidden there.
		if(dss)dss.style.display=dt?'':'none';
		if(ds){if(dt)this.drawChart(ds,this.dscpTotals(dt,mode),_('No DSCP traffic yet.'),'dscp');else{ds.qosChart=null;dom.content(ds,'');}}
	},

	// CAKE's own per-tin counters, per qdisc since it was created, so they need
	// not add up to the class totals, which count what the classifier matched in
	// both directions. A fork that fails keeps the last donuts rather than
	// collapsing the section.
	fillTins:function(running,r){
		var sect=$('qos-cn-tin-sect'),box=$('qos-cn-tins');
		if(!sect||!box)return;
		sect.style.display=running?'':'none';
		if(!running)return;
		if(!this.readonly&&!r&&this._tinOk)return;
		this._tins=this.readonly?[]:this.cakeTins(r&&r.stdout);
		this._tinOk=this._tins.length>0;
		if(!this._tinOk){
			box.qosGroups=null;
			dom.content(box,emP(this.readonly?_('Requires write access.'):
				r&&/^qdisc cake_mq /m.test(r.stdout)?_('cake_mq keeps its tin counters per queue and qosify-status prints only the total.'):
				r&&r.stdout?_('No CAKE tin statistics.'):_('No output.')));
			return;
		}
		this.drawTins();
	},

	// A box per direction and mode: a donut of the measure by tin with the total
	// inside, beside a table of the measure, share and drops under tc's names, and
	// marks as the row tooltip. A direction running two modes names each one.
	// Rebuilt only when the boxes or tins change; otherwise arcs, cells and the
	// unit heading are set in place.
	drawTins:function(){
		var box=$('qos-cn-tins'),t=this._tins,self=this,sig;
		if(!box||!t||!t.length)return;
		sig=t.map(function(rows){self.measure(rows);return rows.dir+' '+rows.mode+' '+rows.map(function(r){return r.name;}).join();}).join('\n');
		if(box.qosGroups!==sig){
			box.qosGroups=sig;
			dom.content(box,E('div',{'class':'qos-tins'},t.map(function(rows){
				return self.tinBox(rows,t.filter(function(x){return x.dir===rows.dir;}).length>1);})));
		}
		t.forEach(function(rows,i){self.tinValues(box.firstChild.childNodes[i].qosTin,rows);});
	},
	tinBox:function(rows,named){
		var svg=svgE('svg',{'viewBox':'0 0 120 120','aria-hidden':'true'}),
			o={arcs:[],cells:[],tot:E('strong'),unit:E('small'),th:E('th',{'class':'th qn'}),tv:E('td',{'class':'td qn'}),td:E('td',{'class':'td qn'})},
			cols=[[_('tin'),34],['',24],[_('share'),16],[_('drops'),20]],trs=[],el;
		svg.appendChild(svgE('circle',{'class':'qos-ring','cx':60,'cy':60,'r':44}));
		rows.forEach(function(r){
			var a=svgE('circle',{'cx':60,'cy':60,'r':44,'transform':'rotate(-90 60 60)'}),
				c={v:E('td',{'class':'td qn'}),s:E('td',{'class':'td qn'}),d:E('td',{'class':'td qn'})};
			a.style.stroke=r.color;
			svg.appendChild(a);
			o.arcs.push(a);
			c.tr=E('tr',{'class':'tr'},[E('td',{'class':'td left'},[E('span',{'class':'qos-sw','style':'background:'+r.color}),r.name]),c.v,c.s,c.d]);
			o.cells.push(c);
			trs.push(c.tr);
		});
		trs.push(E('tr',{'class':'tr qt'},[E('td',{'class':'td left'},_('total')),o.tv,E('td',{'class':'td qn'},'100%'),o.td]));
		el=E('div',{'class':'qbox'},[
			E('div',{'class':'qhead qos-tin-head'},[E('div',{},[rows.dir==='egress'?_('Upload (egress)'):_('Download (ingress)'),named?' · '+rows.mode:'']),
				colTable(cols,E('tr',{'class':'tr table-titles'},[E('th',{'class':'th left'},_('tin')),o.th,E('th',{'class':'th qn'},_('share')),E('th',{'class':'th qn'},_('drops'))]))]),
			E('div',{'class':'qos-tin-body'},[E('div',{'class':'qos-donut'},[svg,E('div',{},[o.tot,o.unit])]),colTable(cols,trs)])]);
		el.qosTin=o;
		return el;
	},
	// Arcs run clockwise from the top in row order, 2 units apart when more than
	// one tin has traffic; a tin with any keeps a visible sliver.
	tinValues:function(o,rows){
		var C=2*Math.PI*44,tot=rows.total,acc=0,gap=rows.filter(function(r){return r.v>0;}).length>1?2:0;
		function set(el,v){if(el.textContent!==v)el.textContent=v;}
		function num(n){return Number(n||0).toLocaleString();}
		function fig(v){return rows.unit==='bytes'?'%1024.2mB'.format(v):num(v);}
		rows.forEach(function(r,i){
			var f=tot?r.v/tot:0,len=f?Math.max(f*C-gap,1.5):0,c=o.cells[i],tip=r.marks!=null?'marks %d'.format(r.marks):'';
			o.arcs[i].setAttribute('stroke-dasharray',len.toFixed(2)+' '+(C-len).toFixed(2));
			o.arcs[i].setAttribute('stroke-dashoffset',(-acc).toFixed(2));
			acc+=f*C;
			set(c.v,fig(r.v));
			set(c.s,fmtShare(f*100));
			set(c.d,r.drops!=null?num(r.drops):'-');
			if(c.tr.title!==tip)c.tr.title=tip;
		});
		set(o.tot,fig(tot));
		set(o.unit,unitLabel(rows.unit));
		set(o.th,unitLabel(rows.unit));
		set(o.tv,fig(tot));
		set(o.td,rows.some(function(r){return r.drops!=null;})?num(rows.reduce(function(t,r){return t+(r.drops||0);},0)):'-');
	},

	// Nothing here survives the daemon: get_stats counts since the config was last
	// applied (DSCP and DNS: since the start) and the tin figures come from qdiscs a
	// stop removes. So a stopped qosify clears
	// the charts and drops every box but the notice, as the Status tab does, rather
	// than leaving the last poll's numbers on screen looking live. _cnDns is reset
	// with it, or DNS Entries would keep a stale listing until stats return.
	fillCounters:function(ctx){
		var msg=$('qos-cn-msg'),info=$('qos-cn-info'),
			nodes=ctx.running&&ctx.stats?this.infoNodes(ctx.stats):null;
		if($('qos-btn-cnreset'))$('qos-btn-cnreset').disabled=this.readonly||!ctx.running||!ctx.stats;
		if(!ctx.running){
			this._cnDns=false;
			if(info)dom.content(info,'');
			this.drawBars();
			if(msg)dom.content(msg,E('div',{'class':'alert-message warning'},ctx.running==null?
				_('rpcd is not answering for qosify, so the service state is unknown.'):
				_('qosify is not running. Start from the Overview tab.')));
			return;
		}
		if(msg)dom.content(msg,ctx.stats?'':emP(_('get_stats did not answer.')));
		this.drawBars();
		if(info)dom.content(info,nodes||'');
	},

	// Rebuilt only when the listing's shape or order changes; otherwise only the
	// figures, bars and footer are rewritten. The dump is kept for a new measure.
	fillMap:function(r,dns,running){
		var box=$('qos-cn-map'),lg=$('qos-cn-map-sect-title'),sc=$('qos-cn-map-sect');
		// A dump that did not answer while qosify runs keeps the table on screen
		// instead of replacing it with "No DNS entries.".
		if(r==null&&running&&this._mapSig&&this._mapDump)return;
		this._mapDump=r;
		if(sc)sc.style.display=this._cnDns?'':'none';
		if(!box||!this._cnDns)return;
		var e=(r&&r.entries)||[],rows=this.mapRows(e,dns),sig,t;
		if(!rows.length){
			this._mapSig=this._mapCells=null;
			if(lg)lg.textContent=_('DNS Entries');
			t=!r?_('dump did not answer.'):dumpFits(this.ruleFiles)?_('No DNS entries.'):_('No DNS traffic yet.');
			if(box.textContent!==t)dom.content(box,emP(t));
			return;
		}
		sig=this.mapSig(rows);
		if(sig!==this._mapSig){
			t=$('qos-cn-map-box');
			t=t?t.scrollTop:0;
			this._mapSig=sig;
			dom.content(box,this.mapNodes(rows));
			$('qos-cn-map-box').scrollTop=t;
		}
		this.mapValues(rows,dns);
	},


	// load=true is the page-load subset: only what silently stops qosify using
	// the config or the rules file.
	lintAll:function(load){
		var out=[],all=uci.sections('qosify');
		function walk(type,dev){
			uci.sections('qosify',type,function(s){
				if(uciBool(s.disabled,false))return;
				ifLint(s,dev).forEach(function(t){out.push(s['.name']+': '+t);});
			});
		}
		if(!load){walk('interface',false);walk('device',true);}
		cfgLint(all).forEach(function(x){if(!load||x.hard||x.load)out.push(x.t);});
		if(!load&&MQ_MULTI===false){var qs=ifSect(),qw=(qs&&uci.get('qosify',qs.id))||{};
			if(numBool(qw.multiqueue,false))out.push(_('%s: multiqueue is set, but %s has one queue, so qosify uses plain cake').format(qs.id,MQ_DEV));}
		return out;
	},

	// Runs on every poll tick and twice per open, so only the summary table is
	// rebuilt: replacing the <pre> would throw away the scroll position while it
	// is being read. ctx.qstatus null means the fork has not returned yet, '' means
	// it returned nothing -- the two used to look the same on screen.
	fillStatus:function(body,ctx){
		var pre=body.querySelector('#qos-st-pre'),msg=body.querySelector('#qos-st-msg');
		if(!pre||!msg)return;
		var note=function(t){dom.content(msg,emP(t));};
		if(!ctx.running){
			pre.style.display='none';
			dom.content(msg,E('div',{'class':'alert-message warning'},ctx.running==null?
				_('rpcd is not answering for qosify, so the service state is unknown.'):
				_('qosify is not running. Start from the Overview tab.')));
			return;
		}
		pre.style.display=ctx.qstatus?'':'none';
		if(ctx.qstatus){
			if(pre.textContent!==ctx.qstatus)pre.textContent=ctx.qstatus;
			dom.content(msg,'');
		}
		else if(this.readonly)note(_('The detailed tc output needs write access to this page.'));
		else if(ctx.qstatus==null)note(_('Reading tc output...'));
		else note(_('qosify-status returned no output.'));
	},

	// === Actions ===

	mapReload:function(){
		var self=this;
		self.lock();
		busyModal(_('Working'),[E('p',{},_('Re-reading the mapping files...'))]);
		return callQosifyReload().then(function(){
			notify(_('Mapping files reloaded.'),'info');
			return self.refreshOverview();
		}).catch(function(e){
			notify(_('Reload failed: %s').format(e),'danger');
		}).finally(function(){
			busyDone();
			self.unlock();
		});
	},

	// check_devices arms a 10 ms uloop timer and returns before the pass runs, so
	// wait for it before reading the state back.
	checkDevices:function(){
		var self=this;
		self.lock();
		busyModal(_('Working'),[E('p',{},_('Re-checking devices...'))]);
		return callQosifyCheckDevices().then(function(){
			return new Promise(function(r){setTimeout(r,800);});
		}).then(function(){
			notify(_('Device check done.'),'info');
			return self.refreshOverview();
		}).catch(function(e){
			notify(_('Device check failed: %s').format(e),'danger');
		}).finally(function(){
			busyDone();
			self.unlock();
		});
	},

	svcAction:function(action){
		var self=this;
		self.lock();
		busyModal(_('Working'),[E('p',{},_('Sending %s to qosify...').format(action))]);
		var p=callRcInit('qosify',action);
		if(action==='start'||action==='restart')
			p=p.then(function(){return self.waitForRunning(4000);}).then(function(up){
				if(up==null)throw new Error(_('rpcd is not answering for qosify, so the service state is unknown.'));
				if(!up)throw new Error(_('qosify did not come up — check the system log'));
				return self.pushConfig();
			});
		if(action==='stop')
			// procd kills a hung qosify after 5 s, and only then can cleanup run.
			p=p.then(function(){return self.waitForStopped(7000);}).then(function(down){
				if(down==null)throw new Error(_('rpcd is not answering for qosify, so the service state is unknown.'));
				if(!down)throw new Error(_('qosify is still running — leaving the qdiscs alone'));
				return fs.exec('/usr/share/qosify-luci/cleanup',[]).then(function(r){
					if(r&&r.code)notify(_('Cleanup exited with code %d').format(r.code),'warning');
				});
			});
		return p.then(function(){
			return new Promise(function(r){setTimeout(r,800);});
		}).then(function(){
			return self.refreshOverview();
		}).catch(function(e){
			notify(_('Service action failed: %s').format(e),'danger');
		}).finally(function(){
			busyDone();
			self.unlock();
		});
	},

	saveQuick:function(){
		var self=this;
		if(self._qs.blank){
			notify(_('%s could not be loaded, so quick settings cannot be saved over it. Fix it on the Config tab or reload the page.').format(UCI_PATH),'danger');
			return;
		}
		var get=function(id){var e=$('q-'+id);return e?e.value:'';};
		var chk=function(id){var e=$('q-'+id);return e&&e.checked;};
		var bw=function(s){return trim(s).replace(/\s+/g,'');};
		var bwUp=bw(get('bw_up')),bwDn=bw(get('bw_down'));
		var ovh=get('overhead'),mode=get('mode'),mpu=trim(get('overhead_mpu')),vlan=get('overhead_vlan'),ob=trim(get('ovh_bytes'));
		var iopts=trim(get('ing_opts')),eopts=trim(get('egr_opts')),gopts=trim(get('opts'));
		if(!TCV.test(iopts)||!TCV.test(eopts)||!TCV.test(gopts)||!TCV.test(bwUp)||!TCV.test(bwDn)){
			notify(_('Error: invalid characters in bandwidth or options fields. Use letters, digits, spaces, dots, underscores and hyphens only.'),'danger');
			return;
		}
		if(bwUp&&!RATE.test(bwUp))notify(_('bandwidth_up does not look like a tc rate (100mbit, 12MBps; leave empty for unlimited) — passing it through anyway'),'warning');
		if(bwDn&&!RATE.test(bwDn))notify(_('bandwidth_down does not look like a tc rate (100mbit, 12MBps; leave empty for unlimited) — passing it through anyway'),'warning');
		if(mpu&&!byteOk(mpu,0)){notify(_('Error: overhead_mpu must be a whole number of bytes from 0 to 256'),'danger');return;}
		if(ovh==='manual'&&ob&&!byteOk(ob,-64)){notify(_('Error: overhead must be a whole number of bytes from -64 to 256'),'danger');return;}
		var en=chk('enabled'),sn=self._qs.sn||{type:'interface',name:'wan',idx:0};
		if(en&&!self._qs.bw&&(!bwUp||!bwDn))notify(_('Note: bandwidth not set — CAKE will run unlimited on that direction.'),'warning');

		// null = remove the option, so clearing a field actually clears it
		var kv={
			disabled:en?'0':'1',
			bandwidth_up:bwUp||null,
			bandwidth_down:bwDn||null,
			overhead_type:ovh||null,
			mode:mode||null,
			ingress:chk('ingress')?'1':'0',
			egress:chk('egress')?'1':'0',
			nat:chk('nat')?'1':'0',
			host_isolate:chk('host_isolate')?'1':'0',
			autorate_ingress:chk('autorate')?'1':'0',
			ingress_options:iopts||null,
			egress_options:eopts||null,
			options:gopts||null
		};
		// overhead and overhead_encap are dropped unless manual, as qosify ignores them.
		kv.overhead=(ovh==='manual'&&ob)?ob:null;
		kv.overhead_encap=(ovh==='manual'&&get('overhead_encap'))?get('overhead_encap'):null;
		kv.overhead_mpu=mpu||null;
		kv.overhead_vlan=vlan&&vlan!=='0'?vlan:null;
		// Hidden on a qosify.init without multiqueue, where it is left as it is.
		if($('q-multiqueue'))kv.multiqueue=chk('multiqueue')?'1':'0';
		var nmEl=$('q-name');
		if(nmEl){
			var nm=trim(nmEl.value);
			if(nm&&!/^[\w.@:-]+$/.test(nm)){notify(_('Error: name must be a device or interface name'),'danger');return;}
			if(nm.length>NAME_MAX){notify(_('Error: qosify drops a name longer than %d characters').format(NAME_MAX),'danger');return;}
			kv.name=nm||null;
		}

		// Shown before the check as well, so the form cannot be edited or saved twice meanwhile.
		busyModal(_('Saving'),[E('p',{},_('Saving settings and applying...'))]);
		return self.confirmFresh(self._qs,UCI_PATH,
			_('%s has changed since this page was loaded. Saving now sets every quick setting back to what the form shows.').format(UCI_PATH)).then(function(go){
			if(!go)return busyDone();
			return self.writeQuick(sn,kv);
		});
	},

	writeQuick:function(sn,kv){
		var self=this;
		self.lock();
		busyModal(_('Saving'),[E('p',{},_('Saving settings and applying...'))]);
		var written=false;
		return Promise.all([
			readConfigText('qosify'),listConfigs().then(function(r){return r.config;}).catch(function(){return null;})
		]).then(function(r){
			var txt=r[0]||'',st=r[1];
			if(!trim(txt)&&st&&st.size>0)
				throw new Error(_('%s came back empty although it is %d bytes on disk — refusing to overwrite it').format(UCI_PATH,st.size));
			var next=setOpts(txt,sn.type,sn.name,sn.idx,kv),big=sizeError(next);
			if(big)throw new Error(big);
			return restoreConfig('qosify',next);
		}).then(function(){
			written=true;
			return callUciRevert('qosify');
		}).then(function(){
			return reloadUci();
		}).then(function(){
			return self.applyService();
		}).then(function(){
			return self.checkShapingForSave(_('Settings saved'),sn,kv);
		}).then(function(msg){
			notify(msg.text,msg.kind);
			// After the refresh, which looks up the queues of the device now configured.
			return self.refreshAll('qs').then(function(){
				self.lintAll().forEach(function(t){notify(t,'warning');});
			}).finally(busyDone);
		}).catch(function(e){
			busyDone();
			if(written){
				notify(_('%s was saved, but qosify could not apply it: %s').format(UCI_PATH,e),'danger');
				return self.refreshAll('qs');
			}
			notify(_('Save failed: %s').format(e),'danger');
		}).finally(function(){self.unlock();});
	},

	confirmFresh:function(el,path,text){
		return listConfigs().then(function(r){return r.config;}).then(function(st){
			// A failed read leaves the editor empty although the file is not; saving would replace it.
			if(st&&st.size>0&&!(el.dataset.orig||'').length){
				notify(_('%s came back empty although it is %d bytes on disk — refusing to overwrite it').format(path,st.size),'danger');
				return false;
			}
			if(!fileMoved(el,st))return true;
			return confirmDialog(_('File changed on disk'),
				text||_('%s has changed since this editor was loaded. Saving now discards those changes.').format(path),
				_('Overwrite'),true);
		},function(e){
			// LuCI has already opened its login prompt.
			if(e&&e.name==='SessionError')return false;
			return confirmDialog(_('File not checked'),_('%s could not be checked for changes: %s').format(path,e),_('Overwrite'),true);
		});
	},

	saveConfig:function(){
		var self=this;
		var ta=$('qos-config-ta');
		if(!ta)return;
		var data=ta.value.replace(/\r\n/g,'\n');
		if(data.length===0)return self.clearConfig(ta);
		if(!HAS_CFG.test(data)){
			notify(_('Error: No valid config stanzas found.'),'danger');return;
		}
		var hard=cfgLint(cfgOpts(data)).filter(function(x){return x.hard;});
		if(hard.length){hard.forEach(function(x){notify(_('Error: %s').format(x.t),'danger');});return;}
		// confirmFresh() asks the router first, so a double click gets here twice.
		if(self._saving)return;
		self._saving=true;
		return self.confirmFresh(ta,UCI_PATH).then(function(go){
			if(!go)return null;
			return self.writeConfig(ta,data);
		}).finally(function(){self._saving=false;});
	},

	// Truncating the file gets the file-changed check every other write gets, plus
	// one of its own: when gatherCtx()'s read fails the editor is left empty but
	// still carries the size and mtime it found on disk, so fileMoved() sees
	// nothing wrong and confirmFresh() would wave a wipe through. dataset.orig is
	// what separates "the user emptied it" from "it never loaded".
	clearConfig:function(ta){
		var self=this;
		return listConfigs().then(function(r){return r.config;}).catch(function(){return null;}).then(function(st){
			if(st&&st.size>0&&!(ta.dataset.orig||'').length){
				notify(_('%s is %d bytes on disk but was never loaded into the editor — refusing to truncate it. Reload the page first.').format(UCI_PATH,st.size),'danger');
				return null;
			}
			return self.confirmFresh(ta,UCI_PATH).then(function(go){
				if(!go)return null;
				return confirmDialog(_('Clear configuration'),
					_('An empty %s stops all shaping. Continue?').format(UCI_PATH),_('Write empty file'),true);
			}).then(function(go){
				if(!go)return null;
				var stopped=false,written=false;
				self.lock();
				busyModal(_('Saving'),[E('p',{},_('Stopping qosify and clearing the config...'))]);
				// The file is emptied last: cleanup reads the device list from it.
				return callRcInit('qosify','stop').then(function(){
					return self.waitForStopped(7000);
				}).then(function(down){
					// cleanup deletes the root and clsact qdiscs and the ifb devices, so
					// it only runs once the daemon is confirmed down -- the same guard
					// svcAction() applies to a plain stop.
					stopped=down;
					if(down==null){notify(_('rpcd is not answering for qosify, so the service state is unknown.'),'warning');return null;}
					if(!down){notify(_('qosify is still running — leaving the qdiscs alone'),'warning');return null;}
					return L.resolveDefault(fs.exec('/usr/share/qosify-luci/cleanup',[]),null);
				}).then(function(){
					return restoreConfig('qosify','');
				}).then(function(){
					written=true;
					ta.dataset.orig='';
					return callUciRevert('qosify');
				}).then(function(){
					return reloadUci();
				}).then(function(){
					notify(stopped?_('Config cleared, qosify stopped.'):_('Config cleared.'),'info');
					return self.refreshAll('cfg').finally(busyDone);
				}).catch(function(e){
					busyDone();
					if(written){
						notify(_('%s was cleared, but the page could not be refreshed: %s').format(UCI_PATH,e),'warning');
						return self.refreshAll('cfg');
					}
					notify((stopped?_('qosify was stopped, but the config was not cleared: %s'):_('Save failed: %s')).format(e),'danger');
					return self.refreshOverview();
				}).finally(function(){self.unlock();});
			});
		});
	},

	writeConfig:function(ta,data){
		var self=this,big=sizeError(data);
		if(big){notify(_('Error: %s').format(big),'danger');return null;}
		self.lock();
		busyModal(_('Saving'),[E('p',{},_('Writing config and reloading qosify...'))]);
		var written=false;
		// The write goes first: uci revert fails while the file is missing or broken.
		return restoreConfig('qosify',data).then(function(){
			written=true;
			return callUciRevert('qosify');
		}).then(function(){
			return reloadUci();
		}).then(function(){
			return self.applyService();
		}).then(function(){
			return self.checkShapingForSave(_('Config saved'));
		}).then(function(msg){
			ta.dataset.orig=data;
			notify(msg.text,msg.kind);
			// After the refresh, which looks up the queues of the device now configured.
			return self.refreshAll('cfg').then(function(){
				self.lintAll().forEach(function(t){notify(t,'warning');});
			}).finally(busyDone);
		}).catch(function(e){
			busyDone();
			if(written){
				ta.dataset.orig=data;
				notify(_('%s was saved, but qosify could not apply it: %s').format(UCI_PATH,e),'danger');
				return self.refreshAll('cfg');
			}
			notify(_('Save failed: %s').format(e),'danger');
		}).finally(function(){self.unlock();});
	},

	// true shaping, false not shaping, null the status call did not answer. The
	// qosify object goes with the daemon, so an unanswered call is only unknown
	// while qosify runs; a stopped qosify is plainly not shaping. A retry costs one
	// ubus call, so an unanswered one is retried like an idle reply.
	waitForShaping:function(tries,sn,w){
		var self=this;
		return callQosifyStatus().catch(function(){
			return callServiceList('qosify').then(function(r){return isRunning(r)?null:{};},function(){return null;});
		}).then(function(st){
			var a=sectActive(st,sn,w);
			if(a||tries<=1)return a;
			return new Promise(function(res){setTimeout(res,700);}).then(function(){return self.waitForShaping(tries-1,sn,w);});
		});
	},

	// With the section and options just saved the answer is for that section alone.
	checkShapingForSave:function(prefix,one,kv){
		var sn=one||ifSect(),w=kv||(sn&&uci.get('qosify',sn.id))||{};
		if(uciBool(w.disabled,false))return Promise.resolve({text:_('%s, applied (QoS disabled).').format(prefix),kind:'info'});
		return this.waitForShaping(3,one,w).then(function(active){
			if(active)return {text:_('%s, applied.').format(prefix),kind:'info'};
			// An unanswered status call is not a report of idle qdiscs: saying "not
			// shaping" there turns a stale ACL into a false negative on a box that is.
			if(active==null)return {text:_('%s, applied — qosify did not answer on ubus, so shaping could not be checked.').format(prefix),kind:'warning'};
			return {text:_('Warning: %s but qosify is not shaping traffic — check the Status tab.').format(prefix),kind:'warning'};
		});
	},

	ruleOptions:function(){
		return this.ruleFiles?this.ruleFiles.files.map(function(file){
			return E('option',{'value':file.name},[file.name]);
		}):[];
	},

	refreshRuleFiles:function(){
		var self=this;
		return listConfigs().then(fillRuleCounts).then(function(index){return self.updateRuleFiles(index);},
			function(){return self.updateRuleFiles(null);});
	},

	updateRuleFiles:function(index){
		var self=this,controls=self.ruleControls;
		// The config row of the table shows the sections uci loaded, so they count too.
		var signature=JSON.stringify([index,cfgCount()]);
		if(signature===self.ruleFileSignature){
			self.renderRuleEditor(false);
			return Promise.resolve();
		}
		self.ruleFileSignature=signature;
		self.ruleFiles=index;
		var names=index?index.files.map(function(f){return f.name;}):[];
		var previous=self.ruleName;
		// A failed list keeps the file: the editor is read-only until the list is back.
		if(index&&names.indexOf(previous)<0){
			// Open on the active rule set; with several loaded, the first of them.
			var act=activeRuleNames(index);
			self.ruleName=act&&act.length?act[0]:names.indexOf(DEFAULT_RULES)>=0?DEFAULT_RULES:(names[0]||'');
		}
		if(controls){
			dom.content(controls.select,self.ruleOptions());
			controls.select.value=self.ruleName;
			controls.select.disabled=!names.length;
		}
		var files=$('qos-ad-files');
		if(files){dom.content(files,self.fileTable(index));self.stagedUi();}
		// A replaced file loses its draft, so the editor reads it again.
		if(self.ruleName&&(self.ruleName!==previous||!self.ruleDrafts.has(self.ruleName)))return self.loadRule(self.ruleName);
		self.renderRuleEditor(self.ruleName!==previous);
		return Promise.resolve();
	},

	selectRule:function(name){
		if(!this.ruleFiles||!this.ruleFiles.files.some(function(f){return f.name===name;}))return;
		this.ruleName=name;
		return this.loadRule(name);
	},

	loadRule:function(name){
		var self=this,state=self.ruleDrafts.get(name);
		if(!state){
			state={text:'',original:'',base:null};
			self.ruleDrafts.set(name,state);
		}
		if(state.saving){self.renderRuleEditor(true);return Promise.resolve();}
		var request={};
		state.loading=request;
		self.renderRuleEditor(self.ruleName===name);
		return readConfig(name).then(function(file){
			var text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(configBytes(file.data)).replace(/\r\n?/g,'\n');
			if(state.loading!==request)return;
			if(state.text===state.original||state.text===text){
				state.text=state.original=text;
				state.base=file.data;
				state.size=file.size;
				state.mtime=file.mtime;
			}
			state.failed=false;
		}).catch(function(){
			if(state.loading===request)state.failed=true;
		}).finally(function(){
			if(state.loading!==request)return;
			state.loading=null;
			if(self.ruleName===name)self.renderRuleEditor(true);
		});
	},

	renderRuleEditor:function(replaceText){
		var controls=this.ruleControls;
		if(!controls)return;
		var name=this.ruleName,state=this.ruleDrafts.get(name),notes=[];
		if(replaceText)controls.text.value=state?state.text:'';
		var editable=this.editableRule();
		controls.text.readOnly=!editable;
		// Save, Clear and Quick Add share the editor's read/error state.
		controls.buttons.forEach(function(button){button.disabled=!editable;});
		if(this.savingRule)controls.buttons[1].disabled=true;
		if(!this.ruleFiles)notes.push(sdesc(_('The rules file list could not be read.')));
		else if(!name)notes.push(sdesc(_('No rules files found in /etc/qosify.')));
		else{
			if(state&&state.loading)notes.push(sdesc(_('Reading %s…').format(name)));
			if(state&&state.failed){
				var self=this;
				notes.push(E('p',{},[
					_('%s could not be read. Editing is disabled.').format(name),' ',
					E('button',{'class':'cbi-button','data-ro-ok':'1','click':function(){return self.loadRule(name);}},_('Retry'))
				]));
			}
			var file=this.ruleFiles.files.find(function(f){return f.name===name;});
			if(file&&file.loaded===false)
				notes.push(sdesc(_('%s is not the active rule set, so qosify skips it. Save & Apply with the box ticked to switch to it.').format(name)));
			if(state&&state.text!==state.original)notes.push(sdesc(_('Unsaved draft for %s.').format(name)));
		}
		// Written only when it changes: the box is a live region, and Retry keeps its focus.
		var sig=name+'\n'+notes.map(function(n){return n.textContent;}).join('\n');
		if(controls.infoSig!==sig){
			controls.infoSig=sig;
			dom.content(controls.info,notes);
		}
	},

	editableRule:function(){
		var state=this.ruleDrafts.get(this.ruleName);
		return !this.readonly&&this.ruleFiles&&state&&state.base!=null&&!state.failed&&!state.loading&&!state.saving?state:null;
	},

	updateRuleDraft:function(text){
		var state=this.editableRule();
		if(!state)return;
		state.text=text;
		this.renderRuleEditor(false);
	},

	saveRules:async function(){
		var name=this.ruleName,state=this.editableRule();
		if(!state||this.savingRule)return;
		var data=state.text,err=validateRules(data);
		if(err){notify(_('Error: %s').format(err),'danger');return;}
		var warnings=ruleWarn(data,this.getClasses().map(function(c){return c.name;}));
		var path=RULES_DIR+name,written=false;
		var makeActive=!!(this.ruleControls&&this.ruleControls.active&&this.ruleControls.active.checked);
		if(makeActive&&!rulePattern(name)){
			notify(_('%s cannot be made the active rule set: use only letters, digits, space and . _ + - in the file name.').format(name),'danger');
			return;
		}
		this.savingRule=state.saving=true;
		this.renderRuleEditor(false);
		this.lock();
		try{
			var onDisk;
			try{onDisk=await readConfig(name);}
			catch(e){state.failed=true;throw e;}
			if(onDisk.data!==state.base){
				var overwrite=await confirmDialog(_('File changed on disk'),
					_('%s has changed since this editor was loaded. Saving now discards those changes.').format(path),
					_('Overwrite'),true);
				if(!overwrite)return;
			}
			busyModal(_('Saving'),[E('p',{},_('Writing rules and reloading qosify...'))]);
			var encoded=configData(data);
			var result=await callFileWrite(name,encoded,onDisk.stamp);
			if(result&&result.conflict)
				throw new Error(_('%s changed again on disk. Review the file and try saving again.').format(path));
			if(!result||!result.saved)throw new Error(_('Could not write %s.').format(path));
			state.base=encoded;
			state.original=data;
			state.size=configBytes(encoded).length;
			written=true;
			if(makeActive)await this.activateRules(name);
			var act=makeActive?null:activeRuleNames(await listConfigs().catch(function(){return null;}));
			if(act&&act.indexOf(name)<0)notify(_('%s saved. It is not the active rule set, so qosify was not reloaded.').format(path),'info');
			else{
				await this.applyService();
				var msg=await this.checkShapingForSave(_('Rules in %s saved').format(name));
				notify(msg.text,msg.kind);
			}
			warnings.forEach(function(t){notify(t,'warning');});
		}
		catch(e){
			notify(written?_('%s was saved, but qosify could not apply it: %s').format(path,e):
				_('Could not save %s: %s').format(path,e),'danger');
		}
		finally{
			busyDone();
			state.saving=this.savingRule=false;
			this.unlock();
			this.renderRuleEditor(false);
			if(written)await this.refreshOverview();
		}
	},

	// Points `list defaults` in /etc/config/qosify at this one file, so qosify loads
	// only that rule set. Skipped when it already is the only one loaded.
	activateRules:async function(name,force){
		// Read now, as another session can have switched since the last poll. With the
		// list unknown, the config is written.
		var index=force?null:await listConfigs().catch(function(){return null;}),a=activeRuleNames(index);
		if(index&&!index.files.some(function(f){return f.name===name;}))
			throw new Error(_('%s is no longer on the router.').format(RULES_DIR+name));
		if(a&&a.length===1&&a[0]===name)return;
		if(!rulePattern(name))
			throw new Error(_('%s cannot be made the active rule set: use only letters, digits, space and . _ + - in the file name.').format(name));
		var cur=await readConfig('qosify'),old=this._qs&&fileMoved(this._qs,cur);
		var text=setDefaultsList(configText(cur.data),rulePattern(name)),big=sizeError(text);
		if(big)throw new Error(big);
		var next=configData(text);
		var result=await callFileWrite('qosify',next,cur.stamp);
		if(!result||!result.saved)throw new Error(_('Could not update %s.').format(UCI_PATH));
		try{
			await callUciRevert('qosify');
			await reloadUci();
		}
		catch(e){e.written=true;throw e;}
		// The page changed the file itself, so the next config save must not warn about it,
		// unless quick settings still show what was there before a change made elsewhere.
		finally{await this.reloadEditor('qos-config-ta',UCI_PATH,old);}
	},

	clearCfg:function(){
		return confirmDialog(_('Clear editor'),_('Empty the config editor? Nothing is written until you click Save & Apply.'),_('Clear')).then(function(go){
			var ta=$('qos-config-ta');
			if(go&&ta)ta.value='';
		});
	},
	clearRules:function(){
		var self=this,name=self.ruleName,state=self.editableRule();
		if(!state)return;
		return confirmDialog(_('Clear editor'),_('Empty the rules editor? Nothing is written until you click Save & Apply.'),_('Clear')).then(function(go){
			if(!go)return;
			state.text='';
			if(self.ruleName===name)self.renderRuleEditor(true);
		});
	},

	resetDefaults:function(){
		var self=this;
		return confirmDialog(_('Reset to defaults'),
			_('%s and %s are replaced with the templates shipped by the qosify package, and shaping is left disabled. Only %s is loaded afterwards; other rules files stay on disk, not active.').format(UCI_PATH,RULES_PATH,DEFAULT_RULES),
			_('Reset'),true).then(function(go){
			if(!go)return null;
			return self.doReset();
		});
	},

	doReset:function(){
		var self=this;
		self.lock();
		busyModal(_('Resetting'),[E('p',{},_('Restoring defaults...'))]);
		var written=false;
		return Promise.all([
			fs.read('/usr/share/qosify-luci/qosify'),
			fs.read('/usr/share/qosify-luci/00-defaults.conf')
		]).then(function(t){
			// The template lists /etc/qosify/*.conf; a reset loads the default rules only,
			// and any other rules file stays on disk, inactive.
			return restoreConfig('qosify',setDefaultsList(t[0],rulePattern(DEFAULT_RULES))).catch(function(e){
				throw new Error(_('%s was not written: %s').format(UCI_PATH,e));
			}).then(function(){
				return restoreConfig(DEFAULT_RULES,t[1]).catch(function(e){
					throw new Error(_('%s was reset but %s was not written: %s').format(UCI_PATH,RULES_PATH,e));
				});
			});
		}).then(function(){
			written=true;
			return callUciRevert('qosify');
		}).then(function(){
			return reloadUci();
		}).then(function(){
			return self.applyService();
		}).then(function(){
			notify(_('Reset to defaults, applied.'),'info');
			return self.refreshAll().finally(busyDone);
		}).catch(function(e){
			busyDone();
			notify((written?_('Reset to defaults, but qosify could not apply it: %s'):_('Reset failed: %s')).format(e),'danger');
			return self.refreshAll();
		}).finally(function(){self.unlock();});
	},

	// === Quick Add handlers ===

	qarPlaceholder:function(){
		var t=$('qar-type').value;
		var v=$('qar-val');
		var eg=function(x){return _('e.g. %s').format(x);};
		var ph={'tcp:':eg('4500'),'udp:':eg('4500'),'both:':eg('5060-5061'),
			'dns:':eg('*teams*'),'dnsr:':eg('zoom[0-9]+\\.us'),'dns_c:':eg('*cdn*'),'dns_cr:':eg('cdn[0-9]+'),'dns_q:':eg('*video*'),'dns_qr:':eg('video[0-9]+'),
			'ipv4:':eg('1.1.1.1'),'ipv6:':eg('ff01::1')};
		v.placeholder=ph[t]||'';
	},

	qarAdd:function(){
		if(!this.editableRule())return;
		var ty=$('qar-type').value;
		var val=trim($('qar-val').value);
		var cls=$('qar-cls').value;
		var pr=$('qar-prio').checked;
		if(!val){notify(_('Enter a value.'),'danger');return;}
		if(!cls){notify(_('No classes defined. Add classes in the Config tab first.'),'danger');return;}
		var pt=(ty==='tcp:'||ty==='udp:'||ty==='both:');
		if(pt){
			var pp=val.split('-'),pn=[],j,n;
			if(pp.length>2){notify(_('Port must be a number or a range (4500, 5060-5061).'),'danger');return;}
			for(j=0;j<pp.length;j++){
				n=dscpNum(trim(pp[j]));
				if(n===null){notify(_('Port must be a number or a range (4500, 5060-5061).'),'danger');return;}
				if(n<1||n>portMax()){notify(_('Port must be 1-%d.').format(portMax()),'danger');return;}
				pn.push(n);
			}
			val=pp.map(trim).join('-');
			if(pn.length===2&&pn[0]>pn[1]){notify(_('Range start must not exceed end.'),'danger');return;}
		}else if(/[\s#]/.test(val)){notify(_('No spaces or # allowed in patterns or addresses.'),'danger');return;}
		if(ty==='ipv4:'){
			if(!ip4Ok(val)){notify(_('Enter a single IPv4 address (qosify does not accept CIDR).'),'danger');return;}
		}
		// inet_pton(AF_INET6) also takes the IPv4-mapped form, so allow dots here
		if(ty==='ipv6:'&&!ip6Ok(val)){notify(_('Enter a single IPv6 address (qosify does not accept CIDR or a %zone suffix).'),'danger');return;}
		if(/^dns/.test(ty))val=val.toLowerCase();
		var pfx=pr?'+':'';
		var ta=$('qos-rules-ta');if(!ta)return;
		var lines=[];
		if(ty==='both:'){lines.push('tcp:'+val+'\t'+pfx+cls);lines.push('udp:'+val+'\t'+pfx+cls);}
		else if(ty==='ipv4:'||ty==='ipv6:')lines.push(val+'\t'+pfx+cls);
		else if(ty==='dnsr:')lines.push('dns:/'+val+'\t'+pfx+cls);
		else if(ty==='dns_cr:')lines.push('dns_c:/'+val+'\t'+pfx+cls);
		else if(ty==='dns_qr:')lines.push('dns_q:/'+val+'\t'+pfx+cls);
		else lines.push(ty+val+'\t'+pfx+cls);
		var v=ta.value.replace(/\s+$/,'');
		ta.value=v+(v?'\n\n':'')+lines.join('\n')+'\n';
		this.updateRuleDraft(ta.value);
		$('qar-val').value='';
		$('qar-prio').checked=false;
		ta.scrollTop=ta.scrollHeight;
	},


	qacAdd:function(p){
		var tsel=$('qac-'+p+'-type'),nmEl=$('qac-'+p+'-name'),ty=tsel?tsel.value:p;
		var ta=$('qos-config-ta');if(!ta)return;
		var nm='',secs=cfgSections(ta.value);
		if(ty!=='defaults'){
			nm=trim(nmEl.value);
			if(!nm){notify(_('Enter a section name.'),'danger');return;}
			if(!/^[a-zA-Z0-9_]+$/.test(nm)){notify(_('A section name may only contain letters, digits and underscores.'),'danger');return;}
		}
		if(ty==='defaults'&&secs.some(function(x){return x.type==='defaults';})){notify(_('A config defaults section already exists.'),'danger');return;}
		// uci section names are unique across all types, and the daemon adds
		// tcp_default and udp_default itself.
		var cls=(ty==='class'||ty==='alias');
		if(nm&&secs.some(function(x){return x.name===nm;})){notify(_('Section %s already exists.').format(nm),'danger');return;}
		if(cls&&(nm==='tcp_default'||nm==='udp_default')){notify(_('%s is a reserved name.').format(nm),'danger');return;}
		var s='config '+ty+(nm?" '"+nm+"'":'');
		var div=$('qac-opts-'+p);
		var els=div.querySelectorAll('[data-opt]');
		for(var i=0;i<els.length;i++){
			var v=els[i].value;if(!v)continue;
			v=qv(v);
			var opt=els[i].getAttribute('data-opt');
			var pre=els[i].getAttribute('data-pre')||'option';
			s+="\n\t"+pre+" "+opt+" '"+v+"'";
		}
		var cv=ta.value.replace(/\s+$/,'');
		ta.value=cv+(cv?'\n\n':'')+s+'\n';
		if(nm)nmEl.value='';
		for(i=0;i<els.length;i++){
			if(els[i].tagName==='SELECT')els[i].selectedIndex=0;
			else els[i].value=els[i].defaultValue||'';
		}
		ta.scrollTop=ta.scrollHeight;
	},

	// === Refreshers ===

	// rc and service answer whenever rpcd does and the session's ACL still covers
	// this app, so either failing means rpcd is not answering for qosify. Each fact
	// goes null only with the call it comes from (running with service, enabled/
	// hasInit with rc) instead of false, which would read as a stopped, unshaped,
	// uninstalled qosify on a box that is shaping fine.
	gatherCtx:function(withFiles){
		var self=this;
		function nul(){return null;}
		return Promise.all([
			callServiceList('qosify').catch(nul),
			callRcList('qosify',true).catch(nul),
			callQosifyStatus().catch(nul),
			listConfigs().then(fillRuleCounts).catch(nul),
			withFiles?readConfigText('qosify').catch(nul):null
		]).then(function(d){
			var rc=d[1]&&d[1].qosify;
			var running=d[0]!==null?isRunning(d[0]):null;
			// The qosify object goes with the daemon, so a stopped qosify explains an
			// unanswered status call by itself: shaping only reads unknown while it runs.
			var st=d[2]||(running===false?{}:null);
			var ctx={
				// False whenever a displayed fact is unknown, whichever call left it so.
				rpcOk:d[0]!==null&&d[1]!==null&&st!==null,
				running:running,
				enabled:d[1]!==null?!!(rc&&rc.enabled):null,
				hasInit:d[1]!==null?!!rc:null,
				status:st,
				active:st?statusActive(st):null,
				shaped:st?statusCount(st):null,
				files:d[3],
				cfgStat:d[3]&&d[3].config,
				cfgRaw:d[4],
				qstatus:null
			};
			if(withFiles){
				if(ctx.cfgRaw===null)notify(_('%s could not be read — the editor is left empty and will not be saved over it.').format(UCI_PATH),'danger');
			}
			return self.uptime(d[0]).then(function(u){ctx.uptime=u;return ctx;});
		});
	},

	// Seconds since the running qosify started, or null. procd's service list
	// carries the pid but no start time, so starttime (field 22 of /proc/<pid>/stat,
	// USER_HZ ticks since boot) is set against /proc/uptime, both on the boot
	// clock. A reload keeps the pid, so the result is cached per pid and later
	// ticks advance it from performance.now(), which is monotonic: an NTP step or
	// a date change does not skew it, and nothing is read until qosify restarts.
	uptime:function(r){
		var self=this,pid=runPid(r);
		if(!pid){self._up=null;return Promise.resolve(null);}
		if(self._up&&self._up.pid===pid)return Promise.resolve(self._up.up+(performance.now()-self._up.t)/1000);
		return Promise.all([fs.read('/proc/'+pid+'/stat'),fs.read('/proc/uptime')]).then(function(d){
			var st=String(d[0]),f=st.slice(st.lastIndexOf(')')+2).split(' '),up=parseFloat(d[1])-f[19]/100;
			if(!(up>=0))return null;
			self._up={pid:pid,up:up,t:performance.now()};
			return up;
		}).catch(function(){return null;});
	},

	// Poll path: six ubus calls (uci.get and gatherCtx(false)'s five), no shell
	// forks, and the parts of the page that hold user input or focus are patched
	// in place rather than rebuilt.
	refreshOverview:function(){
		var self=this,failed=false;
		self.lock();
		// uci.load() rejects when the config is missing; the service table must still refresh.
		return reloadUci().catch(function(){failed=true;}).then(function(){
			return self.gatherCtx(false);
		}).then(function(ctx){
			if(failed&&ctx.files&&!ctx.files.config)uci.unload('qosify');
			self.updateSvcTable(ctx);
			self.fillSect('qos-cfg-sect',self.buildCfgSect(ctx));
			var bd=$('q-en-badge');
			if(bd){
				var qs=self._qs.sn,sn=qs&&uci.get('qosify',qs.id)?qs:ifSect(),w=(sn&&uci.get('qosify',sn.id))||{};
				self.updateEnBadge(bd,ctx,w['.name']!=null&&!uciBool(w.disabled,false),sn,w);
			}
			return self.updateRuleFiles(ctx.files).then(function(){return ctx;});
		}).finally(function(){self.unlock();});
	},

	refreshOverviewFull:function(){
		var self=this;
		return self.refreshOverview().then(function(ctx){return mqProbe().then(function(){return ctx;});}).then(function(ctx){
			self.fillSect('qos-svc-sect',self.buildSvcSect(ctx));
			self.fillSect('qos-qs-sect',self.buildQsSect(ctx));
			return ctx;
		});
	},

	refreshStatus:function(){
		var self=this;
		if(self.currentTab!=='st'||self._st)return Promise.resolve();
		self._st=true;
		return callServiceList('qosify').catch(function(){return null;}).then(function(d){
			var ctx={running:d?isRunning(d):null,qstatus:self.readonly?'':null};
			var stb=$('qos-st-body');
			if(stb)self.fillStatus(stb,ctx);
			return (self.readonly||ctx.running===false?Promise.resolve(null):L.resolveDefault(fs.exec('/usr/sbin/qosify-status',[]),null)).then(function(r){
				ctx.qstatus=self.readonly?'':((r&&r.stdout)||'');
				if(stb)self.fillStatus(stb,ctx);
			});
		}).finally(function(){self._st=false;});
	},

	// Refresh saved files while keeping unsaved editor changes.
	refreshAll:function(which){
		var self=this;
		// The form is rebuilt from the saved config, so say so when it held unsaved input.
		if(which!=='qs'&&[].some.call(document.querySelectorAll('#qos-qs-sect [data-q]'),function(e){
			if(e.options)return e.selectedIndex!==Math.max(0,[].findIndex.call(e.options,function(o){return o.defaultSelected;}));
			return e.type==='checkbox'?e.checked!==e.defaultChecked:e.value!==e.defaultValue;
		}))notify(_('Unsaved quick settings were replaced with the saved config.'),'warning');
		return self.refreshOverviewFull().then(function(){
			self.refreshClasses();
			return Promise.all([
				self.reloadEditor('qos-config-ta',UCI_PATH,true),
				self.ruleName?self.loadRule(self.ruleName):null
			]);
		});
	},

	reloadEditor:function(id,path,old){
		var self=this,el=$(id);
		if(!el)return Promise.resolve();
		return Promise.all([
			L.resolveDefault(readConfigText('qosify'),null),
			listConfigs().then(function(r){return r.config;}).catch(function(){return null;})
		]).then(function(r){
			var disk=r[0];
			if(disk==null)return;
			// The app's own write is no reason to ask before a quick settings save.
			if(self._qs&&!old&&!CFG_BAD)stampFile(self._qs,r[1]);
			var dirty=(el.dataset.orig!=null&&el.value!==el.dataset.orig);
			if(dirty&&el.value!==disk){
				// The file still holds the text last loaded or saved: only the editor moved on.
				if(disk===el.dataset.orig)stampFile(el,r[1]);
				else notify(_('%s changed on disk — your unsaved edits are still in the editor.').format(path),'warning');
				return;
			}
			el.value=disk;
			el.dataset.orig=disk;
			stampFile(el,r[1]);
		});
	}
});
