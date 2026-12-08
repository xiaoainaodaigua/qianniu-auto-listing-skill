import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {styleKey,requireGate} from './v3-core.mjs';
import {imageSize} from './v3-sources.mjs';
import {parseStyleAliases} from './v3-category-schema.mjs';

export const DEFAULT_BLACKLIST_DIRS=[
  /^-{2,}不上架/u,
  /^-{2,}临时文件/u,
  /^psd模板$/iu,
  /^清仓主图$/u,
];
export const UNFINISHED_DIR_RX=/^000-+未完成/u;

const IMAGE_EXT=/\.(png|jpe?g|webp)$/i;
const DEFAULT_IGNORE_RAW=[/^0U4A/i,/^IMG_/i,/^DSC/i,/^_MG_/i];
const DEFAULT_ROLES={
  transparent:/透明/u,
  whiteBg:/白底/u,
  washLabel:/洗水|水洗|吊牌|合格证/u,
  sizeChart:/尺码|size/iu,
};

const sha256Buf=buf=>createHash('sha256').update(buf).digest('hex');

export function inspectLocalImage(filePath){
  const buf=fs.readFileSync(filePath);
  const {width,height}=imageSize(buf);
  return {
    path:filePath,
    name:path.basename(filePath),
    ext:path.extname(filePath).toLowerCase()||'.jpg',
    width,
    height,
    bytes:buf.length,
    sha256:sha256Buf(buf),
  };
}

export function detectOversizedDetailImages(detailMetaList,maxHeightRatio=2){
  return detailMetaList.filter(d=>d.height>d.width*maxHeightRatio).map(d=>({
    ...d,
    parts:Math.ceil(d.height/(d.width*maxHeightRatio)),
  }));
}

export function splitVerticalSlicesBatch(jobs){
  if(!jobs.length)return;
  const payload=JSON.stringify(jobs);
  const psScript=`
Add-Type -AssemblyName System.Drawing
$jobs = '${payload.replace(/'/g,"''")}' | ConvertFrom-Json
$enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]95)
foreach ($j in $jobs) {
  $src = [System.Drawing.Image]::FromFile($j.src)
  try {
    $w = $src.Width
    $h = $src.Height
    $parts = $j.outputs.Count
    $sliceH = [int][Math]::Floor($h / $parts)
    for ($i = 0; $i -lt $parts; $i++) {
      $y = $i * $sliceH
      $curH = if ($i -eq ($parts - 1)) { $h - $y } else { $sliceH }
      $bmp = New-Object System.Drawing.Bitmap($w, $curH)
      try {
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try {
          $g.DrawImage($src, (New-Object System.Drawing.Rectangle(0, 0, $w, $curH)), (New-Object System.Drawing.Rectangle(0, $y, $w, $curH)), [System.Drawing.GraphicsUnit]::Pixel)
        } finally { $g.Dispose() }
        $bmp.Save($j.outputs[$i], $enc, $ep)
      } finally { $bmp.Dispose() }
    }
  } finally { $src.Dispose() }
}
`;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',psScript],{stdio:'pipe'});
}

function compileIgnorePatterns(storeDefaults){
  const list=storeDefaults?.assetFallback?.ignoreRawPatterns;
  if(!Array.isArray(list)||!list.length)return DEFAULT_IGNORE_RAW;
  return list.map(p=>p instanceof RegExp?p:new RegExp(p,'i'));
}

function listImages(dir,{recursive=false,maxDepth=3,ignoreRaw=DEFAULT_IGNORE_RAW}={}){
  if(!dir||!fs.existsSync(dir))return [];
  const out=[];
  const walk=(cur,depth)=>{
    let entries;
    try{entries=fs.readdirSync(cur,{withFileTypes:true});}catch{return;}
    for(const e of entries){
      if(e.isSymbolicLink())continue;
      const full=path.join(cur,e.name);
      if(e.isDirectory()){
        if(recursive&&depth<maxDepth)walk(full,depth+1);
      }else if(e.isFile()&&IMAGE_EXT.test(e.name)){
        if(ignoreRaw.some(rx=>rx.test(e.name)))continue;
        out.push(full);
      }
    }
  };
  walk(dir,0);
  return out;
}

