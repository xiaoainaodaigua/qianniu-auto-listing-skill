import fs from 'node:fs';
import path from 'node:path';
import {hash,requireGate,styleKey} from './v3-core.mjs';
import {inspectAsset} from './v3-sources.mjs';

// Discovery produces candidates, never semantic approval. Explicit, reviewed
// mappings are pinned to fresh bytes so resumptions cannot reuse changed art.
const text=v=>typeof v==='string'&&v.trim().length>0;
const digest=v=>/^[a-f0-9]{64}$/.test(v||'');
const normalizedPath=p=>String(p).replace(/\\/g,'/').toLowerCase();
const isWithin=(file,root)=>normalizedPath(file).startsWith(normalizedPath(root).replace(/\/$/,'')+'/');
const realFile=file=>fs.realpathSync(file);
export function assetUploadName(asset){
  requireGate(asset?.slot&&asset.role&&digest(asset.sha256),'ASSET_NAME_INPUT');
  const style=styleKey(asset.style),role=String(asset.role).replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,24);
  const ext=path.extname(asset.path||'').toLowerCase();
  requireGate(['.jpg','.jpeg','.png','.webp'].includes(ext),'ASSET_EXTENSION');
  const identity=hash({slot:asset.slot,color:asset.color||null,components:asset.components||null}).slice(0,12);
  const legacy=`${style}-${role}-${String(asset.order||1).padStart(3,'0')}-${identity}-${asset.sha256.slice(0,16)}${ext}`;
  const compactIdentity=hash({style,role:asset.role,slot:asset.slot,color:asset.color||null,components:asset.components||null}).slice(0,8);
  const suffix=`-${role.slice(0,7)}-${String(asset.order||1).padStart(3,'0')}-${compactIdentity}-${asset.sha256.slice(0,12)}${ext}`;
  const modern=style.slice(0,Math.min(10,50-suffix.length))+suffix;
  requireGate(modern.length<=50&&modern.length>suffix.length,'ASSET_NAME_TOO_LONG');
  // Existing approved manifests pin already-uploaded names. Never rename an
  // in-flight task when evolving the future filename scheme.
  if(asset.uploadName){requireGate(asset.uploadName===legacy||asset.uploadName===modern,'ASSET_NAME_CHANGED');return asset.uploadName;}
  return modern;
}
export function buildAssetManifest(input,{inspect=inspectAsset,realpath=realFile,now=()=>new Date().toISOString()}={}){
  const style=styleKey(input.style),roots=input.roots;
  requireGate(Array.isArray(roots)&&roots.length>0,'ASSET_ROOTS_REQUIRED');
  requireGate(Array.isArray(input.mappings),'ASSET_MAPPINGS_REQUIRED');
  const pack=input.pack;
  if(pack)requireGate(['single','combo'].includes(pack.kind)&&Number.isInteger(pack.count)&&pack.count>0&&
    (pack.kind!=='single'||pack.count===1),'ASSET_PACK_INVALID');
  const checkedAt=now(),assets=[],blockers=[],warnings=[],held=[],slots=new Set(),orders=new Set();
  const add=(code,key,detail)=>blockers.push({code,key,detail});
  for(const m of input.mappings){
    requireGate(text(m?.slot)&&text(m.role)&&text(m.path),'ASSET_MAPPING_INVALID');
    requireGate(!slots.has(m.slot),'ASSET_SLOT_DUPLICATE',[m.slot]);slots.add(m.slot);
    if(m.hold){held.push({...m});continue;}
    if(m.style&&styleKey(m.style)!==style){add('ASSET_STYLE_MISMATCH',m.slot);continue;}
    if(m.confirmed!==true||!text(m.semanticEvidence)){add('ASSET_SEMANTICS_UNCONFIRMED',m.slot);continue;}
    if(!Number.isInteger(m.order)||m.order<1){add('ASSET_ORDER_INVALID',m.slot);continue;}
    const orderKey=m.role+':'+m.order;
    if(orders.has(orderKey)){add('ASSET_ORDER_DUPLICATE',m.slot);continue;}orders.add(orderKey);
    let fresh,physicalPath;
    try{fresh=inspect(m.path,roots);physicalPath=realpath(m.path);}
    catch(e){add(e.code||'ASSET_READ_FAILED',m.slot,e.message);continue;}
    if(!roots.some(r=>isWithin(physicalPath,realpath(r)))){add('IMAGE_OUTSIDE_SOURCE_ROOTS',m.slot);continue;}
    const parts=normalizedPath(physicalPath).split('/');
    if(!parts.includes(style.toLowerCase())&&!text(m.styleEvidence)){
      add('ASSET_STYLE_EVIDENCE_MISSING',m.slot);continue;
    }
    if(!digest(fresh.sha256)||!(fresh.width>0&&fresh.height>0&&fresh.bytes>0)){
      add('ASSET_BYTES_OR_DIMENSIONS_INVALID',m.slot);continue;
    }
    if(m.expectedSha256&&fresh.sha256!==m.expectedSha256){add('ASSET_CHANGED',m.slot);continue;}
    if(m.role==='sku'){
      if(!text(m.color)){add('ASSET_SKU_COLOR_MISSING',m.slot);continue;}
      if(!Array.isArray(m.components)||!m.components.length||m.components.some(c=>!text(c))){add('ASSET_COMPONENTS_UNCONFIRMED',m.slot);continue;}
      if(pack&&m.components.length!==pack.count){add('ASSET_PACK_MISMATCH',m.slot);continue;}
    }
    const a={...m,...fresh,physicalPath,style,confirmed:true,checkedAt};
    delete a.expectedSha256;
    a.uploadName=assetUploadName(a);assets.push(a);
  }
  assets.sort((a,b)=>a.role.localeCompare(b.role)||a.order-b.order);
  for(const r of input.requirements||[]){
    const list=assets.filter(a=>a.role===r.role);
    if(list.length<(r.min||0))add('ASSET_ROLE_MISSING',r.role,{expected:r.min,actual:list.length});
    if(r.max&&list.length>r.max)add('ASSET_COUNT_EXCESS',r.role);
    for(const a of list){
      if(r.ratio&&Math.abs(a.width/a.height-r.ratio)>(r.ratioTolerance??0.015))add('ASSET_RATIO_INVALID',a.slot);
      if(r.maxHeightRatio&&a.height/a.width>r.maxHeightRatio)add('ASSET_TOO_TALL',a.slot);
      if(r.minWidth&&a.width<r.minWidth)add('ASSET_TOO_SMALL',a.slot);
      if(r.maxBytes&&a.bytes>r.maxBytes)add('ASSET_TOO_LARGE',a.slot);
      if(r.recommendedWidth&&a.width<r.recommendedWidth)warnings.push({code:'ASSET_BELOW_RECOMMENDED_WIDTH',key:a.slot,actual:a.width,recommended:r.recommendedWidth});
    }
  }
  const expectedColors=input.expectedSkuColors||[];
  requireGate(expectedColors.every(text)&&new Set(expectedColors).size===expectedColors.length,'ASSET_EXPECTED_COLORS_INVALID');
  for(const c of expectedColors){
    const list=assets.filter(a=>a.role==='sku'&&a.color===c);
    if(!list.length)add('SKU_IMAGE_MISSING',c);
    if(list.length>1)add('SKU_IMAGE_AMBIGUOUS',c);
  }
  for(const a of assets.filter(a=>a.role==='sku'))if(expectedColors.length&&!expectedColors.includes(a.color))add('SKU_IMAGE_UNEXPECTED',a.color);
  const byHash=new Map();
  for(const a of assets){const list=byHash.get(a.sha256)||[];list.push(a);byHash.set(a.sha256,list);}
  for(const list of byHash.values())if(list.length>1&&list.some(a=>a.allowReuse!==true))add('ASSET_DUPLICATE_UNCONFIRMED',list.map(a=>a.slot));
  for(const m of input.missing||[])(m.blocking===false?warnings:blockers).push({code:'ASSET_FACT_MISSING',...m});
  held.push(...(input.held||[]));
  return {schemaVersion:3,style,status:blockers.length?'blocked':'ready',checkedAt,folderName:'测试款-'+style,
    roots,pack,requirements:input.requirements||[],expectedSkuColors:expectedColors,
    semanticConfirmed:true,assets,held,blockers,warnings,
    version:hash(assets.map(({slot,role,order,color,components,sha256,physicalPath})=>({slot,role,order,color,components,sha256,physicalPath})))};
}
export function verifyAssetManifest(manifest,roots=manifest.roots,{inspect=inspectAsset,realpath=realFile}={}){
  requireGate(manifest?.schemaVersion===3&&Array.isArray(manifest.assets),'ASSET_MANIFEST_INVALID');
  const versions={};
  for(const a of manifest.assets){
    const fresh=inspect(a.path,roots);
    requireGate(fresh.sha256===a.sha256&&fresh.width===a.width&&fresh.height===a.height&&fresh.bytes===a.bytes,'ASSET_CHANGED',[a.slot]);
    requireGate(normalizedPath(realpath(a.path))===normalizedPath(a.physicalPath),'ASSET_REALPATH_CHANGED',[a.slot]);
    requireGate(assetUploadName(a)===a.uploadName,'ASSET_NAME_CHANGED',[a.slot]);
    versions['asset:'+a.slot]=fresh.sha256;
  }
  return versions;
}
