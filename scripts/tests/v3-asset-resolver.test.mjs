import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {resolveStyleAssets,preflightStaticAssets,discoverStylePackDir,resolveSafeParentStyleDir} from '../v3-asset-resolver.mjs';
import {runUniversalListingFromParams} from '../v3-listing-cli.mjs';

function makeMinimalPng(width,height,seed=0){
  const buf=Buffer.alloc(28);
  Buffer.from([137,80,78,71,13,10,26,10]).copy(buf,0);
  buf.writeUInt32BE(width,16);
  buf.writeUInt32BE(height,20);
  buf.writeUInt32BE(seed,24);
  return buf;
}

test('resolveStyleAssets handles studio pack layout, parent fallback, raw-photo exclusion, and store-default certificate',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qn-assets-'));
  try{
    const parent=path.join(tmp,'ST001');
    const primary=path.join(parent,'ST001-pack');
    const sibling=path.join(parent,'ST001-sibling');
    const stageDir=path.join(tmp,'stage');

    fs.mkdirSync(path.join(primary,'主图1','800'),{recursive:true});
    fs.mkdirSync(path.join(primary,'主图1','3.4'),{recursive:true});
    fs.mkdirSync(path.join(primary,'sku'),{recursive:true});
    fs.mkdirSync(path.join(primary,'images'),{recursive:true});
    fs.mkdirSync(sibling,{recursive:true});

    const png800=makeMinimalPng(800,800,0);
    for(let i=1;i<=5;i++){
      fs.writeFileSync(path.join(primary,'主图1','800',`主图${i}.png`),makeMinimalPng(800,800,i));
      fs.writeFileSync(path.join(primary,'主图1','3.4',`主图${i}.png`),makeMinimalPng(750,1000,100+i));
    }
    fs.writeFileSync(path.join(primary,'sku','黑色.png'),png800);
    fs.writeFileSync(path.join(primary,'sku','肤色.png'),png800);
    fs.writeFileSync(path.join(primary,'images','detail_01.png'),makeMinimalPng(750,1200));

    // Sibling fallback transparent/whiteBg + camera raw photo that must be ignored
    fs.writeFileSync(path.join(sibling,'透明底图.png'),png800);
    fs.writeFileSync(path.join(sibling,'白底图.png'),png800);
    fs.writeFileSync(path.join(sibling,'0U4A9999.png'),png800);

    const res=resolveStyleAssets({
      style:'ST001',
      primaryPackDir:primary,
      parentStyleDir:parent,
      expectedColors:['黑色','肤色'],
      storeDefaults:{
        certificate:{
          name:'default-cert.png',
          id:'999999',
          key:'img.alicdn.com/imgextra/sample/default-cert.png',
        },
        assetFallback:{
          allowParentStyleFallback:true,
          ignoreRawPatterns:['^0U4A','^IMG_','^DSC','^_MG_'],
        },
      },
      runId:'11223344556677889900aabbccddeeff',
      stageDir,
    });

    assert.equal(res.counts.main11,5);
    assert.equal(res.counts.main34,5);
    assert.equal(res.counts.sku,2);
    assert.equal(res.counts.detail,1);
    assert.equal(res.counts.transparent,1);
    assert.equal(res.counts.whiteBg,1);
    assert.equal(res.certificateBinding.mode,'store-default');
    assert.equal(res.certificateBinding.name,'default-cert.png');
    assert.ok(res.assets.every(a=>!a.sourcePath.includes('0U4A9999')));
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});