function listSiblingPackDirs(parentStyleDir,primaryPackDir){
  if(!parentStyleDir||!fs.existsSync(parentStyleDir))return [];
  const primNorm=primaryPackDir?path.resolve(primaryPackDir).toLowerCase():'';
  const out=[];
  for(const e of fs.readdirSync(parentStyleDir,{withFileTypes:true})){
    if(!e.isDirectory()||e.isSymbolicLink())continue;
    const full=path.join(parentStyleDir,e.name);
    if(path.resolve(full).toLowerCase()===primNorm)continue;
    out.push(full);
  }
  return out;
}

function findRoleCandidates({nameRegex,primaryPackDir,parentStyleDir,allowFallback,ignoreRaw,preferPng=false}){
  const score=(file,provenance)=>{
    const ext=path.extname(file).toLowerCase();
    const base=path.basename(file,ext);
    let s=provenance==='primary'?100:50;
    if(preferPng&&ext==='.png')s+=20;
    if(base.length<=12)s+=5;
    return s;
  };
  const primary=listImages(primaryPackDir,{recursive:true,maxDepth:2,ignoreRaw})
    .filter(f=>nameRegex.test(path.basename(f)))
    .map(f=>({path:f,provenance:'primary',score:score(f,'primary')}));
  if(primary.length)return primary.sort((a,b)=>b.score-a.score||a.path.localeCompare(b.path));
  if(!allowFallback||!parentStyleDir)return [];
  const fallbackFiles=[
    ...listImages(parentStyleDir,{recursive:false,ignoreRaw}),
    ...listSiblingPackDirs(parentStyleDir,primaryPackDir).flatMap(d=>listImages(d,{recursive:true,maxDepth:1,ignoreRaw})),
  ].filter(f=>nameRegex.test(path.basename(f)));
  return fallbackFiles
    .map(f=>({path:f,provenance:'parent-fallback',score:score(f,'parent-fallback')}))
    .sort((a,b)=>b.score-a.score||a.path.localeCompare(b.path));
}

function resolveMain11(primaryPackDir,explicitFiles){
  if(Array.isArray(explicitFiles)&&explicitFiles.length){
    return explicitFiles.slice(0,5).map(rel=>path.isAbsolute(rel)?rel:path.join(primaryPackDir,rel));
  }
  const candidateDirs=[
    path.join(primaryPackDir,'主图','改'),
    path.join(primaryPackDir,'改'),
    path.join(primaryPackDir,'主图'),
    path.join(primaryPackDir,'主图1','800'),
    path.join(primaryPackDir,'主图','800'),
    path.join(primaryPackDir,'800'),
    path.join(primaryPackDir,'主图1'),
    primaryPackDir,
  ];
  const groups=new Map();
  for(let dirRank=0;dirRank<candidateDirs.length;dirRank++){
    const dir=candidateDirs[dirRank];
    for(const f of listImages(dir,{recursive:false})){
      const stem=path.basename(f,path.extname(f)).trim();
      if(/sku|合图|备用|详情/iu.test(stem))continue;
      const m=stem.match(/^(主图模版|主图模板|主图[_-]?|)?([1-5])$/u);
      if(!m)continue;
      const prefix=m[1]||'';
      const idx=Number(m[2]);
      const meta=inspectLocalImage(f);
      if(Math.abs(meta.width/meta.height-1)>0.03)continue;
      const gk=`${dir}::${prefix}`;
      if(!groups.has(gk))groups.set(gk,{dirRank,prefix,byIdx:new Map()});
      const g=groups.get(gk);
      if(!g.byIdx.has(idx))g.byIdx.set(idx,f);
    }
  }
  if(!groups.size)return [];
  const ranked=[...groups.values()].sort((a,b)=>{
    const countDiff=b.byIdx.size-a.byIdx.size;
    if(countDiff!==0)return countDiff;
    const prefixScore=p=>(/模版|模板/.test(p)?30:p?20:10);
    const pDiff=prefixScore(b.prefix)-prefixScore(a.prefix);
    if(pDiff!==0)return pDiff;
    return a.dirRank-b.dirRank;
  });
  const best=ranked[0];
  return [1,2,3,4,5].filter(i=>best.byIdx.has(i)).map(i=>best.byIdx.get(i));
}

