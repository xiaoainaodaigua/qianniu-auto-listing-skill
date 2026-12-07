import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {resolveStyleAssets,preflightStaticAssets} from '../v3-asset-resolver.mjs';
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