test('preflightStaticAssets validates local pack without creating stageDir and catches missing overrides',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qn-preflight-'));
  try{
    assert.throws(()=>preflightStaticAssets({primaryPackDir:path.join(tmp,'missing')}),/ASSET_PRIMARY_PACK_MISSING/);
    const pack=path.join(tmp,'ST001-pack');
    fs.mkdirSync(path.join(pack,'custom-main'),{recursive:true});
    fs.mkdirSync(path.join(pack,'custom-34'),{recursive:true});
    fs.mkdirSync(path.join(pack,'custom-detail'),{recursive:true});
    fs.mkdirSync(path.join(pack,'custom-color'),{recursive:true});
    fs.writeFileSync(path.join(pack,'custom-main','a.png'),makeMinimalPng(800,800,1));
    fs.writeFileSync(path.join(pack,'custom-34','b.png'),makeMinimalPng(750,1000,2));
    fs.writeFileSync(path.join(pack,'custom-detail','d1.png'),makeMinimalPng(750,1200,3));
    fs.writeFileSync(path.join(pack,'custom-color','1.png'),makeMinimalPng(800,800,4));

    assert.throws(()=>preflightStaticAssets({
      primaryPackDir:pack,
      main11Files:['custom-main/missing.png'],
    }),/ASSET_OVERRIDE_FILE_MISSING/);

    const ok=preflightStaticAssets({
      primaryPackDir:pack,
      main11Files:['custom-main/a.png'],
      main34Files:['custom-34/b.png'],
      detailFiles:['custom-detail/d1.png'],
      colorFiles:{黑色:'custom-color/1.png'},
    });
    assert.equal(ok.ok,true);
    assert.equal(ok.counts.main11,1);
    assert.equal(ok.counts.detail,1);

    const stageDir=path.join(tmp,'stage');
    const resolved=resolveStyleAssets({
      style:'ST001',
      primaryPackDir:pack,
      expectedColors:['黑色'],
      main11Files:['custom-main/a.png'],
      main34Files:['custom-34/b.png'],
      detailFiles:['custom-detail/d1.png'],
      colorFiles:{黑色:'custom-color/1.png'},
      storeDefaults:{certificate:{name:'default-cert.png',id:'1',key:'img.alicdn.com/imgextra/sample/cert.png'}},
      runId:'11223344556677889900aabbccddeeff',
      stageDir,
    });
    assert.equal(resolved.counts.main11,1);
    assert.equal(resolved.counts.main34,1);
    assert.equal(resolved.counts.detail,1);
    assert.equal(resolved.counts.sku,1);
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});

test('runUniversalListingFromParams runs preflightStaticAssets before calling api.taskSpace',async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qn-cli-preflight-'));
  let taskSpaceCalls=0;
  try{
    const profilePath=path.join(tmp,'profile.json');
    fs.writeFileSync(profilePath,JSON.stringify({
      store:'示例旗舰店',
      brand:'示例品牌',
      category:{name:'文胸',id:'50008881'},
      erp:{warehouse:'示例仓储公司',warehouseSuffix:'（本仓）'},
      feishu:null,
      storeDefaults:{
        brand:'示例品牌',
        certificate:{name:'cert.png',key:'img.alicdn.com/imgextra/sample/cert.png'},
      },
    }));
    const mockApi={
      async listTaskSpaces(){return [];},
      async taskSpace(){taskSpaceCalls++;throw new Error('SHOULD_NOT_OPEN_SPACE');},
    };
    await assert.rejects(()=>runUniversalListingFromParams(mockApi,{
      feishuRecord:{款号:'ST001','×产品名':'ST001文胸',零售价:298},
      primaryPackDir:path.join(tmp,'non-existent-pack'),
      qianniuStyle:'ST001',
      profileFile:new URL(`file:///${profilePath.replace(/\\/g,'/')}`),
      workDir:path.join(tmp,'runs'),
      outputDir:path.join(tmp,'screens'),
    }),/ASSET_PRIMARY_PACK_MISSING/);
    assert.equal(taskSpaceCalls,0);
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});

