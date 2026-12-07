import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validateListingSpecForEngine,
  writeCheckpoint,
  readCheckpoint,
  ALL_BRA_FIELDS,
  fillBraAttributesResilient,
  auditRequiredBlankInDom,
} from '../v3-listing-engine.mjs';
import {inspectPhotoFrames} from '../v3-media-picker-helpers.mjs';

test('validateListingSpecForEngine rejects invalid schemaVersion or empty SKUs',()=>{
  assert.throws(()=>validateListingSpecForEngine({schemaVersion:3}),/ENGINE_SPEC_SCHEMA_INVALID/);
  assert.throws(()=>validateListingSpecForEngine({
    schemaVersion:4,
    meta:{qianniuStyle:'ST001',storeName:'示例店铺',leafId:'50008881'},
    basic:{title:'test',outerId:'ST001',price:298},
    skus:{rows:[]},
    media:{uploadAssets:[]},
  }),/ENGINE_SPEC_SKUS_EMPTY/);
});

test('validateListingSpecForEngine accepts valid v4 ListingSpec',()=>{
  assert.equal(validateListingSpecForEngine({
    schemaVersion:4,
    meta:{qianniuStyle:'ST001',storeName:'示例店铺',leafId:'50008881'},
    basic:{title:'test',outerId:'ST001',price:298},
    skus:{rows:[{color:'黑色',size:'S',code:'ST001-B01-S',available:10}]},
    media:{uploadAssets:[]},
  }),true);
});

test('ALL_BRA_FIELDS includes all 26 writable bra attribute fields (including liningMaterial, cupOuterMaterial, sewingProcess)',()=>{
  for(const k of ['wire','cup','shoulder','detail','functions','mall','season','tagPrice','liningMaterial','cupOuterMaterial','sewingProcess','moldCupFabric','applicableAge','series']){
    assert.ok(ALL_BRA_FIELDS[k],`Missing field ${k}`);
  }
});

test('writeCheckpoint and readCheckpoint persist and restore stage state atomically',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qn-cp-'));
  const cpFile=path.join(tmp,'checkpoint.json');
  const state={runId:'abc123def456',spaceId:99,completedStages:['media_uploaded','attributes_filled'],status:'paused_at_stage'};
  writeCheckpoint(cpFile,state);
  const loaded=readCheckpoint(cpFile);
  assert.deepEqual(loaded,state);
  fs.rmSync(tmp,{recursive:true,force:true});
});

test('fillBraAttributesResilient skips dropdown click when remaining values are known option-not-found',async()=>{
  let clickCalls=0;
  const mockPage={
    async evaluate(fn,arg){
      const src=String(fn);
      if(src.includes('!!document.querySelector'))return true;
      if(src.includes('scrollIntoView'))return undefined;
      if(arg?.fSel?.includes(ALL_BRA_FIELDS.functions.fieldId))return ['无痕'];
      return null;
    },
    async click(){
      clickCalls++;
      throw new Error('should not click dropdown for known missing values');
    },
  };
  const res=await fillBraAttributesResilient({
    p:mockPage,
    attributes:{functions:['无痕','舒适'],sewingProcess:'无车缝'},
    previouslySkipped:[
      {key:'functions',value:'舒适',reason:'option-not-found'},
      {key:'sewingProcess',value:'无车缝',reason:'option-not-found'},
    ],
  });
  assert.equal(clickCalls,0);
  assert.deepEqual(res.applied,{functions:['无痕']});
  assert.deepEqual(res.skipped,[
    {key:'functions',value:'舒适',reason:'option-not-found'},
    {key:'sewingProcess',value:'无车缝',reason:'option-not-found'},
  ]);
});

test('v3-listing-engine defaults certificate binding to snapshot proxy and reuses attributes on sameEditorSession resume',()=>{
  const src=fs.readFileSync(new URL('../v3-listing-engine.mjs',import.meta.url),'utf8');
  assert.ok(!src.includes('for(let certTry=0;certTry<2;certTry++)'));
  assert.ok(src.includes("if(prop==='label')return null;"));
  assert.ok(src.includes("sameEditorSession&&completedStages.has('attributes_filled')&&checkpoint?.attributesApplied"));
});

