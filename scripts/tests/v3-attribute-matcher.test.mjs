import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMaterialComposition,
  matchFabricOptionByPercentage,
  matchAttributesAgainstSchema,
  buildConfidenceReport,
} from '../v3-attribute-matcher.mjs';

test('parseMaterialComposition parses multi-segment fiber percentages',()=>{
  const comp=parseMaterialComposition('主成分: 新疆长绒棉91% 氨纶9%\n裆部: 棉58.9% 莱赛尔31.7% 苎麻5.6% 桑蚕丝3.8%');
  assert.equal(comp.hasExactPercentages,true);
  assert.deepEqual(comp.outer[0],{fiber:'棉',raw:'新疆长绒棉',pct:91});
  assert.deepEqual(comp.outer[1],{fiber:'氨纶',raw:'氨纶',pct:9});
  assert.equal(comp.crotch.length,4);
  assert.equal(comp.crotch[0].pct,58.9);
});

test('matchFabricOptionByPercentage enforces pure-cotton percentage threshold and never guesses from keywords',()=>{
  const opts=['纯棉','全棉','棉','棉氨','莫代尔'];
  // 91% cotton + 9% spandex MUST NOT select 纯棉 or 全棉
  const r91=matchFabricOptionByPercentage([{fiber:'棉',pct:91},{fiber:'氨纶',pct:9}],opts);
  assert.equal(r91.status,'matched');
  assert.equal(r91.value,'棉氨');

  // Without 棉氨 option, 91% cotton falls back to 棉, still NOT 纯棉
  const r91NoBlend=matchFabricOptionByPercentage([{fiber:'棉',pct:91},{fiber:'氨纶',pct:9}],['纯棉','棉','莫代尔']);
  assert.equal(r91NoBlend.status,'matched');
  assert.equal(r91NoBlend.value,'棉');

  // 96% cotton >= 95% threshold CAN select 纯棉
  const r96=matchFabricOptionByPercentage([{fiber:'棉',pct:96},{fiber:'氨纶',pct:4}],opts);
  assert.equal(r96.status,'matched');
  assert.equal(r96.value,'纯棉');

  // Missing exact percentage MUST return red_blank (never guess 纯棉)
  const rMissing=matchFabricOptionByPercentage([],opts);
  assert.equal(rMissing.status,'red_blank');
  assert.equal(rMissing.value,null);
});

test('matchAttributesAgainstSchema applies 4-tier matching, yellow non-compliance fallback, and redline protection',()=>{
  const schemaFields=[
    {key:'mall',label:'是否商场同款',kind:'select',required:true,options:['是','否']},
    {key:'fabric',label:'面料',kind:'select',required:true,options:['纯棉','棉','莫代尔']},
    {key:'packCount',label:'条数',kind:'select',required:false,options:['3条','5条','6条']},
    {key:'detail',label:'款式细节',kind:'multi',required:true,options:['一片式','蕾丝边']},
    {key:'season',label:'上市年份季节',kind:'select',required:true,options:['2026年冬季','2026年秋季']},
    {key:'tagPrice',label:'吊牌价',kind:'input',required:true,options:[]},
  ];
  const res=matchAttributesAgainstSchema({
    schemaFields,
    normalized:{
      productName:'示例品牌50S新疆棉高腰内裤女5条装5800',
      materialText:'新疆长绒棉91% 氨纶9%',
      tagPrice:null,
    },
    storeDefaults:{mall:'是'},
    now:new Date('2026-12-07T12:00:00Z'),
  });
  assert.equal(res.attributes.mall,'是');
  assert.equal(res.attributes.fabric,'棉');
  assert.equal(res.attributes.packCount,'5条');
  assert.deepEqual(res.attributes.detail,['一片式']);
  assert.equal(res.attributes.season,'2026年冬季');
  assert.equal(res.attributes.tagPrice,undefined);
  assert.ok(res.checklist.yellow.some(x=>x.key==='detail'));
  assert.ok(res.checklist.red.some(x=>x.key==='tagPrice'));

  const report=buildConfidenceReport({
    meta:{qianniuStyle:'5800',categoryLabel:'女三角裤'},
    attributeChecklist:res.checklist,
  });
  assert.ok(report.summary.greenCount>=3);
  assert.ok(report.summary.yellowCount>=1);
  assert.ok(report.summary.redCount>=1);
  assert.match(report.markdown,/🟡 请重点扫一眼/u);
  assert.match(report.markdown,/🔴 红线留空/u);
});

test('parseMaterialComposition parses percent-less Feishu format when sum is 100 and rejects non-100 numbers',()=>{
  const comp1=parseMaterialComposition('面料成分：87.7 莫代尔\n12.3 氨纶');
  assert.equal(comp1.hasExactPercentages,true);
  assert.deepEqual(comp1.outer,[
    {fiber:'莫代尔',raw:'莫代尔',pct:87.7},
    {fiber:'氨纶',raw:'氨纶',pct:12.3},
  ]);

  const comp2=parseMaterialComposition('莫代尔 87.7\n氨纶 12.3');
  assert.equal(comp2.hasExactPercentages,true);
  assert.deepEqual(comp2.outer,[
    {fiber:'莫代尔',raw:'莫代尔',pct:87.7},
    {fiber:'氨纶',raw:'氨纶',pct:12.3},
  ]);

  const compBad1=parseMaterialComposition('50支细旦纤维 莫代尔');
  assert.equal(compBad1.hasExactPercentages,false);
  assert.deepEqual(compBad1.outer,[]);

  const compBad2=parseMaterialComposition('款号 201 莫代尔');
  assert.equal(compBad2.hasExactPercentages,false);
  assert.deepEqual(compBad2.outer,[]);
});

