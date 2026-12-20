// 派活产出：卡片上显示哪些、缩略图几张、能不能复制到项目、留几天的默认和“不留”的保护
import test from 'node:test';
import assert from 'node:assert/strict';
import { outputsView, canCopy, outputsKeep, copiedDir, shownOf, isImage, baseOf } from '../src/core/outputs.js';

const box = '/d/outputs/pg-1', proj = '/p/x/.local/generated';

test('显示哪份：复制进项目的优先，没复制就是收件箱里的；旧记录只有 files', () => {
  assert.deepEqual(shownOf({ files: [`${proj}/a.png`], outputs: [`${box}/a.png`], copied: [`${proj}/a.png`] }), [`${proj}/a.png`]);
  assert.deepEqual(shownOf({ files: [], outputs: [`${box}/a.png`], copied: [] }), [`${box}/a.png`]);
  assert.deepEqual(shownOf({ files: ['/old/a.png'] }), ['/old/a.png']);
  assert.deepEqual(shownOf(null), []);
  assert.deepEqual(shownOf({ files: ['web/src/a.js'] }), [], '相对路径不显示（应用不给看、也打不开）');
});

test('缩略图最多 4 张，多的记 +N；不是图的单列', () => {
  const imgs = ['1.png', '2.JPG', '3.webp', '4.gif', '5.svg', '6.jpeg'].map(f => `${box}/${f}`);
  const v = outputsView({ files: [...imgs, `${box}/sprites.json`], outputs: [], copied: [] });
  assert.equal(v.thumbs.length, 4); assert.equal(v.more, 2);
  assert.deepEqual(v.other, [`${box}/sprites.json`]);
  assert.equal(v.all.length, 7);
  assert.ok(isImage('a.PNG') && !isImage('a.html') && !isImage('png'));
  assert.equal(baseOf('C:\\x\\y.png'), 'y.png');
});

test('复制到项目：还没复制、收件箱里有才给', () => {
  assert.equal(canCopy({ outputs: [`${box}/a.png`], copied: [] }), true);
  assert.equal(canCopy({ outputs: [`${box}/a.png`], copied: [`${proj}/a.png`] }), false);
  assert.equal(canCopy({ files: ['/old/a.png'] }), false, '旧记录没有收件箱');
  assert.equal(canCopy(null), false);
});

test('留几天：没写 30，0 不留、-1 永久；没开“跑完复制到项目”时 0 当 30', () => {
  assert.equal(outputsKeep({}), 30);
  assert.equal(outputsKeep({ outputs: { keepDays: 7 } }), 7);
  assert.equal(outputsKeep({ outputs: { keepDays: 0 } }), 0);
  assert.equal(outputsKeep({ outputs: { keepDays: 0 }, codex: { imageCopy: false } }), 30);
  assert.equal(outputsKeep({ outputs: { keepDays: -1 }, codex: { imageCopy: false } }), -1);
  assert.equal(outputsKeep({ outputs: { keepDays: 'x' } }), 30);
});

test('复制到哪：项目里的写相对路径', () => {
  assert.equal(copiedDir([`${proj}/a.png`], '/p/x'), '.local/generated');
  assert.equal(copiedDir([`${proj}/a.png`], '/q'), proj);
  assert.equal(copiedDir([], '/p/x'), '');
});

test('部分交付与试画分开处理，收件箱警示不显示内部路径，补齐后消失',async()=>{
  const {runOut}=await import('../src/backend/adapt.js');
  const media=globalThis.matchMedia;
  let outputsHTML;
  try {
    globalThis.matchMedia=()=>({matches:true});
    ({outputsHTML}=await import('../src/views/outputs.js'));
  } finally {
    if(media) globalThis.matchMedia=media;
    else delete globalThis.matchMedia;
  }
  const outputs=[box+'/one.png',box+'/two.png'],copied=[proj+'/one.png'];
  const o=runOut({},{outputs,copied,copy_errors:['/private/should-not-render']});
  assert.equal(o.copyIncomplete,true);
  assert.equal(runOut(o,{copy_errors:[]}).copyIncomplete,false);
  const partial={id:'test',toCwd:'/p/x',out:{outputs,copied,incomplete:true}};
  const body=String(outputsHTML(partial));
  assert.match(body,/role="status"/);
  assert.match(body,/data-action="out-copy"/);
  assert.doesNotMatch(body,/should-not-render/);
  assert.doesNotMatch(String(outputsHTML({id:'trial',out:{outputs},imageCheck:true})),/data-action="out-copy"/);
});
