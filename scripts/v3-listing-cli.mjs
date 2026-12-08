import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {CATEGORY_URL,MATERIAL_URL,ERP_URL,exactUnsubmittedListing} from './v3-ego-bootstrap.mjs';
import {resolveStyleAssets,preflightStaticAssets} from './v3-asset-resolver.mjs';
import {readUnifiedErpStock} from './v3-erp-stock-unified.mjs';
import {buildListingSpec} from './v3-spec-builder.mjs';
import {executeListingSpecOnOpenPages,scopedPaths,readCheckpoint,writeCheckpoint,isAlreadyOnTargetEditor} from './v3-listing-engine.mjs';
import {mergeProfileAndRules,validateSkillConfig} from './validate-config.mjs';

const SKILL_ROOT=path.resolve(fileURLToPath(new URL('..',import.meta.url)));

function loadMergedRules(profileFile,rulesFile){
  const pPath=profileFile?fileURLToPath(profileFile instanceof URL?profileFile:new URL(profileFile,import.meta.url)):path.join(SKILL_ROOT,'config','store-profile.json');
  if(!fs.existsSync(pPath))throw new Error('CONFIG_PROFILE_MISSING:'+pPath);
  const profile=JSON.parse(fs.readFileSync(pPath,'utf8'));
  let rules={};
  const rPath=rulesFile?fileURLToPath(rulesFile instanceof URL?rulesFile:new URL(rulesFile,import.meta.url)):path.join(SKILL_ROOT,'config','rules.json');
  if(fs.existsSync(rPath))rules=JSON.parse(fs.readFileSync(rPath,'utf8'));
  const check=validateSkillConfig({profile,rules,offline:true});
  if(!check.ok)throw new Error(check.errors[0]?.code+':'+JSON.stringify(check.errors));
  return mergeProfileAndRules(profile,rules);
}

/**
 * End-to-end universal runner:
 * 1) Open Ego TaskSpace (p1 Qianniu, p2 Material, p3 ERP)
 * 2) Read live ERP stock (single or combo with sub-warehouse fallback)
 * 3) Resolve local + parent-fallback + store-default assets
 * 4) Build standardized ListingSpec v4 from Feishu + ERP + assets + size data
 * 5) Execute ListingSpec on Qianniu publish editor (never save/warehouse/publish)
 */
