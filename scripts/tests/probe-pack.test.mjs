import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {probePackDirectory} from '../probe-pack.mjs';

function makeMinimalPng(width,height,seed=0){
  const buf=Buffer.alloc(28);
  Buffer.from([137,80,78,71,13,10,26,10]).copy(buf,0);
  buf.writeUInt32BE(width,16);
  buf.writeUInt32BE(height,20);
  buf.writeUInt32BE(seed,24);
  return buf;
}

test('probePackDirectory flags multiple version subdirs, filters noise, and warns on numeric color files',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qn-probe-'));
  try{
    const styleDir=path.join(tmp,'ST001');
    const v1=path.join(styleDir,'版本A_模特版');
    const v2=path.join(styleDir,'版本B_静物版');
    fs.mkdirSync(path.join(v1,'主图'),{recursive:true});
    fs.mkdirSync(path.join(v1,'颜色图'),{recursive:true});
    fs.mkdirSync(path.join(v2,'主图1','800'),{recursive:true});
    fs.mkdirSync(path.join(v2,'images'),{recursive:true});

    fs.writeFileSync(path.join(v1,'主图','1.png'),makeMinimalPng(800,800,1));
    fs.writeFileSync(path.join(v1,'颜色图','1.png'),makeMinimalPng(800,800,2));
    fs.writeFileSync(path.join(v1,'主图','0U4A1001.png'),makeMinimalPng(800,800,3));
    fs.writeFileSync(path.join(v1,'主图','微信图片_2025.png'),makeMinimalPng(800,800,4));
    fs.writeFileSync(path.join(v1,'主图','1 - 副本.png'),makeMinimalPng(800,800,5));

    fs.writeFileSync(path.join(v2,'主图1','800','主图1.png'),makeMinimalPng(800,800,6));
    fs.writeFileSync(path.join(v2,'images','01.png'),makeMinimalPng(750,1200,7));

    const res=probePackDirectory(styleDir);
    assert.equal(res.ok,true);
    assert.equal(res.multiVersionWarning,true);
    assert.equal(res.candidateVersionDirs.length,2);
    assert.equal(res.ignoredNoiseCount,3);
    assert.ok(res.candidates.skuColors.some(c=>c.numericOnly&&c.stem==='1'));
    assert.ok(res.warnings.some(w=>w.includes('overrides.colorFiles')));
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});
