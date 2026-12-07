import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {resolveStyleAssets} from '../v3-asset-resolver.mjs';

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