function resolveMain34(primaryPackDir,explicitFiles){
  if(Array.isArray(explicitFiles)){
    return explicitFiles.slice(0,5).map(rel=>path.isAbsolute(rel)?rel:path.join(primaryPackDir,rel));
  }
  const tierGroups=[
    [path.join(primaryPackDir,'主图','改'),path.join(primaryPackDir,'主图')],
    [
      path.join(primaryPackDir,'主图1','3.4'),
      path.join(primaryPackDir,'主图','3.4'),
      path.join(primaryPackDir,'主图1','3-4'),
      path.join(primaryPackDir,'主图','3-4'),
      path.join(primaryPackDir,'3.4'),
      path.join(primaryPackDir,'主图1'),
      path.join(primaryPackDir,'主图','750'),
      path.join(primaryPackDir,'主图1','750'),
      path.join(primaryPackDir,'750'),
    ],
    [path.join(primaryPackDir,'改'),primaryPackDir],
  ];
  const seenHash=new Set();
  const found=[];
  for(const dirs of tierGroups){
    for(const dir of dirs){
      for(const f of listImages(dir,{recursive:false})){
        const meta=inspectLocalImage(f);
        if(seenHash.has(meta.sha256))continue;
        if(Math.abs(meta.width/meta.height-0.75)<=0.03){
          seenHash.add(meta.sha256);
          found.push(f);
        }
      }
    }
    if(found.length)break;
  }
  return found.slice(0,5);
}

function buildStyleAliasSet(style,styleAliases=null){
  const set=new Set([
    ...parseStyleAliases(style||''),
    ...parseStyleAliases(styleAliases||''),
    styleKey(style||''),
  ].map(s=>String(s||'').trim().toUpperCase()).filter(Boolean));
  return set;
}

function segmentMatchesStyle(segment,aliasSet){
  if(!segment||!aliasSet.size)return false;
  const upper=segment.trim().toUpperCase();
  const segAliases=parseStyleAliases(segment);
  for(const a of aliasSet){
    if(segAliases.includes(a))return true;
    if(a.length>=3&&upper.includes(a))return true;
  }
  return false;
}

export function resolveSafeParentStyleDir({style,styleAliases=null,primaryPackDir,parentStyleDir=null}={}){
  const candidate=parentStyleDir||path.dirname(primaryPackDir);
  if(!candidate||!fs.existsSync(candidate))return null;
  const base=path.basename(path.resolve(candidate));
  if(/^\d{2,3}-{2,}/u.test(base))return null;
  const aliasSet=buildStyleAliasSet(style,styleAliases);
  if(!aliasSet.size)return null;
  return segmentMatchesStyle(base,aliasSet)?candidate:null;
}