test('fillBraAttributesResilient applies requiredFallbacks when all primary options are option-not-found',async()=>{
  let currentValue=null;
  const mockPage={
    async evaluate(fn,arg){
      const src=String(fn);
      if(src.includes('!!document.querySelector'))return true;
      if(src.includes('scrollIntoView'))return undefined;
      if(arg?.fSel?.includes(ALL_BRA_FIELDS.functions.fieldId))return currentValue;
      if(src.includes('markVisibleAttributePopup')||arg?.option==='.options-item'){
        return {panels:1,found:arg?.value==='无痕'?1:0,search:false};
      }
      if(src.includes('exactAttributeOptionState'))return {selected:false,disabled:false};
      return null;
    },
    async waitForFunction(){return true;},
    async click(sel){
      if(String(sel).includes('"无痕"'))currentValue=['无痕'];
    },
  };
  const res=await fillBraAttributesResilient({
    p:mockPage,
    attributes:{functions:['舒适','防下垂']},
    previouslySkipped:[{key:'functions',value:'舒适',reason:'option-not-found'}],
    requiredFallbacks:{functions:['无痕']},
  });
  assert.deepEqual(res.applied,{functions:['无痕']});
  assert.deepEqual(res.fallbacksApplied,[{key:'functions',value:['无痕'],reason:'required-fallback-applied'}]);
});

test('auditRequiredBlankInDom recognizes checked radio inputs and saved size-chart state',()=>{
  const prevDoc=globalThis.document;
  const prevGetCS=globalThis.getComputedStyle;
  try{
    const mkEl=({id='',cls='',txt='',attrs={},children=[],checked=false})=>{
      const el={
        id,
        className:cls,
        innerText:txt,
        checked,
        parentElement:null,
        getClientRects:()=>[{width:10,height:10}],
        querySelector:sel=>el.querySelectorAll(sel)[0]||null,
        querySelectorAll:sel=>{
          const out=[];
          const match=node=>{
            if(sel.includes('[id^="sell-field-p-"]')&&node.id?.startsWith('sell-field-p-'))return true;
            if(sel.includes('.sell-component-info-wrapper-label')&&node.className?.includes('sell-component-info-wrapper-label'))return true;
            if(sel.includes('input[type=radio]:checked')&&node.tag==='input'&&node.type==='radio'&&node.checked)return true;
            if(sel.includes('table tbody tr')&&node.tag==='tr')return true;
            return false;
          };
          const walk=n=>{for(const c of (n.children||[])){if(match(c))out.push(c);walk(c);}};
          walk(el);
          return out;
        },
        ...attrs,
        children,
      };
      for(const c of children)c.parentElement=el;
      return el;
    };

    const radioField=mkEl({
      id:'sell-field-startTime',
      children:[
        mkEl({cls:'sell-component-info-wrapper-label',txt:'上架时间 *'}),
        mkEl({attrs:{tag:'input',type:'radio'},checked:true}),
      ],
    });
    const sizeField=mkEl({
      id:'sell-field-sizeMapping',
      txt:'设置尺码表 *\n修改尺码表',
      children:[
        mkEl({cls:'sell-component-info-wrapper-label',txt:'设置尺码表 *'}),
      ],
    });
    const blankField=mkEl({
      id:'sell-field-p-20019',
      children:[mkEl({cls:'sell-component-info-wrapper-label',txt:'功能 *'})],
    });
    const rootDoc=mkEl({children:[radioField,sizeField,blankField]});
    globalThis.document=rootDoc;
    globalThis.getComputedStyle=()=>({display:'block',visibility:'visible'});

    const blanks=auditRequiredBlankInDom();
    assert.deepEqual(blanks,['功能']);
  }finally{
    globalThis.document=prevDoc;
    globalThis.getComputedStyle=prevGetCS;
  }
});

test('inspectPhotoFrames detects visible legacy sucai iframe without requiring tmall-o-images-media-popup wrapper',()=>{
  const prevDoc=globalThis.document;
  const prevGetCS=globalThis.getComputedStyle;
  try{
    const makeFrame=(src,{width=600,height=400,display='block',visibility='visible'}={})=>({
      src,
      id:'',
      title:'',
      _cs:{display,visibility},
      getBoundingClientRect:()=>({width,height,left:0,top:0,right:width,bottom:height}),
      closest:()=>null,
    });
    const frames=[
      makeFrame('https://sucai.wangpu.taobao.com/select.htm?singleSelect=t'),
      makeFrame('https://market.m.taobao.com/app/crs-qn/sucai-selector-ng/index'),
      makeFrame('https://sucai.wangpu.taobao.com/select.htm?hidden=1',{display:'none'}),
      makeFrame('https://sucai.wangpu.taobao.com/select.htm?zero=1',{width:0,height:0}),
    ];
    globalThis.document={
      activeElement:null,
      querySelectorAll:sel=>sel==='iframe'?frames:[],
    };
    globalThis.getComputedStyle=el=>el._cs||{display:'block',visibility:'visible'};
    const res=inspectPhotoFrames();
    assert.equal(res.legacy,1);
    assert.equal(res.modern,1);
    assert.equal(res.challenge,false);
  }finally{
    globalThis.document=prevDoc;
    globalThis.getComputedStyle=prevGetCS;
  }
});