export async function runUniversalListingFromParams(api,{
  feishuRecord,
  primaryPackDir,
  parentStyleDir=null,
  qianniuStyle,
  erpQueryStyle=qianniuStyle,
  packMode='single',
  packCount=null,
  warehouseName=null,
  price=null,
  title=null,
  shoppingTitle=null,
  overrides={},
  imagePackSizeData=null,
  detailCopyText=null,
  feishuWashLabelPath=null,
  categorySchemaDir=path.join(SKILL_ROOT,'config','category-schemas'),
  runId=randomUUID().replaceAll('-','').slice(0,12),
  resumeRunId=null,
  reuseUploadRunId=null,
  stopAfterStage=null,
  profileFile=null,
  rulesFile=null,
  workDir=null,
  outputDir=null,
}={}){
  const RULES=loadMergedRules(profileFile,rulesFile);
  const resolvedWarehouse=warehouseName||(RULES.erp?.warehouse?`${RULES.erp.warehouse}${RULES.erp.warehouseSuffix||'（本仓）'}`:null);
  if(!resolvedWarehouse)throw new Error('CONFIG_ERP_WAREHOUSE_REQUIRED');
  const startedAt=Date.now();
  const effectiveRunId=resumeRunId||runId;
  const fullRunId=effectiveRunId.padEnd(32,'0').slice(0,32);
  const paths=scopedPaths(qianniuStyle,effectiveRunId,{workDir,outputDir});
  const stageDir=path.join(paths.runDir,'upload');
  const erpStockFile=path.join(paths.runDir,'erp-stock.json');

  const existingCp=resumeRunId?readCheckpoint(paths.checkpointFile):null;
  if(resumeRunId&&!existingCp)throw new Error('ENGINE_RESUME_CHECKPOINT_MISSING:'+resumeRunId);
  const mergedOverrides={...(RULES.overrides?.[qianniuStyle]||{}),...(overrides||{})};
  if(!(existingCp&&fs.existsSync(paths.specFile))){
    preflightStaticAssets({
      style:qianniuStyle,
      styleAliases:feishuRecord?.['款号']||null,
      allowStyleDirMismatch:!!mergedOverrides.allowStyleDirMismatch,
      primaryPackDir,
      main11Files:mergedOverrides.main11Files||null,
      main34Files:mergedOverrides.main34Files||null,
      detailFiles:mergedOverrides.detailFiles||null,
      colorFiles:mergedOverrides.colorFiles||null,
    });
  }

  const date=new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Shanghai'}).format(new Date());
  let spaceName=existingCp?.spaceName||`${qianniuStyle} ${packMode==='single'?'单件':'组合'}试填 ${date} ${effectiveRunId}`;
  const spaces=await api.listTaskSpaces();

  let task,p,m=null,e=null,reconnected=false;
  if(existingCp){
    const matchSpace=spaces.find(x=>x.id===existingCp.spaceId&&x.name===existingCp.spaceName);
    if(matchSpace){
      if(matchSpace.ownership!=='agent')throw new Error('ENGINE_RESUME_SPACE_NOT_AGENT:'+matchSpace.id);
      task=await api.taskSpace(matchSpace.id);
      p=task.page('p1');
      reconnected=true;
      console.log(JSON.stringify({stage:'workspaceReconnected',spaceId:task.spaceId,spaceName,completedStages:existingCp.completedStages||[]}));
    }else{
      spaceName=`${qianniuStyle} ${packMode==='single'?'单件':'组合'}续填 ${date} ${effectiveRunId}`;
      task=await api.taskSpace(spaceName);
      p=task.page('p1');m=await task.newPage();
      console.log(JSON.stringify({stage:'workspaceFallbackNew',spaceId:task.spaceId,spaceName,previousSpaceId:existingCp.spaceId}));
    }
  }else{
    if(spaces.some(x=>x.name===spaceName))throw new Error('ENGINE_RUN_ALREADY_EXISTS');
    task=await api.taskSpace(spaceName);
    p=task.page('p1');m=await task.newPage();e=await task.newPage();
    console.log(JSON.stringify({stage:'workspace',spaceId:task.spaceId,spaceName,qianniuStyle,packMode}));
  }

  const spaceId=task.spaceId;
  const ctrl=async()=>{
    const rows=(await api.listTaskSpaces()).filter(x=>x.id===spaceId||x.name===spaceName);
    if(rows.length!==1||rows[0].id!==spaceId||rows[0].ownership!=='agent')throw new Error('WORKSPACE_CONTROL_CHANGED');
  };

  try{
    let hasErp=!!existingCp&&fs.existsSync(erpStockFile);
    let hasUpload=!!existingCp&&fs.existsSync(paths.uploadReceiptFile);
    if(!existingCp&&reuseUploadRunId){
      const srcPaths=scopedPaths(qianniuStyle,reuseUploadRunId,{workDir,outputDir});
      const srcErpFile=path.join(srcPaths.runDir,'erp-stock.json');
      if(fs.existsSync(srcPaths.uploadReceiptFile)){
        fs.copyFileSync(srcPaths.uploadReceiptFile,paths.uploadReceiptFile);
        hasUpload=true;
        console.log(JSON.stringify({stage:'uploadReusedFromRun',fromRunId:reuseUploadRunId}));
      }
      if(fs.existsSync(srcErpFile)){
        fs.copyFileSync(srcErpFile,erpStockFile);
        hasErp=true;
        console.log(JSON.stringify({stage:'erpReusedFromRun',fromRunId:reuseUploadRunId}));
      }
    }
    const navJobs=[];
    const curPUrl=reconnected?await p.url().catch(()=>''):'';
    const curPEpoch=reconnected?await p.evaluate(()=>performance.timeOrigin).catch(()=>null):null;
    const curPOuterId=reconnected?await p.evaluate(()=>document.querySelector('#sell-field-outerId input:not([type])')?.value||'').catch(()=>''):'';
    const pOnTargetEditor=reconnected&&isAlreadyOnTargetEditor({
      url:curPUrl,
      leafId:existingCp?.leafId||null,
      qianniuStyle,
      curEpoch:curPEpoch,
      checkpointEpoch:existingCp?.editorEpoch??null,
      curOuterId:curPOuterId,
      resumed:true,
    });
    if(!pOnTargetEditor)navJobs.push(p.goto(CATEGORY_URL,{waitUntil:'domcontentloaded',timeout:12000}));
    if(!hasUpload){
      if(!m)m=await task.newPage();
      navJobs.push(m.goto(MATERIAL_URL,{waitUntil:'domcontentloaded',timeout:12000}));
    }
    if(!hasErp){
      if(!e)e=await task.newPage();
      navJobs.push(e.goto(ERP_URL,{waitUntil:'domcontentloaded',timeout:12000}));
    }
    if(navJobs.length)await Promise.all(navJobs);

    let erpStock;
    if(hasErp){
      erpStock=JSON.parse(fs.readFileSync(erpStockFile,'utf8'));
      console.log(JSON.stringify({stage:'erpReused',rows:erpStock.rows?.length??0}));
    }else{
      erpStock=await readUnifiedErpStock(e,{
        task,
        queryStyle:erpQueryStyle,
        packMode,
        packCount,
        warehouseName:resolvedWarehouse,
        assertControl:ctrl,
        report:ev=>console.log(JSON.stringify({stage:'erp',...ev})),
      });
      fs.writeFileSync(erpStockFile,JSON.stringify(erpStock,null,2),'utf8');
      if(!erpStock.rows.length){
        const mismatchCount=(erpStock.excludedComboRows?.length??0)+(erpStock.excludedRows?.filter?.(r=>r.reason==='single-pack-excluded-in-combo-mode'||r.reason==='pack-count-mismatch').length??0);
        if((erpStock.rawRowCount??0)>0&&mismatchCount>0){
          throw new Error(`ENGINE_ERP_PACK_MODE_MISMATCH:${erpQueryStyle}:requested=${packMode}:excluded=${mismatchCount}`);
        }
        throw new Error('ENGINE_ERP_NO_ROWS:'+erpQueryStyle);
      }
    }

    let spec,existingUploadReceipt=null;
    if(existingCp&&fs.existsSync(paths.specFile)){
      spec=JSON.parse(fs.readFileSync(paths.specFile,'utf8'));
      console.log(JSON.stringify({stage:'specReused',specFile:paths.specFile}));
    }else{
      const expectedColors=[...new Set(erpStock.rows.map(r=>r.color))];
      const resolvedAssets=resolveStyleAssets({
        style:qianniuStyle,
        styleAliases:feishuRecord?.['款号']||null,
        primaryPackDir,
        parentStyleDir:parentStyleDir||null,
        expectedColors,
        colorFiles:mergedOverrides.colorFiles||null,
        main11Files:mergedOverrides.main11Files||null,
        main34Files:mergedOverrides.main34Files||null,
        detailFiles:mergedOverrides.detailFiles||null,
        feishuWashLabelPath,
        storeDefaults:RULES.storeDefaults,
        runId:fullRunId,
        stageDir,
      });
      console.log(JSON.stringify({stage:'assetsResolved',counts:resolvedAssets.counts,certificate:resolvedAssets.certificateBinding?.mode}));

      spec=buildListingSpec({
        feishuRecord,
        erpStock,
        resolvedAssets,
        rules:RULES,
        overrides:mergedOverrides,
        imagePackSizeData,
        packMode,
        qianniuStyle,
        price,
        title,
        shoppingTitle,
        detailCopyText,
      });
    }

    if(hasUpload){
      existingUploadReceipt=JSON.parse(fs.readFileSync(paths.uploadReceiptFile,'utf8'));
    }

    const receipt=await executeListingSpecOnOpenPages({
      task,
      p,
      m,
      ctrl,
      spec,
      runId:effectiveRunId,
      paths,
      spaceName,
      startedAt,
      autoFinish:false,
      checkpoint:existingCp,
      checkpointFile:paths.checkpointFile,
      existingUploadReceipt,
      stopAfterStage:stopAfterStage||null,
      resumed:!!resumeRunId,
      categorySchemaDir,
    });
    return receipt;
  }catch(err){
    const latestCp=readCheckpoint(paths.checkpointFile);
    const hasProgress=!!(latestCp&&Array.isArray(latestCp.completedStages)&&latestCp.completedStages.length>0);
    if(latestCp){
      latestCp.status='failed';
      latestCp.lastError=err?.message||String(err);
      latestCp.updatedAt=new Date().toISOString();
      writeCheckpoint(paths.checkpointFile,latestCp);
    }
    let spaceAutoClosed=false;
    if(!reconnected&&!hasProgress&&task){
      try{
        if(typeof task.finish==='function')await task.finish({keep:[]});
        else if(typeof task.close==='function')await task.close();
        spaceAutoClosed=true;
      }catch{}
    }
    console.log(JSON.stringify({
      stage:'UNIVERSAL_CLI_ERROR',
      message:err?.message||String(err),
      code:err?.code||null,
      spaceId,
      spaceAutoClosed,
      runId:effectiveRunId,
      resumeHint:hasProgress?`-ResumeRunId ${effectiveRunId}`:null,
    }));
    throw err;
  }
}
