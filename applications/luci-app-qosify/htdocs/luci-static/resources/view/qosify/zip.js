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
	}
});
