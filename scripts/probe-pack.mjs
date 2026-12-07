import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {inspectLocalImage} from './v3-asset-resolver.mjs';

const IMAGE_EXT=/\.(png|jpe?g|webp)$/i;
const DEFAULT_NOISE_PATTERNS=[
  /^0U4A/i,
  /^IMG_/i,
  /^DSC/i,
  /^_MG_/i,
  /副本/u,
  /微信图片/u,
  /截屏|截图|Screenshot/iu,
];

const VERSION_MARKERS=new Set(['主图','主图1','800','3.4','3-4','images','详情','详情页','宝贝详情','sku','SKU','颜色图','改']);

function isNoiseFile(fileName){
  return DEFAULT_NOISE_PATTERNS.some(rx=>rx.test(fileName));
}

function listAllFiles(dir,{maxDepth=3}={}){
  const files=[];
  let ignoredNoiseCount=0;
  const walk=(cur,depth)=>{
    let entries;
    try{entries=fs.readdirSync(cur,{withFileTypes:true});}catch{return;}
    for(const e of entries){
      if(e.isSymbolicLink())continue;
      const full=path.join(cur,e.name);
      if(e.isDirectory()){
        if(depth<maxDepth)walk(full,depth+1);
      }else if(e.isFile()&&IMAGE_EXT.test(e.name)){
        if(isNoiseFile(e.name)){
          ignoredNoiseCount++;
          continue;
        }
        files.push(full);
      }
    }
  };
  walk(dir,0);
  return {files,ignoredNoiseCount};
}

function detectVersionSubdirs(targetDir){
  const candidates=[];
  let entries;
  try{entries=fs.readdirSync(targetDir,{withFileTypes:true});}catch{return candidates;}
  for(const e of entries){
    if(!e.isDirectory()||e.isSymbolicLink())continue;
    if(VERSION_MARKERS.has(e.name))continue;
    const subPath=path.join(targetDir,e.name);
    let subEntries;
    try{subEntries=fs.readdirSync(subPath,{withFileTypes:true});}catch{continue;}
    const hasMarker=subEntries.some(se=>se.isDirectory()&&VERSION_MARKERS.has(se.name));
    const {files}=listAllFiles(subPath,{maxDepth:2});
    if(hasMarker||files.length>=3){
      candidates.push({
        name:e.name,
        path:subPath,
        hasMarker,
        imageCount:files.length,
      });
    }
  }
  return candidates;
}

/**
 * Read-only image pack probe for preflight inspection before running listing trials.
 */
export function probePackDirectory(targetDir,{maxDepth=3}={}){
  if(!targetDir||!fs.existsSync(targetDir)){
    throw new Error('PROBE_DIR_NOT_FOUND:'+String(targetDir||''));
  }
  const absDir=path.resolve(targetDir);
  const candidateVersionDirs=detectVersionSubdirs(absDir);
  const multiVersionWarning=candidateVersionDirs.length>=2;
  const {files,ignoredNoiseCount}=listAllFiles(absDir,{maxDepth});

  const main11=[];
  const main34=[];
  const skuColors=[];
  const detailDirsSet=new Set();
  const transparent=[];
  const whiteBg=[];
  const washLabel=[];
  const sizeChart=[];
  const warnings=[];

  if(multiVersionWarning){
    warnings.push(`检测到 ${candidateVersionDirs.length} 个独立套图版本目录，请人工选定单一版本作为 primaryPackDir，避免混图。`);
  }

  for(const f of files){
    const rel=path.relative(absDir,f).replace(/\\/g,'/');
    const base=path.basename(f);
    const stem=path.basename(f,path.extname(f)).trim();
    const parts=rel.split('/');
    const parentName=parts.length>=2?parts[parts.length-2]:'';

    if(/^(颜色图|sku)$/iu.test(parentName)){
      skuColors.push({rel,name:base,stem,numericOnly:/^\d+$/u.test(stem)});
    }
    if(/^(images|详情|详情页|宝贝详情)$/iu.test(parentName)){
      detailDirsSet.add(parts.slice(0,-1).join('/')||'.');
    }
    if(/透明/u.test(base))transparent.push(rel);
    if(/白底/u.test(base))whiteBg.push(rel);
    if(/洗水|水洗|吊牌|合格证/u.test(base))washLabel.push(rel);
    if(/尺码|size/iu.test(base))sizeChart.push(rel);

    if(/^(?:主图)?[1-5]$/u.test(stem)||/^(主图|主图1|800|3\.4|3-4|改)$/iu.test(parentName)){
      try{
        const meta=inspectLocalImage(f);
        const ratio=meta.width/meta.height;
        if(Math.abs(ratio-1)<=0.03){
          main11.push({rel,width:meta.width,height:meta.height});
        }else if(Math.abs(ratio-0.75)<=0.03){
          main34.push({rel,width:meta.width,height:meta.height});
        }
      }catch{
        // Ignore unreadable/corrupt image header in read-only probe
      }
    }
  }

  const numericSkuColors=skuColors.filter(x=>x.numericOnly);
  if(numericSkuColors.length){
    warnings.push('颜色图目录存在纯数字命名图片，请在 overrides.colorFiles 中显式映射 ERP 颜色名。');
  }
  if(!sizeChart.length){
    warnings.push('未发现明显尺码表图片，若飞书/表格无工艺尺寸，请确认 imagePackSizeData。');
  }

  return {
    ok:true,
    targetDir:absDir,
    multiVersionWarning,
    candidateVersionDirs,
    ignoredNoiseCount,
    totalImages:files.length,
    candidates:{
      main11,
      main34,
      skuColors,
      detailDirs:[...detailDirsSet],
      transparent,
      whiteBg,
      washLabel,
      sizeChart,
    },
    warnings,
  };
}

function parseArgs(argv){
  const out={};
  for(let i=0;i<argv.length;i++){
    const a=argv[i];
    if(a==='--dir')out.dir=argv[++i];
    else if(a==='--max-depth')out.maxDepth=Number(argv[++i]);
  }
  return out;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const args=parseArgs(process.argv.slice(2));
  if(!args.dir){
    console.error(JSON.stringify({ok:false,error:'PROBE_DIR_REQUIRED',usage:'node scripts/probe-pack.mjs --dir <path>'}));
    process.exitCode=1;
  }else{
    try{
      const res=probePackDirectory(args.dir,{maxDepth:Number.isFinite(args.maxDepth)?args.maxDepth:3});
      console.log(JSON.stringify(res,null,2));
    }catch(err){
      console.error(JSON.stringify({ok:false,error:err?.message||String(err)}));
      process.exitCode=1;
    }
  }
}