test('discoverStylePackDir keeps 000---------未完成-------- searchable, skips blacklist, and matches aliases/bundles',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qn-discover-'));
  try{
    fs.mkdirSync(path.join(tmp,'000---------未完成--------','NEW999'),{recursive:true});
    fs.mkdirSync(path.join(tmp,'-------不上架------','NEW999'),{recursive:true});
    fs.mkdirSync(path.join(tmp,'01-----内裤','3009（L1009）'),{recursive:true});
    fs.mkdirSync(path.join(tmp,'020----合集款','21310+5800+V1'),{recursive:true});

    const d1=discoverStylePackDir([tmp],'NEW999');
    assert.equal(path.basename(d1.matchedDir),'NEW999');
    assert.equal(d1.isUnfinished,true);
    assert.ok(d1.matchedDir.includes('000---------未完成--------'));
    assert.equal(d1.alternates.length,0);

    const d2=discoverStylePackDir([tmp],'工厂款号：L1009');
    assert.equal(path.basename(d2.matchedDir),'3009（L1009）');

    const d3=discoverStylePackDir([tmp],'5800');
    assert.equal(path.basename(d3.matchedDir),'21310+5800+V1');
    assert.equal(d3.tier,3);
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});

test('resolveStyleAssets prefers 主图模版1~5 over SKU.jpg and leaves missing 3:4 blank with yellow audit',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qn-main11-'));
  try{
    const pack=path.join(tmp,'5800');
    fs.mkdirSync(path.join(pack,'主图'),{recursive:true});
    fs.mkdirSync(path.join(pack,'颜色'),{recursive:true});
    fs.mkdirSync(path.join(pack,'详情'),{recursive:true});
    for(let i=1;i<=5;i++)fs.writeFileSync(path.join(pack,'主图',`主图模版${i}.jpg`),makeMinimalPng(800,800,i));
    fs.writeFileSync(path.join(pack,'主图','SKU.jpg'),makeMinimalPng(800,800,99));
    fs.writeFileSync(path.join(pack,'颜色','5条装.jpg'),makeMinimalPng(800,800,50));
    fs.writeFileSync(path.join(pack,'颜色','SKU.jpg'),makeMinimalPng(800,800,51));
    fs.writeFileSync(path.join(pack,'详情','详情_01.jpg'),makeMinimalPng(790,1000,60));

    const res=resolveStyleAssets({
      style:'5800',
      primaryPackDir:pack,
      expectedColors:['5条装（5色各1条）'],
      storeDefaults:{certificate:{name:'合格证.png',key:'k1'}},
      runId:'aabbccddeeff001122334455',
      stageDir:path.join(tmp,'stage'),
    });
    assert.equal(res.counts.main11,5);
    assert.equal(res.counts.main34,0);
    assert.equal(res.counts.sku,1);
    assert.equal(path.basename(res.provenance.sku[0].path),'5条装.jpg');
    assert.ok(res.assetAudit.yellow.some(x=>x.key==='main34'&&x.reason==='missing-34-left-blank'));
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});

