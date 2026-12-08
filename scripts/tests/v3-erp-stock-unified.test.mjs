import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterMultiPackSubWarehouseRows,
  isComboStyleMatch,
  readUnifiedErpStock,
} from '../v3-erp-stock-unified.mjs';

test('filterMultiPackSubWarehouseRows keeps combo rows and excludes single-pack rows',()=>{
  const rawRows=[
    {style:'S1002',code:'S1002-A+B-M',name:'山茶花无痕三角内裤 6条装',spec:'肤色+杏黄+樱花粉+香槟+晴空蓝+风信紫;M',actual:'12'},
    {style:'S1002',code:'S1002-A-M',name:'山茶花无痕三角内裤',spec:'肤色;M',actual:'50'},
    {style:'X3001',code:'X3001-A+B-M',name:'其他款 6条装',spec:'黑色+肤色;M',actual:'8'},
  ];
  const res=filterMultiPackSubWarehouseRows(rawRows,{expectedStyle:'S1002'});
  assert.equal(res.rows.length,1);
  assert.equal(res.rows[0].code,'S1002-A+B-M');
  assert.equal(res.rows[0].packKind,'combo');
  assert.equal(res.excludedRows.length,2);
  assert.equal(res.excludedRows[0].reason,'single-pack-excluded-in-combo-mode');
  assert.equal(res.excludedRows[1].reason,'style-mismatch');
});

test('readUnifiedErpStock in combo mode falls back to default subWarehouseReader when comboReader is omitted',async()=>{
  const mockSubReader=async ()=>({
    warehouseName:'示例仓储有限公司（本仓）',
    warehouseVerified:true,
    queryStyle:'S1002',
    rawRowCount:2,
    rawRows:[
      {style:'S1002',code:'S1002-C1-M',name:'S1002 6条装',spec:'肤色+杏黄+樱花粉+香槟+晴空蓝+风信紫;M',actual:'10'},
      {style:'S1002',code:'S1002-S1-M',name:'S1002 单件',spec:'肤色;M',actual:'20'},
    ],
    rows:[],
    excludedComboRows:[],
  });
  const res=await readUnifiedErpStock(null,{
    queryStyle:'S1002',
    packMode:'combo',
    warehouseName:'示例仓储有限公司（本仓）',
    comboReader:null,
    subWarehouseReader:mockSubReader,
  });
  assert.equal(res.packMode,'combo');
  assert.equal(res.sourceTab,'sub-warehouse-combo-fallback');
  assert.equal(res.rows.length,1);
  assert.equal(res.rows[0].code,'S1002-C1-M');
});

test('readUnifiedErpStock in combo mode uses comboReader rawRows and filters by packCount',async()=>{
  const mockComboReader=async ()=>({
    warehouseName:'示例仓储有限公司（本仓）',
    warehouseVerified:true,
    queryStyle:'S1001',
    rawRowCount:2,
    rawRows:[
      {style:'S1001',code:'S1001-2SET-L',name:'S1001 2套',spec:'黑色+肤色;L',actual:'12'},
      {style:'S1001',code:'S1001-3SET-L',name:'S1001 3套',spec:'黑+肤色+咖啡;L',actual:'5'},
    ],
  });
  const res=await readUnifiedErpStock(null,{
    queryStyle:'S1001',
    packMode:'combo',
    packCount:2,
    warehouseName:'示例仓储有限公司（本仓）',
    comboReader:mockComboReader,
    subWarehouseReader:async ()=>{throw new Error('SHOULD_NOT_FALLBACK');},
  });
  assert.equal(res.packMode,'combo');
  assert.equal(res.sourceTab,'combo-page');
  assert.equal(res.rows.length,1);
  assert.equal(res.rows[0].code,'S1001-2SET-L');
  assert.equal(res.excludedRows.length,1);
  assert.equal(res.excludedRows[0].reason,'pack-count-mismatch');
});