function resolveSkuColorImages({primaryPackDir,parentStyleDir,expectedColors,colorFiles}){
  if(colorFiles&&typeof colorFiles==='object'&&!Array.isArray(colorFiles)){
    const out=[];
    for(const color of expectedColors){
      const rel=colorFiles[color];
      if(!rel)throw new Error('SKU_COLOR_IMAGE_UNRESOLVED:'+color);
      const p=path.isAbsolute(rel)?rel:path.join(primaryPackDir,rel);
      if(!fs.existsSync(p))throw new Error('SKU_COLOR_IMAGE_MISSING:'+p);
      out.push({color,path:p,provenance:'explicit'});
    }
    return {resolved:out,missing:[]};
  }
  const colorSubDirs=['颜色图','颜色','sku','SKU'];
  const primaryFiles=colorSubDirs.flatMap(sub=>listImages(path.join(primaryPackDir,sub),{recursive:false}));
  const hintFiles=[...listImages(primaryPackDir,{recursive:false}),...primaryFiles];
  const primaryByStem=new Map();
  const primaryByHash=new Map();
  for(const f of primaryFiles){
    const stem=path.basename(f,path.extname(f)).trim();
    primaryByStem.set(stem,f);
    primaryByHash.set(inspectLocalImage(f).sha256,f);
  }
  const scorePackCandidate=(stem,expectedColor)=>{
    const expPack=String(expectedColor||'').match(/(\d+)\s*(?:条|件|双)装/u)?.[1];
    const candPack=stem.match(/(\d+)\s*(?:条|件|双)装/u)?.[1];
    let s=0;
    if(stem===expectedColor)s+=100;
    if(expPack&&candPack===expPack)s+=60;
    if(expPack&&candPack&&candPack!==expPack)s-=100;
    if(/^sku$/i.test(stem))s-=50;
    return s;
  };
  // Build hash -> color map from sibling packs' color folders when filenames carry color names
  const siblingColorByHash=new Map();
  const siblingColorByName=new Map();
  for(const sib of listSiblingPackDirs(parentStyleDir,primaryPackDir)){
    for(const sub of colorSubDirs){
      for(const f of listImages(path.join(sib,sub),{recursive:false})){
        const stem=path.basename(f,path.extname(f)).trim();
        siblingColorByName.set(stem,f);
        siblingColorByHash.set(inspectLocalImage(f).sha256,stem);
      }
    }
  }

  const out=[];
  const missing=[];
  for(const color of expectedColors){
    if(primaryByStem.has(color)){
      out.push({color,path:primaryByStem.get(color),provenance:'primary'});
      continue;
    }
    // Check if any primary file matches a sibling file named <color> by SHA-256
    let matchedPrimary=null;
    for(const [h,f] of primaryByHash.entries()){
      if(siblingColorByHash.get(h)===color){matchedPrimary=f;break;}
    }
    if(matchedPrimary){
      out.push({color,path:matchedPrimary,provenance:'primary-md5-matched'});
      continue;
    }
    if(siblingColorByName.has(color)){
      out.push({color,path:siblingColorByName.get(color),provenance:'parent-fallback'});
      continue;
    }
    const expPack=String(color||'').match(/(\d+)\s*(?:条|件|双)装/u)?.[1];
    if(expPack&&primaryFiles.length){
      const scored=primaryFiles
        .map(f=>({f,stem:path.basename(f,path.extname(f)).trim()}))
        .map(x=>({...x,score:scorePackCandidate(x.stem,color)}))
        .filter(x=>x.score>0)
        .sort((a,b)=>b.score-a.score);
      if(scored.length){
        out.push({color,path:scored[0].f,provenance:'primary-pack-count-matched'});
        continue;
      }
    }
    const combinedHint=hintFiles.find(f=>{
      const stem=path.basename(f,path.extname(f)).trim();
      return /[+、,，]/u.test(stem)&&stem.includes(color);
    });
    missing.push({color,hint:combinedHint?path.basename(combinedHint):null});
  }
  return {resolved:out,missing};
}

function resolveDetailFiles(primaryPackDir,explicitFiles){
  if(Array.isArray(explicitFiles)&&explicitFiles.length){
    return explicitFiles.map(rel=>path.isAbsolute(rel)?rel:path.join(primaryPackDir,rel));
  }
  const dirs=[
    path.join(primaryPackDir,'改','images'),
    path.join(primaryPackDir,'images'),
    path.join(primaryPackDir,'详情页'),
    path.join(primaryPackDir,'详情'),
    path.join(primaryPackDir,'宝贝详情'),
    path.join(primaryPackDir,'790'),
    path.join(primaryPackDir,'750'),
  ];
  for(const dir of dirs){
    const files=listImages(dir,{recursive:false});
    if(!files.length)continue;
    const numbered=files.map(f=>{
      const stem=path.basename(f,path.extname(f));
      const m=stem.match(/(\d{1,4})$/u);
      return m?{path:f,order:Number(m[1])}:null;
    }).filter(Boolean).sort((a,b)=>a.order-b.order||a.path.localeCompare(b.path));
    if(numbered.length)return numbered.map(x=>x.path);
  }
  throw new Error('DETAIL_IMAGES_NOT_FOUND:'+primaryPackDir);
}

