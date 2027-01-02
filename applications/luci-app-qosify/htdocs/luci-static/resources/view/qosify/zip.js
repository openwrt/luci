// SPDX-License-Identifier: MIT
'use strict';
'require baseclass';

var crcTable=Array.from({length:256},function(_,n){
	for(var i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);
	return n;
});

function crc32(bytes){
	var crc=-1;
	for(var i=0;i<bytes.length;i++)crc=(crc>>>8)^crcTable[(crc^bytes[i])&255];
	return (crc^-1)>>>0;
}

// Stored ZIP entries keep binary contents intact without a compression dependency.
// Multi-byte fields in the ZIP format are little-endian.
return baseclass.extend({
	create:function(files,now){
		var entries=[],directory=[],offset=0,dirSize=0,encoder=new TextEncoder();
		var time=(now.getHours()<<11)|(now.getMinutes()<<5)|(now.getSeconds()>>1);
		var year=Math.max(1980,Math.min(now.getFullYear(),2107));
		var date=((year-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate();
		if(files.length>=0xffff)throw new RangeError(_('The backup is too large for ZIP.'));
		files.forEach(function(file){
			var name=encoder.encode(file.path),size=file.bytes.length,crc=crc32(file.bytes);
			if(name.length>0xffff||offset+30+name.length+size>=0xffffffff)
				throw new RangeError(_('The backup is too large for ZIP.'));
			var local=new DataView(new ArrayBuffer(30));
			local.setUint32(0,0x04034b50,true);
			local.setUint16(4,20,true);
			local.setUint16(6,0x800,true); // UTF-8 names
			local.setUint16(10,time,true);
			local.setUint16(12,date,true);
			local.setUint32(14,crc,true);
			local.setUint32(18,size,true);
			local.setUint32(22,size,true);
			local.setUint16(26,name.length,true);
			entries.push(local.buffer,name,file.bytes);

			var central=new DataView(new ArrayBuffer(46));
			central.setUint32(0,0x02014b50,true);
			central.setUint16(4,20,true);
			new Uint8Array(central.buffer,6,26).set(new Uint8Array(local.buffer,4,26));
			central.setUint32(42,offset,true);
			directory.push(central.buffer,name);
			dirSize+=46+name.length;
			offset+=30+name.length+size;
		});
		if(offset+dirSize+22>=0xffffffff)throw new RangeError(_('The backup is too large for ZIP.'));
		var end=new DataView(new ArrayBuffer(22));
		end.setUint32(0,0x06054b50,true);
		end.setUint16(8,files.length,true);
		end.setUint16(10,files.length,true);
		end.setUint32(12,dirSize,true);
		end.setUint32(16,offset,true);
		return new Blob(entries.concat(directory,[end.buffer]),{type:'application/zip'});
	},

	// Reads stored or deflated entries, as written by this app or a desktop ZIP tool.
	// Each entry is checked against its size limit and CRC; ZIP64, encryption and
	// other methods are refused. Folders are left out. An entry that want(path)
	// turns down is returned unread, with bytes null, so it cannot stop the rest.
	read:async function(buffer,maxFiles,maxSize,want){
		var view=new DataView(buffer),bytes=new Uint8Array(buffer),end=-1;
		for(var i=bytes.length-22;i>=Math.max(0,bytes.length-22-0xffff);i--)
			if(view.getUint32(i,true)===0x06054b50){end=i;break;}
		if(end<0)throw new Error(_('Not a ZIP file.'));
		var count=view.getUint16(end+10,true),pos=view.getUint32(end+16,true),out=[];
		var decoder=new TextDecoder('utf-8',{fatal:true});
		if(count>maxFiles)throw new Error(_('The ZIP holds more than %d files.').format(maxFiles));
		for(var n=0;n<count;n++){
			if(pos+46>end||view.getUint32(pos,true)!==0x02014b50)throw new Error(_('The ZIP file is damaged.'));
			var flags=view.getUint16(pos+8,true),method=view.getUint16(pos+10,true),crc=view.getUint32(pos+16,true);
			var csize=view.getUint32(pos+20,true),size=view.getUint32(pos+24,true),nlen=view.getUint16(pos+28,true);
			var at=view.getUint32(pos+42,true),raw=bytes.subarray(pos+46,pos+46+nlen);
			var path=flags&0x800?decoder.decode(raw):String.fromCharCode.apply(null,raw);
			pos+=46+nlen+view.getUint16(pos+30,true)+view.getUint16(pos+32,true);
			if(/\/$/.test(path))continue;
			if(want&&!want(path)){out.push({path:path,bytes:null});continue;}
			if(flags&1)throw new Error(_('%s is encrypted.').format(path));
			if(method!==0&&method!==8)throw new Error(_('%s uses an unsupported compression method.').format(path));
			if(size>maxSize)throw new Error(_('%s is larger than %d bytes.').format(path,maxSize));
			if(at+30>end||view.getUint32(at,true)!==0x04034b50)throw new Error(_('The ZIP file is damaged.'));
			var start=at+30+view.getUint16(at+26,true)+view.getUint16(at+28,true);
			if(start+csize>end)throw new Error(_('The ZIP file is damaged.'));
			var data=bytes.subarray(start,start+csize);
			if(method===8)data=await inflate(data,size);
			if(data.length!==size||crc32(data)!==crc)throw new Error(_('%s failed its CRC check.').format(path));
			out.push({path:path,bytes:data});
		}
		return out;
	}
});

// Stops as soon as the output passes the size the directory gives, so a ZIP bomb
// cannot fill the browser's memory.
async function inflate(data,size){
	// Throws where the class is missing, or only this format, as in older Chromium.
	var ds;
	try{ds=new DecompressionStream('deflate-raw');}
	catch(e){throw new Error(_('This browser cannot unpack compressed ZIP files. Use the app\'s own backup.'),{cause:e});}
	var reader=new Blob([data]).stream().pipeThrough(ds).getReader();
	var out=new Uint8Array(size),got=0;
	try{
		for(;;){
			var r=await reader.read();
			if(r.done)break;
			if(got+r.value.length>size)throw new Error(_('An entry is larger than the ZIP says.'));
			out.set(r.value,got);
			got+=r.value.length;
		}
	}
	catch(e){
		reader.cancel().catch(function(){});
		throw e instanceof TypeError?new Error(_('An entry could not be unpacked.'),{cause:e}):e;
	}
	return out.subarray(0,got);
}
