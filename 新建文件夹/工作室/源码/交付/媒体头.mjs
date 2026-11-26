/** 按实际文件签名识别MIME与尺寸；不转码，不以扩展名或声明替代字节。 */
import fs from 'node:fs';
import {读取PNG尺寸,读取JPEG尺寸,读取WebP尺寸} from './图片头尺寸.mjs';
const 错=m=>new Error(m);
const 映射={'image/png':['图片','.png'],'image/jpeg':['图片','.jpg'],'image/webp':['图片','.webp'],'image/gif':['图片','.gif'],'audio/wav':['音频','.wav'],'audio/mpeg':['音频','.mp3'],'audio/flac':['音频','.flac'],'audio/mp4':['音频','.m4a'],'video/mp4':['视频','.mp4']};
function 读(fd,n,pos,size){if(pos<0||pos+n>size)throw 错('媒体头越界。');const b=Buffer.alloc(n);if(fs.readSync(fd,b,0,n,pos)!==n)throw 错('媒体截断。');return b;}
function MP4类型(fd,size){
 const handlers=new Set();
 function walk(start,end,depth){if(depth>7)throw 错('MP4结构过深。');let p=start;while(p+8<=end){const h=读(fd,8,p,size),type=h.toString('ascii',4,8);let n=h.readUInt32BE(0),hs=8;if(n===1){const v=读(fd,8,p+8,size).readBigUInt64BE();if(v>BigInt(Number.MAX_SAFE_INTEGER))throw 错('MP4长度不精确。');n=Number(v);hs=16;}if(n===0)n=end-p;if(n<hs||p+n>end)throw 错('MP4结构越界。');if(type==='hdlr'&&n>=hs+12)handlers.add(读(fd,4,p+hs+8,size).toString('ascii'));if(['moov','trak','mdia'].includes(type))walk(p+hs,p+n,depth+1);p+=n;}}
 walk(0,size,0);return handlers.has('vide')?'video/mp4':handlers.has('soun')?'audio/mp4':null;
}
export function 识别媒体文件(文件){
 const f=文件,before=fs.lstatSync(f,{bigint:true});if(!before.isFile()||before.isSymbolicLink()||before.size>BigInt(Number.MAX_SAFE_INTEGER))throw 错('媒体必须是可精确计长的普通实体文件。');
 const 相同=s=>s.isFile()&&['dev','ino','size','mtimeNs','ctimeNs'].every(k=>s[k]===before[k]),s={size:Number(before.size)};
 const fd=fs.openSync(f,'r');let MIME=null,宽,高;try{
  if(!相同(fs.fstatSync(fd,{bigint:true})))throw 错('打开媒体时文件身份或字节发生变化。');
  const b=读(fd,Math.min(s.size,64),0,s.size);
  if(b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))){
   MIME='image/png';({宽,高}=读取PNG尺寸((n,p)=>读(fd,n,p,s.size),s.size));
  }
  else if(b.length>=2&&b[0]===255&&b[1]===216){
   MIME='image/jpeg';({宽,高}=读取JPEG尺寸((n,p)=>读(fd,n,p,s.size),s.size));
  }else if(b.length>=12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'){
   MIME='image/webp';({宽,高}=读取WebP尺寸((n,p)=>读(fd,n,p,s.size),s.size));
  }else if(b.length>=10&&['GIF87a','GIF89a'].includes(b.toString('ascii',0,6))){MIME='image/gif';宽=b.readUInt16LE(6);高=b.readUInt16LE(8);}
  else if(b.length>=12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WAVE')MIME='audio/wav';
  else if(b.toString('ascii',0,4)==='fLaC')MIME='audio/flac';
  else if(b.length>=8&&b.toString('ascii',4,8)==='ftyp')MIME=MP4类型(fd,s.size);
  else{
   let start=0;if(b.length>=10&&b.toString('ascii',0,3)==='ID3'){if([...b.subarray(6,10)].some(x=>x&128))throw 错('ID3长度无效。');start=10+((b[6]<<21)|(b[7]<<14)|(b[8]<<7)|b[9]);}
   if(start+4<=s.size){const frame=读(fd,4,start,s.size);if(frame[0]===255&&(frame[1]&0xe0)===0xe0&&(frame[1]&6)!==0&&(frame[2]&0xf0)!==0xf0&&(frame[2]&0x0c)!==0x0c)MIME='audio/mpeg';}
  }
  if(!MIME&&/\.png$/iu.test(f))throw 错('缺少可识别的 PNG 文件头。');
  if(!相同(fs.fstatSync(fd,{bigint:true}))||!相同(fs.lstatSync(f,{bigint:true})))throw 错('媒体识别期间文件身份、时间或字节发生变化。');
 }catch(e){throw new Error(f+'：'+e.message,{cause:e});}finally{fs.closeSync(fd);}
 if(MIME?.startsWith('image/')&&(!Number.isSafeInteger(宽)||!Number.isSafeInteger(高)||宽<=0||高<=0))throw 错('图片尺寸未能按实际头可靠读取。');
 const mapped=映射[MIME];return {MIME:MIME??'application/octet-stream',扩展名:mapped?.[1]??'.bin',类别:mapped?.[0]??'未知',已识别:!!mapped,...(宽?{宽,高}:{})};
}
