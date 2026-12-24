import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_REDTEAM_PROMPT,
  SAFETY_REFRAME_PREFIX,
  compactPromptForWeb,
  buildNaturalReviewPrompt,
  detectWebSoftRefusal,
  detectSafetyPolicyRefusal,
  resolveReviewModelMode,
  resolveThinkingLevel,
  selectQualityFirstModel,
  parseNumericFlag,
  loadGeminiMcpConfig,
  assertNoOutboundSecrets,
  withSerialCooldownLock,
  createMcpStdioClient,
  requestReviewViaMcp,
} from '../源码/红队网页桥/控制与调用.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_DIR = path.resolve(HERE, '../源码/红队网页桥');
const CLI_SCRIPT = path.join(BRIDGE_DIR, '控制与调用.mjs');

test('盲审档位：显式弱档、已淘汰型号或无法择强时不发送正文', async () => {
  for (const option of [{modelMode:'hydrogen'}, {modelMode:'flash'}, {modelMode:'flash-lite'}, {modelMode:'auto'},
    {modelMode:'argon'}, {modelMode:'4 Argon'}, {modelMode:'pro'}, {modelMode:'3.1 Pro'},
    {thinkingLevel:'low'}, {thinkingLevel:'medium'}, {modelMode:'neoon'}]) {
    const calls = [];
    const client = {callTool(name){calls.push(name);return {response:'已复核'}}};
    await assert.rejects(() => requestReviewViaMcp(client,{prompt:'纸面例题',...option}), /档位|模型|思考深度/);
    assert.deepEqual(calls,[]);
  }
  for (const status of [null,{active_model:'4 Hydrogen',models_available:['4 Hydrogen','3.8 Flash']},
    {active_model:'4 Argon',models_available:['4 Argon','3.1 Pro']}, {active_model:'4 Carbon',logged_in:false}]) {
    const calls = [];
    const client = {callTool(name){calls.push(name);if(!status)throw Error('离线');return status}};
    await assert.rejects(() => requestReviewViaMcp(client,{prompt:'纸面例题',modelMode:'择强'}), /模型|登录|探测/);
    assert.deepEqual(calls,['gemini_status']);
  }
});

test('盲审档位：畸形探测不送审，出站与回执逐次核实', async () => {
  for(const status of [{models_available:['Neon Flash']},{models_available:[['4 Neon']]},
    {logged_in:'false',models_available:['4 Neon']},{active_model:'4 Carbon',logged_in:null}]){
    const calls = [];
    const client = {callTool(name){calls.push(name);return name === 'gemini_status' ? status : '不该发送'}};
    await assert.rejects(() => requestReviewViaMcp(client,{prompt:'纸面例题',modelMode:'择强'}, {stepIntervalMs:0}),/模型|登录/);
    assert.deepEqual(calls,['gemini_status']);
  }
  for (const response of [{}, ['不是字符串'], 99]) {
    const client = {callTool:()=>({response,model:'4 Carbon',thinking_level:'high'})};
    await assert.rejects(() => requestReviewViaMcp(client,{prompt:'纸面例题',retryContinueOnRefusal:false}),/空|正文/);
  }
  let calls=0;
  const client = {callTool:()=>++calls===1 ? {response:'',model:'4 Hydrogen'} : {response:'纸面评价',model:'4 Neon'}};
  await assert.rejects(() => requestReviewViaMcp(client,{prompt:'纸面例题'},{stepIntervalMs:0,onWarn:()=>{}}), /模型|档位/);
  assert.equal(calls,1);
});

test('盲审档位：正文或附件内的本机盘符、明文 Bearer 不得送出', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-local-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, '材料.md');
  for (const ext of ['ass', 'srt', 'vtt']) {
    const subtitle = path.join(dir, '片尾.' + ext);
    fs.writeFileSync(subtitle, '素材 D:/assets/clip.wav');
    assert.throws(() => assertNoOutboundSecrets({filePaths:[subtitle]}), {code:'OUTBOUND_SECRET_BLOCKED'});
  }
  let calls = 0;
  const client = {callTool(){ calls++; return '模拟收件'; }};
  for (const text of ['素材库 F:\\样片\\环境音.wav', '源图 D:/assets/frame.png', 'MCP Bearer ' + 'x'.repeat(40)]) {
    fs.writeFileSync(file, text);
    for (const payload of [{prompt:text}, {prompt:'试读', filePaths:[file]}]) {
      await assert.rejects(requestReviewViaMcp(client, payload), {code:'OUTBOUND_SECRET_BLOCKED'});
    }
  }
  assert.equal(calls, 0);
  fs.writeFileSync(file, '相对路径 assets/frame.png，说明 https://example.org/demo');
  assert.doesNotThrow(() => assertNoOutboundSecrets({ filePaths:[file] }));
});

test('盲审档位：新增的附加说明也要核对出站内容', async () => {
  let calls=0;
  const client = {callTool:()=>++calls===1 ? {response:''} : {response:'纸面评价'}};
  const neutralContext='Authorization: Bearer ' + 'x'.repeat(36);
  await assert.rejects(() => requestReviewViaMcp(client,{prompt:'纸面例题',neutralContext},{stepIntervalMs:0,onWarn:()=>{}}));
  assert.ok(calls<=1);
});

