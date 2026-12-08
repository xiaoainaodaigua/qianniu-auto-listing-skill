import test from 'node:test';
import assert from 'node:assert/strict';
import {buildListingSpec,buildSizeChartSpec} from '../v3-spec-builder.mjs';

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

test('buildListingSpec supports non-bra category (女三角裤 201774302) without bra attribute leakage',()=>{
  const spec=buildListingSpec({
    feishuRecord:{款号:'5800','×产品名':'50S新疆棉高腰内裤(5条装)',零售价:99},
    erpStock:baseErpStock,
    resolvedAssets:baseAssets,
    rules:{
      store:'示例旗舰店',
      category:{name:'女三角裤',id:'201774302',path:['女士内衣/男士内衣/家居服','女士内裤（不含男士）','女三角裤']},
      storeDefaults:{brand:'示例品牌',mall:'是',requiredBraDefaults:{wire:'无',cup:'全罩杯'}},
    },
    overrides:{
      sizeRemarks:{M:'90-115斤'},
      attributes:{waistType:'高腰',packCount:'5条',functions:['无痕','抗菌']},
    },
    qianniuStyle:'5800',
  });
  assert.equal(spec.meta.leafId,'201774302');
  assert.deepEqual(spec.meta.categoryPath,['女士内衣/男士内衣/家居服','女士内裤（不含男士）','女三角裤']);
  assert.equal(spec.attributes.wire,undefined);
  assert.equal(spec.attributes.cup,undefined);
  assert.equal(spec.attributes.waistType,'高腰');
  assert.equal(spec.attributes.packCount,'5条');
  assert.equal(spec.attributes.mall,'是');
  assert.deepEqual(spec.requiredFallbacks,{});
  assert.equal(spec.skus.sizeRemarks.M,'90-115斤');
});

test('buildSizeChartSpec converts jin weights and infers missing height/waist columns for panty',()=>{
  const sc=buildSizeChartSpec({
    validSizes:['M','L','XL','XXL'],
    sizeChartType:'panty',
    sizeRemarks:{
      M:'90-115斤',
      L:'115-140斤',
      XL:'140-165斤',
      XXL:'165-190斤',
    },
  });
  assert.equal(sc.status,'complete');
  assert.deepEqual(sc.columns,['身高(cm)','体重(kg)','腰围(cm)']);
  assert.deepEqual(sc.rows[0],{size:'M',heightCm:[155,163],weightKg:[45,57.5],waistCm:[62,70]});
  assert.deepEqual(sc.inferredColumns,['身高(cm)','腰围(cm)']);
  assert.equal(sc.audit.yellow.length,1);
});

test('buildListingSpec uses categorySchema for universal attribute matching and emits confidenceReport',()=>{
  const spec=buildListingSpec({
    feishuRecord:{款号:'5800','×产品名':'示例品牌50S新疆棉高腰内裤女5条装5800',零售价:99,'×材质':'新疆长绒棉91% 氨纶9%'},
    erpStock:baseErpStock,
    resolvedAssets:baseAssets,
    rules:{
      store:'示例旗舰店',
      category:{name:'女三角裤',id:'201774302'},
      storeDefaults:{brand:'示例品牌',mall:'是'},
    },
    categorySchema:{
      leafId:'201774302',
      fields:[
        {key:'mall',label:'是否商场同款',kind:'select',required:true,options:['是','否']},
        {key:'fabric',label:'面料',kind:'select',required:true,options:['纯棉','棉','莫代尔']},
        {key:'waistType',label:'腰型',kind:'select',required:false,options:['高腰','中腰']},
      ],
    },
  });
  assert.equal(spec.attributes.fabric,'棉');
  assert.equal(spec.attributes.waistType,'高腰');
  assert.ok(spec.confidenceReport.summary.greenCount>=3);
});

test('buildSizeChartSpec supports top (身高/体重/胸围) and not-required categories',()=>{
  const topSc=buildSizeChartSpec({
    validSizes:['M','L'],
    sizeChartType:'top',
    sizeRemarks:{M:'90-115斤',L:'115-140斤'},
  });
  assert.equal(topSc.status,'complete');
  assert.deepEqual(topSc.columns,['身高(cm)','体重(kg)','胸围(cm)']);
  assert.equal(topSc.rows[0].size,'M');
  assert.deepEqual(topSc.rows[0].bustCm,[82,88]);
  assert.equal(topSc.rows[0].values.length,3);

  const noneSc=buildSizeChartSpec({
    validSizes:['M'],
    sizeChartType:'apparel',
    categorySchema:{sizeChart:{hasSizeChart:false}},
  });
  assert.equal(noneSc.status,'not-required');
  assert.deepEqual(noneSc.rows,[]);
});

test('buildListingSpec propagates ignored metadata for unauthorized categories',()=>{
  const spec=buildListingSpec({
    feishuRecord:{款号:'Z001','×产品名':'示例品牌洗护除菌皂',零售价:39},
    erpStock:baseErpStock,
    resolvedAssets:baseAssets,
    rules:baseRules,
  });
  assert.equal(spec.meta.ignored,true);
  assert.equal(spec.meta.ignoreReason,'store-category-not-authorized');
});
