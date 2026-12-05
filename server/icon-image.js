'use strict';
// ICO is a small directory of PNG or DIB frames. Decode only bounded, standard
// single-frame PNG and uncompressed 24/32-bit DIB; never invoke external tools.
const sharp=require('sharp');
const PNG=Buffer.from([137,80,78,71,13,10,26,10]);
async function iconBytes(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length>2*1024*1024)throw Error('图标为空或超过2MB');
 if(bytes.length<6||bytes.readUInt16LE(0)!==0||bytes.readUInt16LE(2)!==1)return bytes;
 const count=bytes.readUInt16LE(4);if(!count||count>64||bytes.length<6+16*count)throw Error('ICO目录无效');
 const entries=[];
 for(let n=0;n<count;n++){
  const p=6+n*16,w=bytes[p]||256,h=bytes[p+1]||256,size=bytes.readUInt32LE(p+8),offset=bytes.readUInt32LE(p+12);
  if(offset<6+count*16||size<8||offset+size>bytes.length)continue;
  entries.push({w,h,buffer:bytes.subarray(offset,offset+size)});
 }
 entries.sort((a,b)=>b.w*b.h-a.w*a.h);
 for(const entry of entries){try{
  const b=entry.buffer;
  if(b.subarray(0,8).equals(PNG)){const meta=await sharp(b,{limitInputPixels:256*256}).metadata();if(meta.width!==entry.w||meta.height!==entry.h||(meta.pages||1)>1)continue;return b;}
  if(b.length<40||b.readUInt32LE(0)!==40)continue;
  const w=b.readInt32LE(4),height=b.readInt32LE(8),bits=b.readUInt16LE(14);
  if(w!==entry.w||height!==entry.h*2||b.readUInt16LE(12)!==1||![24,32].includes(bits)||b.readUInt32LE(16)!==0)continue;
  const h=entry.h,stride=Math.ceil(w*bits/32)*4,maskStride=Math.ceil(w/32)*4,maskOffset=40+stride*h;
  if(maskOffset+maskStride*h>b.length)continue;
  const rgba=Buffer.alloc(w*h*4);let hasAlpha=false;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const src=40+(h-y-1)*stride+x*(bits/8),dst=(y*w+x)*4;
   rgba[dst]=b[src+2];rgba[dst+1]=b[src+1];rgba[dst+2]=b[src];rgba[dst+3]=bits===32?b[src+3]:255;if(bits===32&&b[src+3])hasAlpha=true;
  }
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){const mask=b[maskOffset+(h-y-1)*maskStride+(x>>3)]&(128>>(x%8)),dst=(y*w+x)*4;if(mask)rgba[dst+3]=0;else if(bits===32&&!hasAlpha)rgba[dst+3]=255;}
  return sharp(rgba,{raw:{width:w,height:h,channels:4}}).png().toBuffer();
 }catch{/* Try another well-formed frame. */}}
 throw Error('ICO没有可安全转换的PNG或24/32位图像，请手动上传PNG');
}
module.exports={iconBytes};
