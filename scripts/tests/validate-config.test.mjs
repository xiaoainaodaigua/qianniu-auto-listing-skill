import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validateSkillConfig,mergeProfileAndRules} from '../validate-config.mjs';

test('validateSkillConfig rejects REPLACE_WITH_ placeholders',()=>{
  const profile=JSON.parse(fs.readFileSync(new URL('../../config/store-profile.example.json',import.meta.url),'utf8'));
  const res=validateSkillConfig({profile,offline:true});
  assert.equal(res.ok,false);
  assert.ok(res.errors.some(e=>e.code==='CONFIG_PLACEHOLDER_UNCONFIGURED'));
});

test('validateSkillConfig passes for complete valid profile, rules, and params',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qn-cfg-'));
  try{
    const packDir=path.join(tmp,'pack');
    fs.mkdirSync(packDir);
    const profile={
      store:'示例旗舰店',
      brand:'示例品牌',
      category:{name:'文胸',id:'50008881'},
      erp:{warehouse:'示例仓储公司',warehouseSuffix:'（本仓）'},
      imageRoots:[tmp],
      storeDefaults:{
        brand:'示例品牌',
        certificate:{name:'cert.png',key:'img.alicdn.com/imgextra/sample/cert.png'},
      },
    };
    const rules={listingEntries:[{leafId:'50008881',categoryLabel:'文胸',brand:'示例品牌',observed:true}],overrides:{}};
    const params={qianniuStyle:'ST001',primaryPackDir:packDir,feishuRecord:{style:'ST001'}};

    const res=validateSkillConfig({profile,rules,params,offline:false});
    assert.equal(res.ok,true);
    assert.equal(res.errors.length,0);

    const merged=mergeProfileAndRules(profile,rules);
    assert.equal(merged.store,'示例旗舰店');
    assert.equal(merged.storeDefaults.brand,'示例品牌');
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});

test('validateSkillConfig allows feishu: null for local-sheet workflows',()=>{
  const profile={
    store:'示例旗舰店',
    brand:'示例品牌',
    category:{name:'文胸',id:'50008881'},
    erp:{warehouse:'示例仓储公司',warehouseSuffix:'（本仓）'},
    feishu:null,
    storeDefaults:{
      brand:'示例品牌',
      certificate:{name:'cert.png',key:'img.alicdn.com/imgextra/sample/cert.png'},
    },
  };
  const res=validateSkillConfig({profile,rules:{},offline:true});
  assert.equal(res.ok,true);
  assert.equal(res.errors.length,0);
});