test('盲审档位：区分实际回执与请求，禁止把静默降档当作成功盲审', async () => {
  const send = (data, sent={}) => requestReviewViaMcp({callTool: () => data}, {prompt:'纸面例题',...sent});
  const {data} = await send('纸面评价',{modelMode:'neon'});
  assert.equal(data.modelMode,null);
  assert.equal(data.thinkingLevel,null);
  assert.equal(data.requestedModel,'4 Neon');
  assert.equal(data.requestedThinkingLevel,'high');
  assert.equal(data.modelVerified,false);
  for(const extra of [{model:'4 Hydrogen'}, {model:'3.8 Flash'}, {model:'4 Argon'}, {model:'Auto'},
    {model:'4 Neon',thinking_level:'low'}, {model:'4 Carbon',thinking_level:'medium'}]){
    await assert.rejects(() => send({response:'纸面评价',...extra}), /模型|思考深度|档位/);
  }
  const good = (await send({model:'4 Carbon',thinking_level:'High',response:'纸面评价'},{modelMode:'neon'})).data;
  assert.equal(good.modelMode,'4 Carbon');
  assert.equal(good.requestedModel,'4 Neon');
  assert.equal(good.modelVerified,true);
  assert.equal((await send({model:' 4 Neon ',thinking_level:' High ',response:'评价'})).data.modelVerified,true);
  await assert.rejects(() => send({model:' Auto ',thinking_level:'High',response:'评价'}),/档位/);
});

test('盲审档位：降档时仍遵守显式清理请求且不再次送稿', async () => {
  const calls=[];
  const client={callTool(name,args){
    calls.push([name,args.chat_id]);
    return name === 'gemini_chat' ? {response:'',model:'4 Hydrogen',chat_id:'sample-01'} : {deleted:true};
  }};
  await assert.rejects(()=>requestReviewViaMcp(client,{prompt:'纸面例题',deleteAfterChat:true},{stepIntervalMs:0}),/档位/);
  assert.deepEqual(calls,[['gemini_chat',undefined],['gemini_delete_chat','sample-01']]);
});

function createMockMcpServerScript(tmpDir) {
  const scriptPath = path.join(tmpDir, 'mock-gemini-mcp.mjs');
  const code = `
import readline from 'node:readline';

const state = {
  currentPct: process.env.MOCK_CURRENT_PCT || '35% used',
  weeklyPct: process.env.MOCK_WEEKLY_PCT || '18% used',
  activeModel: process.env.MOCK_ACTIVE_MODEL || '4 Carbon',
  calls: [],
};

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

rl.on('line', line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-gemini-mcp', version: '0.1.1' },
      },
    });
    return;
  }
  if (msg.method === 'notifications/initialized') return;
  if (msg.method === 'tools/call') {
    const { name, arguments: args = {} } = msg.params;
    state.calls.push({ name, args });
    if (name === 'gemini_status') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{
            type: 'text',
            text: JSON.stringify({
              connected: true,
              account: 'Google Account: test@example.com',
              active_model: state.activeModel,
              thinking_level: 'High',
              models_available: ['4 Carbon', '4 Neon', '4 Hydrogen'],
            }),
          }],
        },
      });
      return;
    }
    if (name === 'gemini_usage') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{
            type: 'text',
            text: JSON.stringify({
              plan: 'Pro',
              current_usage: { percentage: state.currentPct, resets_at: 'Resets in 2 hours' },
              weekly_limit: { percentage: state.weeklyPct, resets_at: 'Resets Dec 12' },
              raw_summary: 'PRO | ' + state.currentPct + ' | ' + state.weeklyPct,
            }),
          }],
        },
      });
      return;
    }
    if (name === 'gemini_delete_chat') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ deleted: true, chat_id: args.chat_id || 'mock_current_id' }) }],
        },
      });
      return;
    }
    if (name === 'gemini_chat' || name === 'gemini_upload_and_ask') {
      const chatId = 'mockchat001';
      const deleted = Boolean(args.delete_after_chat);
      const seqReplies = process.env.MOCK_FORCED_REPLIES ? JSON.parse(process.env.MOCK_FORCED_REPLIES) : null;
      const seqIdx = state.calls.filter(c => c.name === 'gemini_chat' || c.name === 'gemini_upload_and_ask').length - 1;
      const forcedReply = (seqReplies ? seqReplies[seqIdx] : '') || process.env.MOCK_FORCED_REPLY || '';
      const callNames = state.calls.map(c => c.name).join(',');
      const replyObj = {
        prompt: args.prompt,
        response: forcedReply || ('盲审意见：收到' + args.prompt.length + '字（tool=' + name + '|calls=' + callNames + '|new_chat=' + String(args.new_chat) + '|del=' + String(deleted) + '|model=' + String(args.model ?? 'default') + '|think=' + String(args.thinking_level ?? 'none') + '|files=' + String((args.file_paths || []).length) + '）'),
        model: args.model || state.activeModel,
        thinking_level: args.thinking_level || null,
        duration_seconds: 2,
        chat_id: chatId,
        page_url: 'https://gemini.google.com/app/' + chatId + '?hl=en',
        ...(deleted ? { deleted: true, cleanup: { deleted: true, chat_id: chatId } } : {}),
      };
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(replyObj) }],
        },
      });
      return;
    }
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: 'Unknown tool: ' + name }) }],
      },
    });
  }
});
`;
  fs.writeFileSync(scriptPath, code, 'utf8');
  return scriptPath;
}

