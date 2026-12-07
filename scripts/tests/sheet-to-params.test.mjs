import test from 'node:test';
import assert from 'node:assert/strict';
import {generateTemplateCsv,parseCsvText,buildParamsFromRow} from '../sheet-to-params.mjs';
import {validateSkillConfig} from '../validate-config.mjs';

test('generateTemplateCsv and parseCsvText round-trip BOM, quoted commas, and overrides',()=>{
  const csv=generateTemplateCsv();
  assert.ok(csv.startsWith('\uFEFF'));
  const rows=parseCsvText(csv);
  assert.equal(rows.length,1);
  assert.equal(rows[0]['款号'],'ST001');
  assert.equal(rows[0]['材质'],'95%棉，5%氨纶');

  const customCsv='\uFEFF款号,产品名,零售价,图包目录,颜色图覆盖\r\n"ST002","示例品牌,无痕款",199,"D:\\packs\\ST002\\pack","黑色=颜色图/1.jpg;肤色=颜色图/2.jpg"\r\n';
  const customRows=parseCsvText(customCsv);
  assert.equal(customRows.length,1);
  assert.equal(customRows[0]['产品名'],'示例品牌,无痕款');
});

test('buildParamsFromRow produces valid listing-params compatible with feishu: null profile',()=>{
  const params=buildParamsFromRow({
    款号:'ST001',
    产品名:'无痕文胸',
    零售价:'298',
    材质:'95%棉，5%氨纶',
    尺码:'M/L/XL',
    卖点:'无钢圈 透气',
    详情文案:'舒适亲肤',
    图包目录:'D:\\packs\\ST001\\pack',
    上市年份季节:'2025年春季',
    主图11覆盖:'主图/1.jpg;主图/2.jpg',
    颜色图覆盖:'黑色=颜色图/1.jpg',
  });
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
  const check=validateSkillConfig({profile,rules:{},params,offline:true});
  assert.equal(check.ok,true);
  assert.deepEqual(params.overrides.main11Files,['主图/1.jpg','主图/2.jpg']);
  assert.deepEqual(params.overrides.colorFiles,{黑色:'颜色图/1.jpg'});
  assert.equal(params.overrides.season,'2025年春季');
});
