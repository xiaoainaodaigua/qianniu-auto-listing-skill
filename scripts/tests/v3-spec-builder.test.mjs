import test from 'node:test';
import assert from 'node:assert/strict';
import {buildListingSpec} from '../v3-spec-builder.mjs';

const baseErpStock={
  warehouseName:'示例仓储公司（本仓）',
  sourceTab:'商品库存（分仓）',
  rows:[
    {color:'黑色',size:'M',code:'ST001-B01-M',available:10,rawAvailable:10,clampedNegativeStock:false},
  ],
};

const baseAssets={
  assets:[],
  certificateBinding:{mode:'store-default',name:'default-cert.png'},
};

const baseRules={
  store:'示例旗舰店',
  category:{name:'文胸',id:'50008881'},
  storeDefaults:{brand:'示例品牌',requiredBraDefaults:{}},
};

test('buildListingSpec avoids duplicating brand prefix when productName already starts with brand',()=>{
  const spec=buildListingSpec({
    feishuRecord:{款号:'ST001','×产品名':'示例品牌ST001文胸',零售价:298},
    erpStock:baseErpStock,
    resolvedAssets:baseAssets,
    rules:baseRules,
    qianniuStyle:'ST001',
  });
  assert.equal(spec.basic.title,'示例品牌ST001文胸');
});

test('buildListingSpec prepends brand when productName does not start with brand',()=>{
  const spec=buildListingSpec({
    feishuRecord:{款号:'ST001','×产品名':'ST001无痕文胸',零售价:298},
    erpStock:baseErpStock,
    resolvedAssets:baseAssets,
    rules:baseRules,
    qianniuStyle:'ST001',
  });
  assert.equal(spec.basic.title,'示例品牌ST001无痕文胸');
});

test('buildListingSpec respects explicit title and overrides.title precedence',()=>{
  const specOverride=buildListingSpec({
    feishuRecord:{款号:'ST001','×产品名':'示例品牌ST001文胸',零售价:298},
    erpStock:baseErpStock,
    resolvedAssets:baseAssets,
    rules:baseRules,
    overrides:{title:'自定义覆盖标题'},
    qianniuStyle:'ST001',
  });
  assert.equal(specOverride.basic.title,'自定义覆盖标题');

  const specExplicit=buildListingSpec({
    feishuRecord:{款号:'ST001','×产品名':'示例品牌ST001文胸',零售价:298},
    erpStock:baseErpStock,
    resolvedAssets:baseAssets,
    rules:baseRules,
    overrides:{title:'自定义覆盖标题'},
    title:'最高优先级标题',
    qianniuStyle:'ST001',
  });
  assert.equal(specExplicit.basic.title,'最高优先级标题');
});