/**
 * Read-only static preflight for local image pack and explicit overrides before opening browser spaces.
 */
export function preflightStaticAssets({
  style=null,
  styleAliases=null,
  allowStyleDirMismatch=false,
  primaryPackDir,
  main11Files=null,
  main34Files=null,
  detailFiles=null,
  colorFiles=null,
}={}){
  requireGate(typeof primaryPackDir==='string'&&fs.existsSync(primaryPackDir),'ASSET_PRIMARY_PACK_MISSING',[primaryPackDir]);
  if(style&&!allowStyleDirMismatch){
    const aliasSet=buildStyleAliasSet(style,styleAliases);
    if(aliasSet.size){
      const resolved=path.resolve(primaryPackDir);
      const segs=[path.basename(resolved),path.basename(path.dirname(resolved))];
      requireGate(segs.some(s=>segmentMatchesStyle(s,aliasSet)),'ASSET_STYLE_DIR_MISMATCH',[style,primaryPackDir]);
    }
  }
  const resolveExplicit=rel=>path.isAbsolute(rel)?rel:path.join(primaryPackDir,rel);
  if(Array.isArray(main11Files)&&main11Files.length){
    for(const rel of main11Files){
      const p=resolveExplicit(rel);
      requireGate(fs.existsSync(p),'ASSET_OVERRIDE_FILE_MISSING',[p]);
    }
  }
  const m11=resolveMain11(primaryPackDir,main11Files);
  requireGate(m11.length>0,'MAIN11_IMAGES_NOT_FOUND',[primaryPackDir]);
  if(Array.isArray(main34Files)&&main34Files.length){
    for(const rel of main34Files){
      const p=resolveExplicit(rel);
      requireGate(fs.existsSync(p),'ASSET_OVERRIDE_FILE_MISSING',[p]);
    }
  }
  if(Array.isArray(detailFiles)&&detailFiles.length){
    for(const rel of detailFiles){
      const p=resolveExplicit(rel);
      requireGate(fs.existsSync(p),'ASSET_OVERRIDE_FILE_MISSING',[p]);
    }
  }
  const details=resolveDetailFiles(primaryPackDir,detailFiles);
  if(colorFiles&&typeof colorFiles==='object'&&!Array.isArray(colorFiles)){
    for(const rel of Object.values(colorFiles)){
      if(!rel)continue;
      const p=resolveExplicit(rel);
      requireGate(fs.existsSync(p),'ASSET_OVERRIDE_FILE_MISSING',[p]);
    }
  }
  return {ok:true,counts:{main11:m11.length,detail:details.length}};
}

/**
 * Resolve & stage all local + fallback assets for any style without hardcoded style rules.
 */
