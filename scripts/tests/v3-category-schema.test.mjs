import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseStyleAliases,
  inferCategoryProfile,
  isCategoryAuthorizedForStore,
  saveCategorySchema,
  loadCategorySchema,
  buildFieldMapFromSchema,
} from '../v3-category-schema.mjs';

test('parseStyleAliases parses multi-line Feishu style strings and bracket aliases',()=>{
  assert.deepEqual(parseStyleAliases('工厂款号：F1001\n品牌款号：ST001'),['F1001','ST001']);
  assert.deepEqual(parseStyleAliases('3009（L1009）'),['L1009','3009']);
  assert.deepEqual(parseStyleAliases('8063通标'),['8063']);
  assert.deepEqual(parseStyleAliases('0807#'),['0807']);
});

test('inferCategoryProfile distinguishes women vs men briefs and all Feishu categories',()=>{
  assert.equal(inferCategoryProfile({productName:'高腰新疆棉女士内裤'}).presetKey,'panty_women');
  assert.equal(inferCategoryProfile({productName:'示例品牌男士冰爽导湿散热抑菌内裤'}).presetKey,'panty_men');
  assert.equal(inferCategoryProfile({productName:'0染棉舒适提拉文胸'}).presetKey,'bra');
  assert.equal(inferCategoryProfile({productName:'鹅绒保暖背心'}).presetKey,'thermal_vest');
  assert.equal(inferCategoryProfile({productName:'生姜暖宫收腹裤'}).presetKey,'shapewear');
  assert.equal(inferCategoryProfile({productName:'蛋白棉家居服男款套装'}).presetKey,'homewear');
  assert.equal(inferCategoryProfile({productName:'竹纤维抑菌防臭袜子'}).presetKey,'socks');
  const soap=inferCategoryProfile({productName:'示例品牌洗护除菌皂'});
  assert.equal(soap.presetKey,'ignored_daily');
  assert.equal(soap.ignored,true);
  assert.equal(inferCategoryProfile({executionStandard:'FZ/T 73017-2023'}).presetKey,'homewear');

  // Newly locked mappings & user business rules
  const sunshirt=inferCategoryProfile({productName:'冰丝防晒衣女款'});
  assert.equal(sunshirt.presetKey,'camisole');
  assert.equal(sunshirt.leafId,'50010394');
  const sportSet=inferCategoryProfile({productName:'瑜伽运动套装'});
  assert.equal(sportSet.presetKey,'bra_set');
  assert.equal(sportSet.leafId,'50008883');
  assert.equal(inferCategoryProfile({productName:'蕾丝套装'}).leafId,'50008883');
  assert.equal(inferCategoryProfile({productName:'德绒保暖打底衫'}).leafId,'50008885');
  assert.equal(inferCategoryProfile({productName:'高腰鲨鱼裤'}).leafId,'50012774');
  assert.equal(inferCategoryProfile({productName:'情侣款纯棉T恤'}).leafId,'50010394');
  assert.equal(inferCategoryProfile({productName:'冰凉男短袖'}).leafId,'50010394');

  assert.equal(isCategoryAuthorizedForStore('文胸'),true);
  assert.equal(isCategoryAuthorizedForStore('保暖上装'),true);
  assert.equal(isCategoryAuthorizedForStore('除菌皂'),false);
});

test('saveCategorySchema / loadCategorySchema / buildFieldMapFromSchema round-trip',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qn-cat-schema-'));
  try{
    const schema={
      categoryLabel:'女三角裤',
      fields:[
        {key:'fabric',fieldId:'p-20021',label:'面料',kind:'select',required:true,options:['纯棉','棉','莫代尔']},
        {key:'detail',fieldId:'p-122216588',label:'款式细节',kind:'multi',required:true,options:['一片式','蕾丝边']},
      ],
    };
    saveCategorySchema(tmp,'201774302',schema);
    const loaded=loadCategorySchema(tmp,'201774302');
    assert.equal(loaded.leafId,'201774302');
    assert.equal(loaded.fields.length,2);
    const map=buildFieldMapFromSchema('201774302',loaded,{mall:{fieldId:'p-148380063',kind:'select'}});
    assert.equal(map.mall.fieldId,'p-148380063');
    assert.deepEqual(map.fabric.options,['纯棉','棉','莫代尔']);
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});