test('resolveStyleAssets blocks cross-style fallback on category folder and audits missing SKU colors with combined-image hint',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qn-cross-style-'));
  try{
    const cat=path.join(tmp,'02-----塑身');
    const s3002=path.join(cat,'S3002');
    const s3003=path.join(cat,'S3003');
    const s3004=path.join(cat,'S3004');
    fs.mkdirSync(path.join(s3002,'主图'),{recursive:true});
    fs.mkdirSync(path.join(s3002,'详情'),{recursive:true});
    fs.mkdirSync(path.join(s3003,'SKU'),{recursive:true});
    fs.mkdirSync(path.join(s3004,'主图'),{recursive:true});

    for(let i=1;i<=5;i++)fs.writeFileSync(path.join(s3002,'主图',`${i}.jpg`),makeMinimalPng(800,800,i));
    fs.writeFileSync(path.join(s3002,'详情','01.jpg'),makeMinimalPng(750,1000,10));
    fs.writeFileSync(path.join(s3002,'黑色+肤色.jpg'),makeMinimalPng(800,800,20));
    fs.writeFileSync(path.join(s3003,'SKU','黑色.jpg'),makeMinimalPng(800,800,30));
    fs.writeFileSync(path.join(s3003,'SKU','肤色.jpg'),makeMinimalPng(800,800,31));
    fs.writeFileSync(path.join(s3004,'主图','透明图.png'),makeMinimalPng(800,800,40));
    fs.writeFileSync(path.join(s3004,'主图','白底图.jpg'),makeMinimalPng(800,800,41));

    assert.equal(resolveSafeParentStyleDir({style:'S3002',primaryPackDir:s3002}),null);

    const res=resolveStyleAssets({
      style:'S3002',
      primaryPackDir:s3002,
      expectedColors:['黑色','肤色'],
      storeDefaults:{certificate:{name:'合格证.png',key:'k1'}},
      runId:'aabbccddeeff001122334455',
      stageDir:path.join(tmp,'stage'),
    });
    assert.equal(res.parentStyleDir,null);
    assert.equal(res.counts.sku,0);
    assert.equal(res.counts.transparent,0);
    assert.equal(res.counts.whiteBg,0);
    assert.ok(res.assets.every(a=>!a.sourcePath.includes('S3003')&&!a.sourcePath.includes('S3004')));
    assert.equal(res.assetAudit.red.length,2);
    assert.ok(res.assetAudit.red.every(r=>r.reason==='missing-sku-color-image-left-blank'&&r.hint==='黑色+肤色.jpg'));
    assert.ok(res.assetAudit.yellow.some(y=>y.key==='transparent'&&y.reason==='missing-transparent-left-blank'));
    assert.ok(res.assetAudit.yellow.some(y=>y.key==='whiteBg'&&y.reason==='missing-whiteBg-left-blank'));
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});

test('preflightStaticAssets rejects ASSET_STYLE_DIR_MISMATCH unless allowStyleDirMismatch or alias matches',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qn-style-dir-'));
  try{
    const s3003=path.join(tmp,'02-----塑身','S3003');
    fs.mkdirSync(path.join(s3003,'主图'),{recursive:true});
    fs.mkdirSync(path.join(s3003,'详情'),{recursive:true});
    fs.writeFileSync(path.join(s3003,'主图','1.jpg'),makeMinimalPng(800,800,1));
    fs.writeFileSync(path.join(s3003,'详情','01.jpg'),makeMinimalPng(750,1000,2));

    assert.throws(()=>preflightStaticAssets({
      style:'S30030',
      primaryPackDir:s3003,
    }),/ASSET_STYLE_DIR_MISMATCH/);

    const okOverride=preflightStaticAssets({
      style:'S30030',
      allowStyleDirMismatch:true,
      primaryPackDir:s3003,
    });
    assert.equal(okOverride.ok,true);

    const okAlias=preflightStaticAssets({
      style:'S30030',
      styleAliases:'品牌款号：S30030\n图包款号：S3003',
      primaryPackDir:s3003,
    });
    assert.equal(okAlias.ok,true);
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});

