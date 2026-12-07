import test from 'node:test';
import assert from 'node:assert/strict';
import {applyUniversalSizeChart} from '../v3-size-chart-universal.mjs';

test('applyUniversalSizeChart retries remaining blank cells once before throwing SIZE_DRAWER_READBACK_MISMATCH',async()=>{
  const filledCells=new Map();
  let saveClicked=false;
  const cols=['上胸围','下胸围','上下胸围差'];
  const buildState=()=>{
    const val=(col,row,n)=>filledCells.get(`${col}:${row}:${n}`)??'';
    return {
      challenge:false,
      opened:true,
      inputReady:true,
      checked:[true,false,true],
      saveReady:true,
      errors:[],
      rows:[
        {
          label:'M',
          row:'0',
          values:[
            [val(0,0,0),val(0,0,1)],
            [val(1,0,0)],
            [val(2,0,0),val(2,0,1)],
          ],
        },
      ],
    };
  };

  let firstDrop=true;
  const mockPage={
    async evaluate(_fn,opts){
      if(opts?.mode==='saved')return saveClicked;
      return buildState();
    },
    async waitForFunction(){return true;},
    async fill(selector,value){
      const colName=cols.find(c=>selector.includes(`td[label="${c}"]`));
      const col=cols.indexOf(colName);
      const row=Number(selector.match(/data-next-table-row="(\d+)"/)?.[1]??0);
      const n=Number(selector.match(/>> nth=(\d+)/)?.[1]??0);
      if(firstDrop&&col===0&&row===0&&n===1){
        firstDrop=false;
        return;
      }
      filledCells.set(`${col}:${row}:${n}`,value);
    },
    async press(){},
    async click(selector){
      if(String(selector).includes('button.next-btn-primary'))saveClicked=true;
    },
  };

  const res=await applyUniversalSizeChart({
    p:mockPage,
    task:{handOff:async()=>{}},
    approval:'save-size-drawer-only',
    sizeChart:{
      status:'complete',
      source:'test',
      columns:cols,
      rangeFlags:[true,false,true],
      rows:[{size:'M',upperBust:[85,91],underbust:[75],difference:[10,16]}],
    },
  });

  assert.equal(res.saved,true);
  assert.equal(filledCells.get('0:0:1'),'91');
});
