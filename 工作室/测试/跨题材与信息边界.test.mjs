import {test} from 'node:test';
import assert from 'node:assert/strict';
import {classifyDialogueMode,parseScreenplayMarkdown} from '../源码/剧本解析.mjs';
import {auditScreenplayQuality} from '../源码/剧本体检.mjs';
import {analyzeShotDirectingRisks} from '../源码/导演体检.mjs';
import {auditWorldStages} from '../源码/台账核验.mjs';
import {auditCharacterCard} from '../源码/角色卡核验.mjs';
import {readingChanges} from '../源码/分集复用核对.mjs';

const policy={systemSpeakers:['器灵'],announcementSpeakers:['山神'],blindReviewRedactions:{
  privateSystemLeakTerms:['暗号'],publicExemptSpeakers:['器灵','山神'],
}};
const scene=line=>'# 雾夜\n## 场 1｜山路 · 夜\n'+line+'\n## 集末状态\n破伞留在门口';
const audit=(line,opts)=>auditScreenplayQuality(scene(line),{syncPolicy:policy,...opts});

test('声源按项目和表演方式定位。向导、公播公告与公开动作均不能通过私域检查',()=>{
  for (const sp of ['向导','山路向导','提示员','公告员','老法则']) assert.equal(classifyDialogueMode(sp,'画外',policy),'画外声源');
  assert.equal(classifyDialogueMode('器灵','画外',policy),'画外系统');
  assert.equal(classifyDialogueMode('山神','画外',policy),'画外公告');
  for (const line of ['**山路向导〔开口〕**　暗号是梅。','**器灵〔开口〕**　暗号是梅。','**山神〔画外〕**　暗号是梅。','直播大屏对所有人公开她的暗号。']) {
    assert.match(audit(line).错误.join(),/泄密/);
  }
  for (const line of ['**器灵〔画外〕**　暗号是梅。','**向导〔闭口 OS〕**　暗号是梅。','私域显示暗号，仅她可见。']) {
    assert.doesNotMatch(audit(line).错误.join(),/泄密/);
  }
  for (const text of ['山路向导[画内开口]说道“暗号是梅。”','大屏对全场公开暗号。']) {
    const result=analyzeShotDirectingRisks({seg:'S01',duration:5,prompt:'【画面与声音】\n0–5s '+text,refs:[]},{syncPolicy:policy});
    assert.match(result.errors.join(),/泄密/);
  }
});

test('角色集合沿用别名，区分未识别、明确具名和群声。卡片只有出处不足以核实内容',()=>{
  const line='**小汐〔开口〕**　等等。';
  assert.deepEqual(audit(line,{cast:{cards:[['郝小汐','小汐']]}}).指标.角色对照.待核,[]);
  assert.deepEqual(audit(line,{cast:{cards:[]}}).指标.角色对照.待核,['小汐']);
  assert.deepEqual(audit(line,{cast:{cards:[],incidental:['小汐']}}).指标.角色对照.待核,[]);
  assert.match(audit(line,{finalDraft:true,targetSec:6,cast:{cards:[],required:['小汐'],incidental:['小汐']}}).错误.join(),/小汐.*具名/);
  assert.match(audit('他低头。',{finalDraft:true,targetSec:6,cast:{cards:[],required:['无声侍卫']}}).错误.join(),/无声侍卫/);
  const card=auditCharacterCard({markdown:'---\nname: 小汐\naliases: []\nfirst_chapter: 1\nasset_id: Id\n---\n|身份定位|第1章|\n|底线|场1|'});
  assert.equal(card.warnings.length,3);
});

test('世界规则占位只对本集明确依赖项阻断，换题材核实中文数量与自定单位',()=>{
  const markdown='| 起始章 | 生效规则与限制 |\n| --- | --- |\n| 第1章 | 出城须有令牌 |\n| 第2章 | <占位> |';
  assert.equal(auditWorldStages({markdown}).warnings.length,1);
  assert.equal(auditWorldStages({markdown,requiredChapters:[1]}).errors.length,0);
  assert.equal(auditWorldStages({markdown,requiredChapters:[2,3]}).errors.length,2);
  const parse=text=>parseScreenplayMarkdown(scene(text));
  const old=parse('二十支箭，三包药，两把钥匙，三锭银。');
  const units={readingUnits:['锭','(.+)']};
  assert.deepEqual(readingChanges(old,parse('20支箭，3包药，2把钥匙，3锭银。'),units).数值变化,[]);
  assert.deepEqual(readingChanges(old,parse('单箭，药包和钥匙都没了。'),units).旧稿独有数字,['20支','3包','2把','3锭']);
  assert.deepEqual(readingChanges(parse('伸出一只手，握住一把刀，只剩一支木桨。'),parse('伸出一只手，握住一把刀，只剩1支木桨。'),units).数值变化,[]);
});