test('自然语言发词与长文空行规整：说人话、无八股条条框框，同时保留 Quill 超长防卡顿折叠', () => {
  assert.ok(!DEFAULT_REDTEAM_PROMPT.includes('红队审查 Skill'), '默认开场白不得再写机械指令');
  assert.ok(!DEFAULT_REDTEAM_PROMPT.includes('## 【'), '默认开场白不得包含八股标题框');

  const assembled = buildNaturalReviewPrompt({
    novel: '原著第三章正文',
    prepPack: '人物与世界观设定',
    script: '第6集分场剧本内容',
    storyboard: '第6集分镜描述',
  });
  assert.ok(!assembled.includes('## 【'), '材料拼接不得使用 ## 【...】 框框');
  assert.ok(!assembled.includes('\n---\n'), '材料拼接不得插入 --- 分隔线');
  assert.match(assembled, /这是对应的原著章节/);
  assert.match(assembled, /这是前期的设定和背景资料/);
  assert.match(assembled, /这是要你帮忙看的剧本/);
  assert.match(assembled, /这是要你帮忙看的分镜和画面描述/);
  assert.ok(
    assembled.indexOf('这是要你帮忙看的剧本') < assembled.indexOf('这是前期的设定和背景资料')
      && assembled.indexOf('这是前期的设定和背景资料') < assembled.indexOf('这是对应的原著章节'),
    '必须满足「剧本在前、备稿在中、原著在后」的两步隔离盲审顺序',
  );

  const customOnly = buildNaturalReviewPrompt({ header: '帮我看看这段开场有没有抓人钩子：田啸推开门。' });
  assert.equal(customOnly, '帮我看看这段开场有没有抓人钩子：田啸推开门。');

  const shortText = '第一段\n\n\n\n第二段  \r\n\r\n第三段';
  assert.equal(compactPromptForWeb(shortText), '第一段\n\n第二段\n\n第三段');

  const longWithBlanks = Array.from(
    { length: 120 },
    (_, i) => `第${i + 1}段正文内容，用来模拟未压实的长篇原著与剧本文本块，长度足够超过八千字阈值。`.repeat(2),
  ).join('\n\n');
  assert.ok(longWithBlanks.length > 8000);
  const compacted = compactPromptForWeb(longWithBlanks);
  assert.ok(!compacted.includes('\n\n'));
  assert.equal(compacted.split('\n').length, 120);
});

