import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {enterBlankEditor,probePublishPageLayout,probeSizeChartAfterFillingSize,scanCategoryAttributesOnPage} from './v3-listing-engine.mjs';
import {loadCategorySchema,saveCategorySchema} from './v3-category-schema.mjs';

const HERE=path.dirname(fileURLToPath(import.meta.url));
const VAULT_ROOT=path.resolve(HERE,'../../..');
const SUMMARY_FILE=path.join(VAULT_ROOT,'98_Temp/feishu-category-summary.json');
const SCHEMA_DIR=path.resolve(HERE,'../config/category-schemas');
const PROFILE_FILE=path.resolve(HERE,'../config/store-profile.json');
const RESULTS_FILE=path.join(VAULT_ROOT,'98_Temp/category-probe-results.json');

export async function runCategoryProbe({listTaskSpaces,taskSpace},{onlyLabels=null}={}){
  const summary=JSON.parse(fs.readFileSync(SUMMARY_FILE,'utf8'));
  const allTargets=summary.unambiguous||[];
  const targets=Array.isArray(onlyLabels)&&onlyLabels.length
    ?allTargets.filter(c=>onlyLabels.includes(c.label))
    :allTargets;
  const ts=new Date().toISOString().slice(11,19).replace(/:/g,'');
  const spaceName=`类目布局与属性扫描 ${ts}`;
  const t=await taskSpace(spaceName);
  const p=t.page('p1');
  const ctrl=async()=>{};

  const results=[];
  try{
    for(const cat of targets){
      const started=Date.now();
      const sampleStyle=String(cat.sampleStyle||'PROBE001').replace(/[^A-Za-z0-9]/g,'')||'PROBE001';
      const profile=fs.existsSync(PROFILE_FILE)?JSON.parse(fs.readFileSync(PROFILE_FILE,'utf8')):{};
      const meta={
        storeName:profile.store||'REPLACE_WITH_STORE_NAME',
        brand:profile.brand||profile.storeDefaults?.brand||'REPLACE_WITH_BRAND',
        qianniuStyle:sampleStyle,
        leafId:null,
        categoryLabel:cat.label,
        categorySearchKeyword:cat.searchKeyword||cat.label,
        categoryPath:cat.categoryPath||null,
      };
      try{
        await p.goto('https://sell.publish.tmall.com/tmall/ai/category.htm',{waitUntil:'domcontentloaded',timeout:25000});
        const curUrl=await p.url().catch(()=>'');
        if(curUrl.includes('login')||curUrl.includes('passport')){
          throw new Error('QIANNIU_LOGIN_REQUIRED');
        }
        const entered=await enterBlankEditor({p,task:t,ctrl,meta});
        const catId=entered.leafId;
        const existing=loadCategorySchema(SCHEMA_DIR,catId);
        let schema=null;
        let schemaPath=null;
        let layout=null;
        if(existing&&existing.schemaVersion>=2&&Array.isArray(existing.fields)&&existing.fields.length>0){
          layout=await probePublishPageLayout(p);
          const sizeChart=await probeSizeChartAfterFillingSize(p,layout);
          layout.hasSizeMapping=Boolean(sizeChart.hasSizeChart);
          schema={
            ...existing,
            layout:{...(existing.layout||{}),...layout},
            sizeChart,
            capturedAt:new Date().toISOString(),
          };
          schemaPath=saveCategorySchema(SCHEMA_DIR,catId,schema);
        }else{
          const scanned=await scanCategoryAttributesOnPage(p,{
            leafId:catId,
            categoryLabel:cat.label,
            categorySchemaDir:SCHEMA_DIR,
            includeOptional:true,
            fullScroll:true,
          });
          schema=scanned.schema;
          layout=schema.layout||await probePublishPageLayout(p);
          const sizeChart=await probeSizeChartAfterFillingSize(p,layout);
          layout.hasSizeMapping=Boolean(sizeChart.hasSizeChart);
          schema.layout=layout;
          schema.sizeChart=sizeChart;
          schemaPath=saveCategorySchema(SCHEMA_DIR,catId,schema);
        }
        const requiredCount=schema.fields.filter(f=>f.required).length;
        const longFields=schema.fields
          .filter(f=>Array.isArray(f.options)&&f.options.length>=15)
          .map(f=>({label:f.label,key:f.key,count:f.options.length}));
        const entry={
          status:'ok',
          label:cat.label,
          feishuCount:cat.count,
          catId,
          categoryPathText:schema.categoryPathText||schema.layout?.categoryPathText||null,
          layout:schema.layout,
          sizeChart:schema.sizeChart||null,
          fieldCount:schema.fields.length,
          requiredCount,
          longFields,
          schemaPath,
          elapsedMs:Date.now()-started,
        };
        results.push(entry);
        console.log(JSON.stringify({stage:'probeCatDone',label:cat.label,catId,hasSizeChart:entry.sizeChart?.hasSizeChart,sizeRequired:entry.sizeChart?.required,cols:entry.sizeChart?.modal?.columns?.map(c=>c.name),fieldCount:entry.fieldCount,ms:entry.elapsedMs}));
      }catch(err){
        const msg=String(err?.message||err);
        results.push({
          status:'skipped',
          label:cat.label,
          feishuCount:cat.count,
          error:msg,
          elapsedMs:Date.now()-started,
        });
        console.log(JSON.stringify({stage:'probeCatSkipped',label:cat.label,error:msg,ms:Date.now()-started}));
        if(msg.includes('QIANNIU_LOGIN_REQUIRED')||msg.includes('CAPTCHA'))break;
      }
    }
  }finally{
    await t.finish().catch(()=>t.close?.()).catch(()=>{});
  }

  let mergedResults=results;
  if(Array.isArray(onlyLabels)&&onlyLabels.length&&fs.existsSync(RESULTS_FILE)){
    try{
      const prev=JSON.parse(fs.readFileSync(RESULTS_FILE,'utf8'));
      const byLabel=new Map((prev.results||[]).map(r=>[r.label,r]));
      for(const r of results)byLabel.set(r.label,r);
      mergedResults=[...byLabel.values()];
    }catch{}
  }

  const out={
    probedAt:new Date().toISOString(),
    spaceId:t.id,
    spaceName,
    totalTargets:mergedResults.length,
    okCount:mergedResults.filter(r=>r.status==='ok').length,
    skippedCount:mergedResults.filter(r=>r.status!=='ok').length,
    results:mergedResults,
  };
  fs.writeFileSync(RESULTS_FILE,JSON.stringify(out,null,2),'utf8');
  return out;
}