export function resolveStyleAssets({
  style,
  styleAliases=null,
  primaryPackDir,
  parentStyleDir=null,
  expectedColors=[],
  colorFiles=null,
  main11Files=null,
  main34Files=null,
  detailFiles=null,
  feishuWashLabelPath=null,
  storeDefaults={},
  runId,
  stageDir,
}={}){
  const sk=styleKey(style);
  requireGate(typeof runId==='string'&&/^[a-f0-9]{12,32}$/u.test(runId),'ASSET_RUN_ID_INVALID');
  requireGate(typeof primaryPackDir==='string'&&fs.existsSync(primaryPackDir),'ASSET_PRIMARY_PACK_MISSING',[primaryPackDir]);
  requireGate(typeof stageDir==='string'&&stageDir.trim(),'ASSET_STAGE_DIR_REQUIRED');
  fs.mkdirSync(stageDir,{recursive:true});

  const parentDir=resolveSafeParentStyleDir({style,styleAliases,primaryPackDir,parentStyleDir});
  const allowFallback=storeDefaults?.assetFallback?.allowParentStyleFallback!==false;
  const ignoreRaw=compileIgnorePatterns(storeDefaults);
  const run6=runId.slice(0,6).toUpperCase();
  const staged=[];
  const provenance={};
  const splitDir=path.join(stageDir,'_split_work');

  const pushFile=(role,order,srcPath,{color=null,sourceProvenance='primary',splitMeta=null}={})=>{
    const meta=inspectLocalImage(srcPath);
    const shortStyle=sk.slice(0,12);
    const uploadName=`${shortStyle}-${run6}-${role}-${String(order).padStart(2,'0')}-${meta.sha256.slice(0,8)}${meta.ext}`;
    requireGate(uploadName.length<=50,'ASSET_UPLOAD_NAME_TOO_LONG',[uploadName]);
    const uploadPath=path.join(stageDir,uploadName);
    fs.copyFileSync(srcPath,uploadPath);
    staged.push({
      slot:`${role}-${order}`,
      role,
      order,
      color,
      sourcePath:srcPath,
      provenance:sourceProvenance,
      uploadName,
      uploadPath,
      width:meta.width,
      height:meta.height,
      bytes:meta.bytes,
      sha256:meta.sha256,
      splitMeta,
    });
  };

  // 1. main11
  const m11=resolveMain11(primaryPackDir,main11Files);
  requireGate(m11.length>0,'MAIN11_IMAGES_NOT_FOUND',[primaryPackDir]);
  m11.forEach((p,i)=>pushFile('main11',i+1,p,{sourceProvenance:'primary'}));
  provenance.main11=m11;

  // 2. main34 (keep as many as exist, 0..5, never fail on <5)
  const m34=resolveMain34(primaryPackDir,main34Files);
  m34.forEach((p,i)=>pushFile('main34',i+1,p,{sourceProvenance:'primary'}));
  provenance.main34=m34;

  // 3. sku color images
  const {resolved:skuList,missing:missingSkuColors}=resolveSkuColorImages({primaryPackDir,parentStyleDir:parentDir,expectedColors,colorFiles});
  skuList.forEach((item,i)=>pushFile('sku',i+1,item.path,{color:item.color,sourceProvenance:item.provenance}));
  provenance.sku=skuList;
  provenance.missingSkuColors=missingSkuColors;

  // 4. transparent & whiteBg (primary -> parent/sibling fallback)
  const trCandidates=findRoleCandidates({
    nameRegex:DEFAULT_ROLES.transparent,
    primaryPackDir,
    parentStyleDir:parentDir,
    allowFallback,
    ignoreRaw,
    preferPng:true,
  });
  if(trCandidates.length){
    pushFile('transparent',1,trCandidates[0].path,{sourceProvenance:trCandidates[0].provenance});
    provenance.transparent=trCandidates[0];
  }else{
    provenance.transparent=null;
  }

  const wbCandidates=findRoleCandidates({
    nameRegex:DEFAULT_ROLES.whiteBg,
    primaryPackDir,
    parentStyleDir:parentDir,
    allowFallback,
    ignoreRaw,
    preferPng:false,
  });
  if(wbCandidates.length){
    pushFile('whiteBg',1,wbCandidates[0].path,{sourceProvenance:wbCandidates[0].provenance});
    provenance.whiteBg=wbCandidates[0];
  }else{
    provenance.whiteBg=null;
  }

  // 5. certificate / wash label (3-tier: feishu -> local/parent -> storeDefault)
  let certificateBinding=null;
  if(feishuWashLabelPath&&fs.existsSync(feishuWashLabelPath)){
    pushFile('tag',1,feishuWashLabelPath,{sourceProvenance:'feishu-wash-label'});
    const last=staged.at(-1);
    certificateBinding={mode:'uploaded',provenance:'feishu-wash-label',uploadName:last.uploadName,sourcePath:feishuWashLabelPath};
  }else{
    const wlLocal=findRoleCandidates({
      nameRegex:DEFAULT_ROLES.washLabel,
      primaryPackDir,
      parentStyleDir:parentDir,
      allowFallback,
      ignoreRaw,
    });
    if(wlLocal.length){
      pushFile('tag',1,wlLocal[0].path,{sourceProvenance:wlLocal[0].provenance});
      const last=staged.at(-1);
      certificateBinding={mode:'uploaded',provenance:wlLocal[0].provenance,uploadName:last.uploadName,sourcePath:wlLocal[0].path};
    }else if(storeDefaults?.certificate?.name&&storeDefaults?.certificate?.key){
      certificateBinding={
        mode:'store-default',
        provenance:'store-default-certificate',
        uploadRequired:false,
        ...storeDefaults.certificate,
      };
    }
  }
  provenance.certificate=certificateBinding;

  // 6. detail images (auto-split oversized height > width * 2)
  const rawDetails=resolveDetailFiles(primaryPackDir,detailFiles);
  const detailMetaList=rawDetails.map((p,i)=>({idx:i+1,path:p,...inspectLocalImage(p)}));
  const oversized=detectOversizedDetailImages(detailMetaList,2);
  const splitMap=new Map();
  const splitJobs=[];
  for(const d of oversized){
    fs.mkdirSync(splitDir,{recursive:true});
    const base=`detail-src-${String(d.idx).padStart(2,'0')}`;
    const outputs=Array.from({length:d.parts},(_,k)=>path.join(splitDir,`${base}-p${k+1}.jpg`));
    splitJobs.push({src:d.path,outputs});
    splitMap.set(d.idx,{outputs,originalHeight:d.height,parts:d.parts});
  }
  if(splitJobs.length)splitVerticalSlicesBatch(splitJobs);

  let detailOrder=0;
  for(const d of detailMetaList){
    const sp=splitMap.get(d.idx);
    if(sp){
      sp.outputs.forEach((outPath,k)=>{
        detailOrder++;
        pushFile('detail',detailOrder,outPath,{
          sourceProvenance:'primary-split',
          splitMeta:{sourceOrder:d.idx,part:k+1,totalParts:sp.parts,originalHeight:sp.originalHeight},
        });
      });
    }else{
      detailOrder++;
      pushFile('detail',detailOrder,d.path,{sourceProvenance:'primary'});
    }
  }
  if(fs.existsSync(splitDir))fs.rmSync(splitDir,{recursive:true,force:true});

  const stillOversized=staged.filter(x=>x.role==='detail'&&x.height>x.width*2);
  requireGate(!stillOversized.length,'DETAIL_ASPECT_RATIO_EXCEEDED',stillOversized.map(x=>x.slot));

  const names=staged.map(x=>x.uploadName);
  requireGate(new Set(names).size===staged.length,'ASSET_UPLOAD_NAME_CONFLICT');

  // 7. sizeChartCandidates
  const explicitSizeImgs=findRoleCandidates({
    nameRegex:DEFAULT_ROLES.sizeChart,
    primaryPackDir,
    parentStyleDir:parentDir,
    allowFallback,
    ignoreRaw,
  }).map(x=>x.path);

  const assetAudit={green:[],yellow:[],red:[]};
  assetAudit.green.push({scope:'asset',key:'main11',label:'1:1 主图',value:m11.length,reason:'resolved-main11'});
  if(m34.length){
    assetAudit.green.push({scope:'asset',key:'main34',label:'3:4 主图',value:m34.length,reason:'resolved-main34'});
  }else{
    assetAudit.yellow.push({scope:'asset',key:'main34',label:'3:4 主图',value:0,reason:'missing-34-left-blank'});
  }
  for(const item of skuList){
    if(item.provenance==='primary'||item.provenance==='explicit'||item.provenance==='primary-md5-matched'){
      assetAudit.green.push({scope:'asset',key:`sku:${item.color}`,label:`SKU图(${item.color})`,value:path.basename(item.path),reason:item.provenance});
    }else{
      assetAudit.yellow.push({scope:'asset',key:`sku:${item.color}`,label:`SKU图(${item.color})`,value:path.basename(item.path),reason:item.provenance});
    }
  }
  for(const item of missingSkuColors){
    assetAudit.red.push({
      scope:'asset',
      key:`sku:${item.color}`,
      label:`SKU图(${item.color})`,
      value:null,
      reason:'missing-sku-color-image-left-blank',
      hint:item.hint||null,
    });
  }
  if(!provenance.transparent){
    assetAudit.yellow.push({scope:'asset',key:'transparent',label:'透明图',value:0,reason:'missing-transparent-left-blank'});
  }
  if(!provenance.whiteBg){
    assetAudit.yellow.push({scope:'asset',key:'whiteBg',label:'白底图',value:0,reason:'missing-whiteBg-left-blank'});
  }

  return {
    style:sk,
    runId,
    run6,
    primaryPackDir,
    parentStyleDir:parentDir,
    stageDir,
    totalUploadCount:staged.length,
    counts:{
      main11:staged.filter(x=>x.role==='main11').length,
      main34:staged.filter(x=>x.role==='main34').length,
      sku:staged.filter(x=>x.role==='sku').length,
      transparent:staged.filter(x=>x.role==='transparent').length,
      whiteBg:staged.filter(x=>x.role==='whiteBg').length,
      tag:staged.filter(x=>x.role==='tag').length,
      detail:staged.filter(x=>x.role==='detail').length,
    },
    splitSourceCount:splitJobs.length,
    certificateBinding,
    provenance,
    assetAudit,
    sizeChartCandidates:{
      namedFiles:explicitSizeImgs,
      detailSourceFiles:rawDetails,
    },
    assets:staged,
  };
}

