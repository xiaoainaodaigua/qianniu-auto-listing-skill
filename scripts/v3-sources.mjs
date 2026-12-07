import fs from 'node:fs';
import path from 'node:path';
import {hash,styleKey,requireGate} from './v3-core.mjs';

export function selectRecord(matrix,cfg,style){
  style=styleKey(style);const d=matrix?.data;
  requireGate(matrix?.ok===true&&d?.has_more===false&&Array.isArray(d.data),'SOURCE_READ_INCOMPLETE');
  const ids=d.field_id_list||[],pos=k=>ids.indexOf(cfg.feishu.fields[k]);
  requireGate(['style','shop','extract','pending'].every(k=>pos(k)>=0),'SOURCE_SCHEMA_CHANGED');
  const rows=d.data.filter(row=>String(row[pos('style')]||'').trim().toUpperCase()===style);
  requireGate(rows.length===1,'SOURCE_IDENTITY_NOT_UNIQUE',{style,matches:rows.length});
  const row=rows[0];let extracted;
  try{extracted=JSON.parse(String(row[pos('extract')]||'').replace(/^```(?:json)?\s*|\s*```$/g,''));}
  catch{throw Object.assign(new Error('SOURCE_JSON_INVALID'),{code:'SOURCE_JSON_INVALID'});}
  const shop=row[pos('shop')];requireGate(!shop||shop===cfg.store,'SOURCE_STORE_CONFLICT');
  return {style,shop:shop||null,extracted,pending:row[pos('pending')],version:hash(row),shopSource:shop?'product-table':'task-store-requires-explicit-binding'};
}
export function imageSize(buffer){
  if(buffer.length>=24&&buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return {width:buffer.readUInt32BE(16),height:buffer.readUInt32BE(20)};
  if(buffer[0]===255&&buffer[1]===216){
    let i=2;
    while(i+9<buffer.length){if(buffer[i++]!==255)continue;let marker=buffer[i++];while(marker===255)marker=buffer[i++];
      if(marker===217||marker===218)break;if(marker===1||marker>=208&&marker<=215)continue;
      const len=buffer.readUInt16BE(i);if(len<2||i+len>buffer.length)break;
      if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker))return {height:buffer.readUInt16BE(i+3),width:buffer.readUInt16BE(i+5)};i+=len;
    }
  }
  if(buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP'){
    const kind=buffer.toString('ascii',12,16);
    if(kind==='VP8X'&&buffer.length>=30)return {width:buffer.readUIntLE(24,3)+1,height:buffer.readUIntLE(27,3)+1};
    if(kind==='VP8 '&&buffer.length>=30&&buffer.toString('hex',23,26)==='9d012a')return {width:buffer.readUInt16LE(26)&16383,height:buffer.readUInt16LE(28)&16383};
    if(kind==='VP8L'&&buffer.length>=25){const x=buffer.readUInt32LE(21);return {width:(x&16383)+1,height:((x>>14)&16383)+1};}
  }
  throw Object.assign(new Error('IMAGE_FORMAT_UNREADABLE'),{code:'IMAGE_FORMAT_UNREADABLE'});
}
export function inspectAsset(file,roots){
  const real=fs.realpathSync(file);requireGate(roots.some(r=>{const x=path.relative(fs.realpathSync(r),real);return x&&!x.startsWith('..')&&!path.isAbsolute(x); }),'IMAGE_OUTSIDE_SOURCE_ROOTS');
  requireGate(fs.lstatSync(file).isFile()&&!fs.lstatSync(file).isSymbolicLink(),'IMAGE_NOT_REGULAR_FILE');
  const stat=fs.statSync(file),buf=fs.readFileSync(file);return {path:file,bytes:buf.length,mtimeMs:stat.mtimeMs,sha256:hash(buf),...imageSize(buf)};
}
export function discoverImages(roots,style,{depth=8,discoveryDepth=2,maxDirs=1500,maxMs=20000,previous=[]}={}){
  style=styleKey(style);const found=[],errors=[],started=Date.now();let visits=0,exhausted=false;
  const cache=new Map(previous.map(a=>[a.path,a]));let cacheHits=0;
  // Bounded directory discovery; missing/offline roots are reported, never an empty-success.
  function walk(dir,level,underStyle=false){
    if(exhausted)return;
    if(++visits>maxDirs||Date.now()-started>maxMs){errors.push({path:dir,code:'SCAN_BUDGET'});exhausted=true;return;}
    let entries;try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch(e){errors.push({path:dir,code:e.code});return;}
    for(const e of entries){
      if(e.isSymbolicLink())continue;
      const file=path.join(dir,e.name),matched=underStyle||e.name.toUpperCase()===style;
      // Search root/date/style only, then descend inside the matching style.
      // Never enumerate detail folders for every other product on the V drive.
      if(e.isDirectory()&&(matched?level<depth:level+1<discoveryDepth))walk(file,level+1,matched);
      else if(e.isFile()&&underStyle&&/\.(png|jpe?g|webp)$/i.test(e.name)){
        try{
          const stat=fs.statSync(file),cached=cache.get(file);
          if(cached&&cached.mtimeMs===stat.mtimeMs&&cached.bytes===stat.size&&cached.sha256){found.push({...cached,cacheOnly:true});cacheHits++;}
          else found.push(inspectAsset(file,roots));
        }catch(x){errors.push({path:file,code:x.code||'IMAGE_READ_FAILED'});}
      }
    }
  }
  for(const r of roots)walk(r,0);
  return {style,candidates:found,errors,semanticConfirmed:false,visitedDirectories:visits,elapsedMs:Date.now()-started,cacheHits};
}
export function prepareCandidate(record,images,cfg){
  const x=record.extracted,base=x['商品基础与销售资料']||{},attrs=x['类目专属属性']||{};
  return {schemaVersion:3,status:'candidate_only',style:record.style,storeRequested:cfg.store,
    sourceVersions:{productTable:record.version},sourceStore:record.shop,
    rawFields:{...base,...attrs,...x['材质标签与洗护']},copy:x['上架文案']||{},sizeInfo:x['尺码表与试穿资料']||{},
    unresolvedSourceNotes:x['缺失备注']||[],pending:record.pending,
    imageCandidates:images,detailSetCandidates:inferDetailSetCandidates(record.style,images),platformFieldCandidates:extractPlatformCandidates(record),legacyOverrideCandidates:cfg.overrides?.[record.style]||null,
    blockers:[
      {code:'CATEGORY_PROFILE_REQUIRED',detail:base['实际叶子类目']||'未提供叶子类目'},
      {code:'IMAGE_MANIFEST_REQUIRED',detail:'需要确认本款图位、颜色或组合、顺序；扫描结果不自动等同映射'},
      {code:'ERP_SKU_MAPPING_REQUIRED',detail:'指定本仓的完整编码、包装关系与颜色尺码映射'},
      ...(!base['实际售价']&&!cfg.overrides?.[record.style]?.price?[{code:'SALE_PRICE_BINDING_REQUIRED',detail:'吊牌价与实际售价分开'}]:[])
    ],submitted:false};
}
export function verifyLocalAssets(bundle,roots){
  return Object.fromEntries(bundle.assets.map(a=>{const current=inspectAsset(a.path,roots);requireGate(current.sha256===a.sha256,'ASSET_CHANGED',[a.slot]);return ['asset:'+a.slot,current.sha256];}));
}