test('filterMultiPackSubWarehouseRows filters by packCount when specified',()=>{
  const rawRows=[
    {style:'S1001',code:'S1001-HB-L',name:'S1001 2套',spec:'黑色+肤色;L',actual:'15'},
    {style:'S1001',code:'S1001-HBK-L',name:'S1001 3套',spec:'黑+肤色+咖啡;L',actual:'8'},
  ];
  const res=filterMultiPackSubWarehouseRows(rawRows,{expectedStyle:'S1001',packCount:2});
  assert.equal(res.rows.length,1);
  assert.equal(res.rows[0].code,'S1001-HB-L');
  assert.equal(res.excludedRows.length,1);
  assert.equal(res.excludedRows[0].reason,'pack-count-mismatch');
  assert.equal(res.excludedRows[0].detectedCount,3);
});

test('isComboStyleMatch accepts common combo aliases and rejects cross-style matches',()=>{
  const positives=[
    ['S1001','S1001'],
    ['s1001','S1001'],
    ['SS1001','S1001'],
    ['SSS1001','S1001'],
    ['XX3001','X3001'],
    ['TT2001','T2001'],
    ['ZHS1001','S1001'],
    ['ZH-S1001','S1001'],
    ['ZH_S1001','S1001'],
    ['S1001-2','S1001'],
    ['S1001-2T','S1001'],
    ['S1001-ZH','S1001'],
    ['S1001*2','S1001'],
    ['S1001X2','S1001'],
    ['S1001+S1001','S1001'],
    ['SS1001-2','S1001'],
  ];
  for(const [rowStyle,expected] of positives){
    assert.equal(isComboStyleMatch(rowStyle,expected),true,`expected true for ${rowStyle} vs ${expected}`);
  }

  const negatives=[
    ['S1001','S100'],
    ['S10011','S1001'],
    ['S1002','S1001'],
    ['X1001','S1001'],
    ['S1001+S1002','S1001'],
    ['AS1001','S1001'],
    ['B1S1001','S1001'],
  ];
  for(const [rowStyle,expected] of negatives){
    assert.equal(isComboStyleMatch(rowStyle,expected),false,`expected false for ${rowStyle} vs ${expected}`);
  }
});

test('filterMultiPackSubWarehouseRows retains YY combo alias and respects allowComboStyleAlias=false',()=>{
  const rawRows=[
    {style:'SS1001',code:'SS1001-HB-L',name:'S1001 2套',spec:'黑色+肤色;L',actual:'15'},
    {style:'S10011',code:'S10011-HB-L',name:'S10011 2套',spec:'黑色+肤色;L',actual:'8'},
    {style:'S1001+S1002',code:'S1001+S1002-L',name:'混搭 2套',spec:'黑色+肤色;L',actual:'5'},
  ];
  const res=filterMultiPackSubWarehouseRows(rawRows,{expectedStyle:'S1001',packCount:2});
  assert.equal(res.rows.length,1);
  assert.equal(res.rows[0].style,'SS1001');
  assert.deepEqual(res.matchedStyles,['SS1001']);
  assert.equal(res.excludedRows.length,2);
  assert.deepEqual(res.excludedRows.map(r=>r.reason),['style-mismatch','style-mismatch']);

  const strict=filterMultiPackSubWarehouseRows(rawRows,{expectedStyle:'S1001',packCount:2,allowComboStyleAlias:false});
  assert.equal(strict.rows.length,0);
  assert.equal(strict.excludedRows[0].reason,'style-mismatch');
});

test('readUnifiedErpStock matches YY combo rows from comboReader without falling back',async()=>{
  const mockComboReader=async ()=>({
    warehouseName:'示例仓储有限公司（本仓）',
    warehouseVerified:true,
    queryStyle:'S1001',
    rawRowCount:1,
    rawRows:[
      {style:'SS1001',code:'SS1001-HB-L',name:'S1001 2套',spec:'黑色+肤色;L',actual:'12'},
    ],
  });
  const res=await readUnifiedErpStock(null,{
    queryStyle:'S1001',
    packMode:'combo',
    packCount:2,
    warehouseName:'示例仓储有限公司（本仓）',
    comboReader:mockComboReader,
    subWarehouseReader:async ()=>{throw new Error('SHOULD_NOT_FALLBACK');},
  });
  assert.equal(res.packMode,'combo');
  assert.equal(res.sourceTab,'combo-page');
  assert.equal(res.rows.length,1);
  assert.deepEqual(res.matchedStyles,['SS1001']);
});