/**
 * Discover a style's image pack directory across messy V-drive roots.
 * Does NOT blacklist 000---------未完成-------- (only lowers tie-breaker priority).
 */
export function discoverStylePackDir(imageRoots=[],styleOrAliases='',{categoryHint=null,blacklistDirs=DEFAULT_BLACKLIST_DIRS}={}){
  const aliases=parseStyleAliases(styleOrAliases);
  if(!aliases.length)return {matchedDir:null,parentStyleDir:null,tier:null,isUnfinished:false,alternates:[],audit:[]};
  const aliasSet=new Set(aliases);
  const candidates=[];

  const scoreFolderName=(name)=>{
    const upper=name.trim().toUpperCase();
    if(aliasSet.has(upper))return {tier:1,score:100,matchedAlias:upper};
    // Alias with suffix/brackets e.g. 8063通标, 0807#, 3009（L1009）
    const folderAliases=parseStyleAliases(name);
    for(const a of aliases){
      if(folderAliases.includes(a)&&!/[+、,，]/u.test(name)){
        return {tier:2,score:80,matchedAlias:a};
      }
    }
    // Multi-style bundle folder e.g. 21310+21320+V1+...
    if(/[+、,，\s]/u.test(name)){
      for(const a of aliases){
        if(folderAliases.includes(a))return {tier:3,score:60,matchedAlias:a};
      }
    }
    return null;
  };

  for(const root of imageRoots){
    if(!root||!fs.existsSync(root))continue;
    const walk=(dir,depth,inUnfinished)=>{
      let entries;
      try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{return;}
      for(const e of entries){
        if(!e.isDirectory()||e.isSymbolicLink())continue;
        if(blacklistDirs.some(rx=>rx.test(e.name)))continue;
        const full=path.join(dir,e.name);
        const nowUnfinished=inUnfinished||UNFINISHED_DIR_RX.test(e.name);
        const hit=scoreFolderName(e.name);
        if(hit){
          let score=hit.score;
          if(categoryHint&&full.includes(categoryHint))score+=15;
          if(nowUnfinished)score-=10;
          candidates.push({
            path:full,
            parentDir:dir,
            tier:hit.tier,
            score,
            matchedAlias:hit.matchedAlias,
            isUnfinished:nowUnfinished,
          });
        }
        if(depth<2)walk(full,depth+1,nowUnfinished);
      }
    };
    walk(root,0,UNFINISHED_DIR_RX.test(path.basename(root)));
  }

  candidates.sort((a,b)=>b.score-a.score||a.path.localeCompare(b.path));
  const best=candidates[0]||null;
  return {
    matchedDir:best?.path||null,
    parentStyleDir:best?.parentDir||null,
    tier:best?.tier||null,
    isUnfinished:!!best?.isUnfinished,
    alternates:candidates.slice(1).map(c=>c.path),
    audit:candidates,
  };
}
