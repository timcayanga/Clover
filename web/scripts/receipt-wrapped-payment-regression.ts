import assert from 'node:assert/strict'
import {parseReceiptText} from '../lib/split-bill'
const cases:[string,string[],string?][]=[
 ['1 x Pork 130.00|GCash Payment 130.00',['Pork:130.00']],
 ['1 x Pork 130.00|Card Tender 130.00',['Pork:130.00']],
 ['1 x Pork 100.00|+ Extra Egg PHP 30.00',['Pork:100.00','Pork (Extra Egg):30.00']],
 ['1 x Pork 100.00|+ Extra Egg|30.00',['Pork:100.00','Pork (Extra Egg):30.00']],
 ['1 x Pork 100.00|+ Egg|15.00|+ Egg|15.00',['Pork:100.00','Pork (Egg):15.00','Pork (Egg):15.00']],
 ['1 x Pork|Adobo|No garlic|130.00',['Pork Adobo (No garlic):130.00']],
 ['1 x Pork 150.00|Discount 20.00',['Pork:150.00'],'20.00'],
 ['1 x Pork 150.00|Less SC Discount -20.00',['Pork:150.00','Pork (Less SC Discount):-20.00']],
 ['1 x Pork 120.00|GCash Payment Fee 10.00',['Pork:120.00','GCash Payment Fee:10.00']],
 ['1 x P0rk 65.00|1 x P0rk 65.00',['P0rk:65.00','P0rk:65.00']],
 ['1 x Pork 130.00|GCash Payment 120.00',['Pork:130.00']],
]
let failed=0
for(const [lines,expected,discount] of cases){
 const raw=('BAY CAFE|SALES INVOICE|2026-11-05|Qty Description Amount|'+lines+'|TOTAL PHP 130.00').replaceAll('|','\n')
 const v=parseReceiptText(raw)
 try {assert.equal(v.receiptText,raw);assert.equal(v.requiresReview,true);assert.deepEqual(v.items.map(i=>i.description+':'+i.amount),expected);assert.equal(v.discount,discount??null);assert.equal(v.total,'130.00')}
 catch(e){failed++;console.log(lines,String(e))}
}
console.log({failed,total:cases.length});process.exitCode=Number(failed>0)