test('runUniversalListingFromParams auto-closes empty new space on pre-progress error but keeps progressed resumed space',async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qn-cli-autoclose-'));
  try{
    const pack=path.join(tmp,'ST001');
    fs.mkdirSync(path.join(pack,'主图'),{recursive:true});
    fs.mkdirSync(path.join(pack,'详情'),{recursive:true});
    fs.writeFileSync(path.join(pack,'主图','1.jpg'),makeMinimalPng(800,800,1));
    fs.writeFileSync(path.join(pack,'详情','01.jpg'),makeMinimalPng(750,1000,2));

    const profilePath=path.join(tmp,'profile.json');
    fs.writeFileSync(profilePath,JSON.stringify({
      store:'示例旗舰店',
      brand:'示例品牌',
      category:{name:'文胸',id:'50008881'},
      erp:{warehouse:'示例仓储公司',warehouseSuffix:'（本仓）'},
      feishu:null,
      storeDefaults:{
        brand:'示例品牌',
        certificate:{name:'cert.png',key:'img.alicdn.com/imgextra/sample/cert.png'},
      },
    }));

    let finishCalls=0;
    const mockPage={
      async goto(){throw new Error('MOCK_ERP_NAV_FAIL');},
      async url(){return 'about:blank';},
      async evaluate(){return null;},
    };
    const mockApi={
      async listTaskSpaces(){return [];},
      async taskSpace(){
        return {
          spaceId:'sp-empty-1',
          page(){return mockPage;},
          async newPage(){return mockPage;},
          async finish(opts){finishCalls++;assert.deepEqual(opts,{keep:[]});},
        };
      },
    };

    await assert.rejects(()=>runUniversalListingFromParams(mockApi,{
      feishuRecord:{款号:'ST001','×产品名':'ST001文胸',零售价:298},
      primaryPackDir:pack,
      qianniuStyle:'ST001',
      runId:'112233445566',
      profileFile:new URL(`file:///${profilePath.replace(/\\/g,'/')}`),
      workDir:path.join(tmp,'runs'),
      outputDir:path.join(tmp,'screens'),
    }),/MOCK_ERP_NAV_FAIL/);
    assert.equal(finishCalls,1);

    // Resumed space with checkpoint progress must NOT be auto-closed
    const runDir=path.join(tmp,'runs','ST001-aabbccddeeff');
    fs.mkdirSync(runDir,{recursive:true});
    const cpSpaceName='ST001 单件试填 2026-12-08 aabbccddeeff';
    fs.writeFileSync(path.join(runDir,'checkpoint.json'),JSON.stringify({
      spaceId:'sp-keep-1',
      spaceName:cpSpaceName,
      completedStages:['upload'],
      status:'failed',
    }));
    let keepFinishCalls=0;
    const mockKeepApi={
      async listTaskSpaces(){return [{id:'sp-keep-1',name:cpSpaceName,ownership:'agent'}];},
      async taskSpace(){
        return {
          spaceId:'sp-keep-1',
          page(){return mockPage;},
          async newPage(){return mockPage;},
          async finish(){keepFinishCalls++;},
        };
      },
    };
    await assert.rejects(()=>runUniversalListingFromParams(mockKeepApi,{
      feishuRecord:{款号:'ST001','×产品名':'ST001文胸',零售价:298},
      primaryPackDir:pack,
      qianniuStyle:'ST001',
      resumeRunId:'aabbccddeeff',
      profileFile:new URL(`file:///${profilePath.replace(/\\/g,'/')}`),
      workDir:path.join(tmp,'runs'),
      outputDir:path.join(tmp,'screens'),
    }),/MOCK_ERP_NAV_FAIL/);
    assert.equal(keepFinishCalls,0);
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});

test('resolveStyleAssets resolves 3:4 main image from 主图/750 and detail images from 790',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qn-750-790-'));
  try{
    const pack=path.join(tmp,'T2001');
    fs.mkdirSync(path.join(pack,'主图','750'),{recursive:true});
    fs.mkdirSync(path.join(pack,'790'),{recursive:true});
    fs.writeFileSync(path.join(pack,'主图','1.jpg'),makeMinimalPng(800,800,1));
    fs.writeFileSync(path.join(pack,'主图','750','1.jpg'),makeMinimalPng(750,1000,2));
    fs.writeFileSync(path.join(pack,'790','详情_01.jpg'),makeMinimalPng(790,1000,3));
    fs.writeFileSync(path.join(pack,'790','详情_02.jpg'),makeMinimalPng(790,1000,4));

    const res=resolveStyleAssets({
      style:'T2001',
      primaryPackDir:pack,
      expectedColors:[],
      storeDefaults:{certificate:{name:'合格证.png',key:'k1'}},
      runId:'aabbccddeeff001122334455',
      stageDir:path.join(tmp,'stage'),
    });
    assert.equal(res.counts.main11,1);
    assert.equal(res.counts.main34,1);
    assert.ok(res.provenance.main34[0].includes(path.join('主图','750')));
    assert.equal(res.counts.detail,2);
    assert.ok(res.assets.filter(a=>a.role==='detail').every(a=>a.sourcePath.includes(`${path.sep}790${path.sep}`)));
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});