test('matchAttributesAgainstSchema outputs fabric and material pairs when Feishu composition sums to 100',()=>{
  const schemaFields=[
    {key:'p-20551',label:'面料',kind:'select',required:true,options:['纯棉','棉','莫代尔','粘纤']},
    {key:'p-149422948',label:'面料材质成分',kind:'material',required:true,options:['ABS','三醋酯纤维(三醋纤)']},
  ];
  const res=matchAttributesAgainstSchema({
    schemaFields,
    normalized:{
      productName:'深睡睡衣',
      materialText:'面料成分：87.7 莫代尔\n12.3 氨纶',
    },
  });
  assert.equal(res.attributes['p-20551'],'莫代尔');
  assert.deepEqual(res.attributes['p-149422948'],[
    {fiber:'莫代尔',pct:87.7},
    {fiber:'氨纶',pct:12.3},
  ]);
  assert.ok(res.checklist.green.some(x=>x.key==='p-20551'));
  assert.ok(res.checklist.green.some(x=>x.key==='p-149422948'));
  assert.equal(res.checklist.red.length,0);
});

test('matchAttributesAgainstSchema keeps material field red-blank when percentages are missing or do not sum to 100',()=>{
  const schemaFields=[
    {key:'p-149422948',label:'面料材质成分',kind:'material',required:true,options:['ABS','三醋酯纤维(三醋纤)']},
  ];
  for(const materialText of ['80%莫代尔','50支莫代尔','']){
    const res=matchAttributesAgainstSchema({
      schemaFields,
      normalized:{productName:'深睡睡衣',materialText},
    });
    assert.equal(res.attributes['p-149422948'],undefined);
    assert.ok(res.checklist.red.some(x=>x.key==='p-149422948'));
  }
});

test('matchAttributesAgainstSchema parses 面料/里料 and ignores 蕾丝花边/里层网纱 trim lines',()=>{
  const schemaFields=[
    {key:'p-149422948',label:'材质成分',kind:'material',required:true,options:['聚酰胺纤维(锦纶)','聚氨酯弹性纤维(氨纶)']},
  ];
  const res1=matchAttributesAgainstSchema({
    schemaFields,
    normalized:{
      productName:'小吊带蕾丝内衣',
      materialText:'面料/里料：53.7%锦纶46.3%氨纶\n蕾丝花边：84.7%锦纶 15.3%氨纶',
    },
  });
  assert.deepEqual(res1.attributes['p-149422948'],[
    {fiber:'锦纶',pct:53.7},
    {fiber:'氨纶',pct:46.3},
  ]);

  const res2=matchAttributesAgainstSchema({
    schemaFields,
    normalized:{
      productName:'黑科技提臀收腹裤',
      materialText:'面 料:77.6%锦纶22.4%氨纶\n里层网纱:72.2%锦纶27.8%氨纶\n里裆:87.4%粘纤7.7%桑蚕丝4.9%氨纶',
    },
  });
  assert.deepEqual(res2.attributes['p-149422948'],[
    {fiber:'锦纶',pct:77.6},
    {fiber:'氨纶',pct:22.4},
  ]);
});

test('matchAttributesAgainstSchema resolves 适用性别 from explicit label or product keywords and leaves ambiguous red-blank',()=>{
  const schemaFields=[
    {key:'p-24477',label:'适用性别',kind:'select',required:true,options:['孕妇','男女通用','男','女','情侣','亲子','中老年']},
  ];
  const rExplicit=matchAttributesAgainstSchema({
    schemaFields,
    normalized:{productName:'冰凉男短袖',detailCopyText:'适用性别：男'},
  });
  assert.equal(rExplicit.attributes['p-24477'],'男');
  assert.ok(rExplicit.checklist.green.some(x=>x.key==='p-24477'));

  const rName=matchAttributesAgainstSchema({
    schemaFields,
    normalized:{productName:'冰凉男短袖'},
  });
  assert.equal(rName.attributes['p-24477'],'男');

  const rCouple=matchAttributesAgainstSchema({
    schemaFields,
    normalized:{productName:'情侣款纯棉短袖'},
  });
  assert.equal(rCouple.attributes['p-24477'],'男女通用');

  const rAmbiguous=matchAttributesAgainstSchema({
    schemaFields,
    normalized:{productName:'深睡睡衣'},
  });
  assert.equal(rAmbiguous.attributes['p-24477'],undefined);
  assert.ok(rAmbiguous.checklist.red.some(x=>x.key==='p-24477'&&x.reason==='gender-ambiguous-left-blank'));
});

test('matchAttributesAgainstSchema translates explicit synonyms (凉感/圆领/短袖) without guessing when absent',()=>{
  const schemaFields=[
    {key:'p-20019',label:'功能',kind:'select',required:false,options:['吸湿排汗','凉感','保暖']},
    {key:'p-20677',label:'领型',kind:'select',required:false,options:['圆领','V领','高领']},
    {key:'p-122216523',label:'袖长',kind:'select',required:false,options:['短袖','长袖','无袖']},
  ];
  const rMatch=matchAttributesAgainstSchema({
    schemaFields,
    normalized:{productName:'冰凉圆领短袖'},
  });
  assert.equal(rMatch.attributes['p-20019'],'凉感');
  assert.equal(rMatch.attributes['p-20677'],'圆领');
  assert.equal(rMatch.attributes['p-122216523'],'短袖');

  const rAbsent=matchAttributesAgainstSchema({
    schemaFields,
    normalized:{productName:'基础款上衣'},
  });
  assert.equal(rAbsent.attributes['p-20019'],undefined);
  assert.equal(rAbsent.attributes['p-20677'],undefined);
  assert.equal(rAbsent.attributes['p-122216523'],undefined);
});