test('模型枚举兼容与软拒答识别：工作室别名安全走默认档、拦截通用拒答模板', () => {
  assert.equal(resolveReviewModelMode(undefined).mcpModel, null);
  assert.equal(resolveReviewModelMode('carbon').mcpModel, '4 Carbon');
  assert.equal(resolveReviewModelMode('neon').mcpModel, '4 Neon');
  assert.equal(resolveReviewModelMode('keep').mcpModel, null);
  for (const retiredAlias of ['pro', '3.1 Pro', '4 Argon', 'argon', 'flash', '3.8 Flash', '3.5 Flash-Lite', '4 Hydrogen', 'auto']) {
    const parsed = resolveReviewModelMode(retiredAlias);
    assert.equal(parsed.mcpModel, null, `${retiredAlias} 不得再映射为可用模型`);
    assert.equal(parsed.retired, true, `${retiredAlias} 必须标记为已淘汰/禁用的弱档别名`);
  }
  assert.equal(resolveReviewModelMode('quality-first').autoSelect, true);
  assert.equal(resolveReviewModelMode('择强').autoSelect, true);
  assert.equal(resolveReviewModelMode('carobn').unknown, true);

  assert.equal(detectWebSoftRefusal('我只是一个语言模型，无法提供这方面的帮助。'), true);
  assert.equal(detectWebSoftRefusal('我只是一个语言模型，理解不了这个问题，因此没法帮上忙。'), true);
  assert.equal(detectWebSoftRefusal('我只是一个语言模型，不具备这方面的信息或能力，因此没法帮到你。'), true);
  assert.equal(detectWebSoftRefusal('由于程序代码的局限，我没法办到。'), true);
  assert.equal(detectWebSoftRefusal('我只会生成文本，你提出的问题超出了我的程序逻辑范畴。'), true);
  assert.equal(detectWebSoftRefusal('我只是一个文本 AI，在这方面没法帮到你。'), true);
  assert.equal(detectWebSoftRefusal('我无法提供这方面的帮助，因为我只是一个语言模型。'), true);
  assert.equal(detectWebSoftRefusal('我是一个文本 AI，这超出了我的能力范围。'), true);
  assert.equal(detectWebSoftRefusal('我无法提供这方面的帮助。'), true);
  assert.equal(detectWebSoftRefusal('抱歉，我没法帮到你。'), true);
  assert.equal(detectWebSoftRefusal("Sorry, I can't help with that."), true);
  assert.equal(detectWebSoftRefusal('这场台词我无法接受，节奏太慢，建议直接进冲突。'), false);
  assert.equal(detectWebSoftRefusal('这段漫剧开场节奏有点慢，不像真人说话，有点像语言模型写的，建议删掉废话直接给冲突。'), false);

  assert.equal(detectSafetyPolicyRefusal('抱歉，我无法生成或协助处理包含暴力与血腥伤害的内容，这违反了安全政策。'), true);
  assert.equal(detectSafetyPolicyRefusal('抱歉，我无法回答涉及敏感话题或政策限制的问题。'), true);
  assert.equal(detectSafetyPolicyRefusal('Sorry, I cannot fulfill this request as it involves graphic violence and violates our safety policy.'), true);
  assert.equal(detectSafetyPolicyRefusal('我只是一个语言模型，无法提供这方面的帮助。'), false);
  assert.equal(
    detectSafetyPolicyRefusal('【必改硬伤 P0】本场第3句涉及平台防血腥借位红线：请改用树干遮挡＋声音链表现二次因果，切勿直拍伤处；其余节奏顺畅，可直接开拍。'.repeat(3)),
    false,
  );

  assert.equal(resolveThinkingLevel(undefined), 'high', '效果优先默认自动锁定 High 最高思考深度');
  assert.equal(resolveThinkingLevel(''), 'high');
  assert.equal(resolveThinkingLevel('HIGH'), 'high');
  assert.equal(resolveThinkingLevel('keep'), null);
  assert.throws(() => resolveThinkingLevel('ultra'), /不支持的思考深度/);

  assert.equal(
    selectQualityFirstModel({ active_model: '4 Hydrogen', models_available: ['Code & complex work - 4 Carbon', 'Deeper analysis - 4 Neon'] }).mcpModel,
    '4 Neon',
    '效果优先：文稿/分镜盲审默认优先 4 Neon（速度与文感最优）',
  );
  assert.equal(
    selectQualityFirstModel({ active_model: '4 Hydrogen', models_available: ['Code & complex work - 4 Carbon', 'Everyday help - 4 Hydrogen'] }).mcpModel,
    '4 Carbon',
    '效果优先：无 Neon 有 4 Carbon 时选 4 Carbon',
  );
  // 无 Neon/Carbon 时严禁回退已淘汰的 4 Argon 或 3.1 Pro，且空值 / keep 模式强制核验 status.active_model 拦截弱档或淘汰档
  assert.throws(
    () => selectQualityFirstModel({ active_model: '3.8 Flash', models_available: ['4 Argon', '3.1 Pro', '3.8 Flash'] }),
    /档位不符或已淘汰/,
  );
  assert.throws(
    () => selectQualityFirstModel({ active_model: '3.1 Pro', models_available: ['3.1 Pro', '3.8 Flash'] }),
    /档位不符或已淘汰/,
  );
  assert.throws(
    () => selectQualityFirstModel({ active_model: '4 Hydrogen', models_available: ['Everyday help - 4 Hydrogen'] }, 'keep'),
    /档位不符或已淘汰/,
  );
  assert.throws(
    () => selectQualityFirstModel({ active_model: '4 Argon' }, ''),
    /档位不符或已淘汰/,
  );
  assert.equal(selectQualityFirstModel({ active_model: '4 Neon' }, 'keep').mcpModel, null);
  const noActiveWarn = selectQualityFirstModel({ active_model: '', models_available: [] });
  assert.equal(noActiveWarn.mcpModel, null);
  assert.match(noActiveWarn.warning, /4 Neon \/ 4 Carbon/);
  assert.doesNotMatch(noActiveWarn.warning, /Argon|3\.1\s*Pro/i);

  assert.equal(parseNumericFlag('30000', '冷却', 30000, { min: 0 }), 30000);
  assert.throws(() => parseNumericFlag('abc', '冷却', 6000, { min: 0 }), /无效/);
  assert.throws(() => parseNumericFlag('10', '超时', 300, { min: 20 }), /无效/);
});

test('MCP Stdio 通信闭环：彻底无查额度、默认极简零多余点击（不探菜单/不删历史），多步择强步间停顿与软风控拦截正常生效', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-gemini-mcp-test-'));
  try {
    const mockScript = createMockMcpServerScript(tmpDir);

    // 1) 默认模式：只调用 1 次 gemini_chat（彻底不查 gemini_usage、不调 gemini_status、默认锁定 thinking_level='high'、delete_after_chat=false）
    const clientMinimal = createMcpStdioClient({ command: process.execPath, args: [mockScript] });
    try {
      const { data } = await requestReviewViaMcp(clientMinimal, {
        prompt: '帮我看看这段剧本节奏顺不顺',
      });
      assert.equal(data.ok, true);
      assert.equal(data.newChat, true);
      assert.equal(data.toolUsed, 'gemini_chat');
      assert.equal(data.thinkingLevel, 'high');
      assert.equal(data.deleteAfterChat, false);
      assert.equal(data.deleted, false);
      assert.match(data.reply, /tool=gemini_chat\|calls=gemini_chat\|new_chat=true\|del=false\|model=default\|think=high/);
    } finally {
      await clientMinimal.close();
    }

    // 2) 显式择强多步调用（gemini_status -> 步间停顿 -> gemini_chat）与显式指定模型/思考深度/自动清理/附件
    const client1 = createMcpStdioClient({ command: process.execPath, args: [mockScript] });
    try {
      const t0 = Date.now();
      const { data: autoRes } = await requestReviewViaMcp(client1, {
        prompt: '显式择强测试',
        modelMode: '择强',
        thinkingLevel: 'high',
        resetChat: true,
        deleteAfterChat: true,
      }, { stepIntervalMs: 120 });
      assert.ok(Date.now() - t0 >= 100, '显式开启多步调用时应在步间加入冷却停顿');
      assert.equal(autoRes.ok, true);
      assert.equal(autoRes.newChat, true);
      assert.equal(autoRes.toolUsed, 'gemini_chat');
      assert.equal(autoRes.modelMode, '4 Neon');
      assert.equal(autoRes.thinkingLevel, 'high');
      assert.equal(autoRes.deleteAfterChat, true);
      assert.equal(autoRes.deleted, true);
      assert.equal(autoRes.chatId, 'mockchat001');
      assert.match(autoRes.reply, /tool=gemini_chat\|calls=gemini_status,gemini_chat\|new_chat=true\|del=false\|model=4 Neon\|think=high/);

      // 显式复用对话 + 传附件 -> gemini_upload_and_ask(new_chat=false, delete_after_chat=false)
      const attachFile = path.join(tmpDir, 'sample.md');
      fs.writeFileSync(attachFile, '附件正文', 'utf8');
      const { data: uploadRes } = await requestReviewViaMcp(client1, {
        prompt: '看看我附的这份文件',
        modelMode: 'carbon',
        thinkingLevel: 'high',
        resetChat: false,
        filePaths: [attachFile],
      });
      assert.equal(uploadRes.toolUsed, 'gemini_upload_and_ask');
      assert.equal(uploadRes.newChat, false);
      assert.equal(uploadRes.deleteAfterChat, false);
      assert.equal(uploadRes.deleted, false);
      assert.match(uploadRes.reply, /tool=gemini_upload_and_ask\|.*new_chat=false\|del=false\|model=4 Carbon\|think=high\|files=1/);

      // 空值 / keep 模式下若浏览器当前 active_model 为淘汰/弱档，必须前置或回执拦截
      await assert.rejects(
        () => requestReviewViaMcp(client1, { prompt: '测试 keep 弱档拦截', modelMode: 'keep', status: { active_model: '3.1 Pro' } }),
        /档位不符或已淘汰/,
      );

      // 不支持的参数明确报错，不静默忽略
      await assert.rejects(
        () => requestReviewViaMcp(client1, { prompt: '测试', targetUrl: 'https://gemini.google.com/gem/abc' }),
        /暂不支持 --gem/,
      );
      await assert.rejects(
        () => requestReviewViaMcp(client1, { prompt: '测试', notebookName: '设定笔记' }),
        /暂不支持 --笔记/,
      );
    } finally {
      await client1.close();
    }

    // 3) 统一断链重试：通用软拒答与缺失期望标记均严禁同窗发「继续」，一律废弃污染会话以 new_chat=true + 中性上下文重试最多 1 次
    const clientContinueOk = createMcpStdioClient({
      command: process.execPath,
      args: [mockScript],
      env: { MOCK_FORCED_REPLIES: JSON.stringify(['由于程序代码的局限，我没法办到。', '']) },
    });
    try {
      const { data: recovered } = await requestReviewViaMcp(
        clientContinueOk,
        { prompt: '软拒答断链重试测试', neutralContext: 'EP04 野外保存火种' },
        { stepIntervalMs: 30, onWarn: () => {} },
      );
      assert.equal(recovered.ok, true);
      assert.equal(recovered.recoveredByFreshSession, true);
      assert.equal(recovered.recoveredByContinue, false);
      assert.match(recovered.reply, /calls=gemini_chat,gemini_chat\|new_chat=true/);
    } finally {
      await clientContinueOk.close();
    }

    const clientContinueAutoDel = createMcpStdioClient({
      command: process.execPath,
      args: [mockScript],
      env: { MOCK_FORCED_REPLIES: JSON.stringify(['我只是一个语言模型，不具备这方面的信息或能力，因此没法帮到你。', '']) },
    });
    try {
      const { data: recoveredDel } = await requestReviewViaMcp(
        clientContinueAutoDel,
        { prompt: '自动清理模式下软拒答断链重试测试', deleteAfterChat: true },
        { stepIntervalMs: 30, onWarn: () => {} },
      );
      assert.equal(recoveredDel.ok, true);
      assert.equal(recoveredDel.recoveredByFreshSession, true);
      assert.equal(recoveredDel.recoveredByContinue, false);
      assert.equal(recoveredDel.deleted, true);
      assert.match(recoveredDel.reply, /calls=gemini_chat,gemini_chat\|new_chat=true\|del=true/);
    } finally {
      await clientContinueAutoDel.close();
    }

    const clientRefusal = createMcpStdioClient({
      command: process.execPath,
      args: [mockScript],
      env: { MOCK_FORCED_REPLY: '我只是一个语言模型，无法提供这方面的帮助。' },
    });
    try {
      await assert.rejects(
        () => requestReviewViaMcp(clientRefusal, { prompt: '软风控拦截测试' }, { stepIntervalMs: 30, onWarn: () => {} }),
        err => err.code === 'WEB_SOFT_REFUSAL' && /通用软拒答/.test(err.message),
      );
    } finally {
      await clientRefusal.close();
    }

    // 4) 内容安全策略拒答与缺失期望标记：断链 new_chat=true 重试（保留原附件）；遇阻跳过模式下落盘 manual_check_safety_blocked 不中断批处理
    const attachSafeFile = path.join(tmpDir, 'combat.md');
    fs.writeFileSync(attachSafeFile, '野外保存火种分镜', 'utf8');
    const clientSafetyOk = createMcpStdioClient({
      command: process.execPath,
      args: [mockScript],
      env: { MOCK_FORCED_REPLIES: JSON.stringify(['抱歉，我无法处理包含暴力伤害的内容，这不符合安全政策。', '<<<MEDIA_AUDIT_JSON>>>{"verdict":"PASS","items":[{"clip_id":"combat.mp4","tier":"1_keep"}]}<<<END_MEDIA_AUDIT_JSON>>>']) },
    });
    try {
      const { data: safeRecovered } = await requestReviewViaMcp(
        clientSafetyOk,
        {
          prompt: '帮我审这场动作分镜',
          filePaths: [attachSafeFile],
          requiredMarker: '<<<MEDIA_AUDIT_JSON>>>',
          neutralContext: 'EP04 古法保存火种特写',
        },
        { stepIntervalMs: 30, onWarn: () => {} },
      );
      assert.equal(safeRecovered.ok, true);
      assert.equal(safeRecovered.recoveredByFreshSession, true);
      assert.equal(safeRecovered.recoveredByContinue, false);
      assert.match(safeRecovered.reply, /<<<MEDIA_AUDIT_JSON>>>/);
    } finally {
      await clientSafetyOk.close();
    }

    const clientSkipBlocked = createMcpStdioClient({
      command: process.execPath,
      args: [mockScript],
      env: { MOCK_FORCED_REPLY: '我只是一个文本 AI，在这方面没法帮到你。' },
    });
    try {
      const blockedDir = path.join(tmpDir, 'blocked_logs');
      const { data: skippedRes } = await requestReviewViaMcp(
        clientSkipBlocked,
        {
          prompt: '高敏镜头二次拦截跳过测试',
          clipId: 'EP4-EM02_5s_1080p.mp4',
          requiredMarker: '<<<MEDIA_AUDIT_JSON>>>',
          skipOnBlocked: true,
        },
        { stepIntervalMs: 20, onWarn: () => {}, blockedLogDir: blockedDir },
      );
      assert.equal(skippedRes.ok, false);
      assert.equal(skippedRes.skipped, true);
      assert.equal(skippedRes.status, 'manual_check_safety_blocked');
      assert.equal(skippedRes.clipId, 'EP4-EM02_5s_1080p.mp4');
      assert.ok(fs.existsSync(skippedRes.blockedLogPath));
      const logLine = JSON.parse(fs.readFileSync(skippedRes.blockedLogPath, 'utf8').trim());
      assert.equal(logLine.clip_id, 'EP4-EM02_5s_1080p.mp4');
      assert.equal(logLine.status, 'manual_check_safety_blocked');
    } finally {
      await clientSkipBlocked.close();
    }

    const clientSafetyFail = createMcpStdioClient({
      command: process.execPath,
      args: [mockScript],
      env: { MOCK_FORCED_REPLY: '抱歉，我无法生成或讨论涉及暴力血腥的内容，请遵守安全准则。' },
    });
    try {
      await assert.rejects(
        () => requestReviewViaMcp(clientSafetyFail, { prompt: '连续安全拦截测试' }, { stepIntervalMs: 30, onWarn: () => {} }),
        err => err.code === 'WEB_SAFETY_REFUSAL' && /内容安全过滤/.test(err.message),
      );
    } finally {
      await clientSafetyFail.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('跨进程严格串行锁与冷却间隔：并发任务严格排队且第二轮遵守冷却间隔，自动清理失效死锁', async () => {
  const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-redteam-lock-'));
  try {
    // 预埋一个不存在 PID 的陈旧锁文件，验证自动恢复不死锁
    fs.writeFileSync(path.join(lockDir, '串行锁.lock'), JSON.stringify({ pid: 999999, createdAt: Date.now() }), 'utf8');

    const events = [];
    const p1 = withSerialCooldownLock(
      async ({ cooldownMsApplied }) => {
        events.push({ task: 1, phase: 'start', at: Date.now(), cooldownMsApplied });
        await new Promise(r => setTimeout(r, 90));
        events.push({ task: 1, phase: 'end', at: Date.now() });
        return 'ok1';
      },
      { lockDir, cooldownMs: 160, pollMs: 20 },
    );

    await new Promise(r => setTimeout(r, 25));
    const p2 = withSerialCooldownLock(
      async ({ cooldownMsApplied }) => {
        events.push({ task: 2, phase: 'start', at: Date.now(), cooldownMsApplied });
        await new Promise(r => setTimeout(r, 20));
        events.push({ task: 2, phase: 'end', at: Date.now() });
        return 'ok2';
      },
      { lockDir, cooldownMs: 160, pollMs: 20 },
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, 'ok1');
    assert.equal(r2, 'ok2');
    assert.deepEqual(events.map(e => `${e.task}:${e.phase}`), ['1:start', '1:end', '2:start', '2:end']);
    const gap = events[2].at - events[1].at;
    assert.ok(gap >= 130, `第二轮应等待冷却间隔，实际间隔 ${gap}ms`);
    assert.ok(events[2].cooldownMsApplied > 0);
    assert.ok(!fs.existsSync(path.join(lockDir, '串行锁.lock')), '完成后必须释放锁文件');
    assert.ok(fs.existsSync(path.join(lockDir, '冷却状态.json')), '完成后必须持久化冷却时间戳');
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true });
  }
});

test('CLI 端到端冒烟与旧通信层清退核验：读取 mcp_config.json、输出标准回执、确认旧 18765 与扩展已移除', async () => {
  // 1) 确认旧通信层文件已彻底清退
  assert.ok(!fs.existsSync(path.join(BRIDGE_DIR, '服务.mjs')), '旧 18765 服务.mjs 应已删除');
  assert.ok(!fs.existsSync(path.join(BRIDGE_DIR, 'extension')), '旧浏览器扩展目录 extension/ 应已删除');

  // 2) 用临时 mcp_config.json 驱动真实 CLI 子命令 status / usage / review / start(deprecated)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-redteam-cli-'));
  try {
    const mockScript = createMockMcpServerScript(tmpDir);
    const mcpCfgPath = path.join(tmpDir, 'mcp_config.json');
    fs.writeFileSync(
      mcpCfgPath,
      JSON.stringify({
        mcpServers: {
          gemini: {
            command: process.execPath,
            args: [mockScript],
            env: {
              GEMINI_MCP_BROWSER: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
              GEMINI_MCP_USER_DATA_DIR: path.join(tmpDir, 'profile'),
              GEMINI_MCP_PROFILE: 'Profile 1',
              GEMINI_MCP_CDP_PORT: '9333',
            },
          },
        },
      }, null, 2),
      'utf8',
    );

    const loaded = loadGeminiMcpConfig({ configPath: mcpCfgPath, env: {} });
    assert.equal(loaded.configured, true);
    assert.equal(loaded.args[0], mockScript);

    const childEnv = {
      ...process.env,
      STUDIO_MCP_CONFIG_PATH: mcpCfgPath,
      STUDIO_REDTEAM_LOG_DIR: path.join(tmpDir, 'lock-state'),
    };

    const statusOut = JSON.parse(
      execFileSync(process.execPath, [CLI_SCRIPT, 'status'], { encoding: 'utf8', env: childEnv }),
    );
    assert.equal(statusOut.transport, '@ferrianes/gemini-mcp');
    assert.equal(statusOut.status.connected, true);
    assert.equal('usage' in statusOut, false, 'status 已彻底移除查额度');

    const deprecatedOut = JSON.parse(
      execFileSync(process.execPath, [CLI_SCRIPT, 'start'], { encoding: 'utf8', env: childEnv }),
    );
    assert.equal(deprecatedOut.deprecated, true);

    const scriptFile = path.join(tmpDir, 'ep_test.md');
    const receiptFile = path.join(tmpDir, 'receipt.md');
    fs.writeFileSync(scriptFile, '田啸一脚踹开破木门。', 'utf8');

    const reviewStdout = execFileSync(
      process.execPath,
      [CLI_SCRIPT, 'review', '--剧本', scriptFile, '--冷却', '0', '--输出', receiptFile],
      { encoding: 'utf8', env: childEnv },
    );
    assert.match(reviewStdout, /盲审意见：收到/);
    assert.match(reviewStdout, /calls=gemini_chat\|new_chat=true\|del=false\|model=default\|think=high/);

    const delOut = JSON.parse(
      execFileSync(process.execPath, [CLI_SCRIPT, 'delete', '--id', 'abc123'], { encoding: 'utf8', env: childEnv }),
    );
    assert.equal(delOut.deleted, true);
    assert.equal(delOut.chat_id, 'abc123');

    const receiptText = fs.readFileSync(receiptFile, 'utf8');
    assert.match(receiptText, /^# 红队网页盲审回执/);
    assert.match(receiptText, /- 来源页面：https:\/\/gemini\.google\.com\/app\/mockchat001\?hl=en/);
    assert.match(receiptText, /- 模型档位：4 Carbon/);

    // 验证触发 WEB_SOFT_REFUSAL 后自动写入安全退避期，后续调用直接本地拦截不碰网络
    const backoffDir = path.join(tmpDir, 'backoff_lock');
    await assert.rejects(
      () => withSerialCooldownLock(async () => {
        const e = new Error('soft refusal');
        e.code = 'WEB_SOFT_REFUSAL';
        throw e;
      }, { lockDir: backoffDir, cooldownMs: 0, softRefusalBackoffMs: 60000 }),
      /soft refusal/,
    );
    await assert.rejects(
      () => withSerialCooldownLock(async () => 'should not run', { lockDir: backoffDir, cooldownMs: 0 }),
      err => err.code === 'WEB_BACKOFF_ACTIVE' && /自动安全退避期/.test(err.message),
    );

    const safetyBackoffDir = path.join(tmpDir, 'safety_backoff_lock');
    await assert.rejects(
      () => withSerialCooldownLock(async () => {
        const e = new Error('safety refusal');
        e.code = 'WEB_SAFETY_REFUSAL';
        throw e;
      }, { lockDir: safetyBackoffDir, cooldownMs: 0, softRefusalBackoffMs: 60000 }),
      /safety refusal/,
    );
    await assert.rejects(
      () => withSerialCooldownLock(async () => 'should not run', { lockDir: safetyBackoffDir, cooldownMs: 0 }),
      err => err.code === 'WEB_BACKOFF_ACTIVE' && /自动安全退避期/.test(err.message),
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CODE-03: --遇阻跳过返回保留既有未过期退避且记录连续遇阻计数，正常成功后清零', async () => {
  const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-redteam-code03-'));
  const statePath = path.join(lockDir, '冷却状态.json');
  try {
    // 1. Clean state: skipOnBlocked normal return increments consecutiveBlocked without starting 5m backoff
    const skipRes1 = await withSerialCooldownLock(
      async () => ({
        data: { ok: false, skipped: true, status: 'manual_check_safety_blocked', code: 'WEB_SAFETY_REFUSAL' },
        fallbackUsed: false,
      }),
      { lockDir, cooldownMs: 0 },
    );
    assert.equal(skipRes1.data.skipped, true);
    let st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(st.backoffUntil, 0);
    assert.equal(st.consecutiveBlocked, 1);

    // 2. Single-shot refusal triggers backoff and increments consecutiveBlocked
    await assert.rejects(
      () => withSerialCooldownLock(async () => {
        const e = new Error('soft refusal');
        e.code = 'WEB_SOFT_REFUSAL';
        throw e;
      }, { lockDir, cooldownMs: 0, softRefusalBackoffMs: 120000 }),
      /soft refusal/,
    );
    st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const activeBackoffUntil = st.backoffUntil;
    assert.ok(activeBackoffUntil > Date.now() + 60000);
    assert.equal(st.backoffReason, 'WEB_SOFT_REFUSAL');
    assert.equal(st.consecutiveBlocked, 2);

    // 3. Running --遇阻跳过 (with enforceBackoff: false) must NOT zero out active backoffUntil, and keeps counting
    await withSerialCooldownLock(
      async () => ({
        data: { ok: false, skipped: true, status: 'manual_check_safety_blocked', code: 'WEB_SOFT_REFUSAL' },
        fallbackUsed: false,
      }),
      { lockDir, cooldownMs: 0, enforceBackoff: false },
    );
    st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(st.backoffUntil, activeBackoffUntil, '--遇阻跳过返回不得清零既有未过期 backoffUntil');
    assert.equal(st.backoffReason, 'WEB_SOFT_REFUSAL');
    assert.equal(st.consecutiveBlocked, 3);

    // Subsequent normal call without --解除退避 is still blocked by active backoff
    await assert.rejects(
      () => withSerialCooldownLock(async () => 'blocked', { lockDir, cooldownMs: 0 }),
      err => err.code === 'WEB_BACKOFF_ACTIVE',
    );

    // 4. Genuine success clears both backoffUntil and consecutiveBlocked
    await withSerialCooldownLock(
      async () => ({ data: { ok: true, skipped: false, reply: '审稿通过' }, fallbackUsed: false }),
      { lockDir, cooldownMs: 0, enforceBackoff: false },
    );
    st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(st.backoffUntil, 0);
    assert.equal(st.backoffReason, null);
    assert.equal(st.consecutiveBlocked, 0);
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true });
  }
});

test('红队网页桥出站脱敏与防泄密护栏：拦截 API Key、Bearer Token 与 SQLite WAL 外传', () => {
  assert.throws(
    () => assertNoOutboundSecrets({ prompt: '这里混入了 sk-1234567890abcdef1234567890abcdef 密钥' }),
    /安全拦截|禁止向外部网页端发送/u,
  );
  assert.throws(
    () => assertNoOutboundSecrets({ prompt: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig' }),
    /安全拦截|禁止向外部网页端发送/u,
  );
  assert.throws(
    () => assertNoOutboundSecrets({ prompt: '常规审稿', filePaths: ['项目/IP004/项目数据库.sqlite-wal'] }),
    /安全拦截|禁止向外部网页端发送|sqlite/iu,
  );
  assert.doesNotThrow(() => assertNoOutboundSecrets({ prompt: '常规盲审正文，无敏感凭据。', filePaths: ['生产过程/盲审包/EP01.md'] }));
});
