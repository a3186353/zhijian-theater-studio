import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { 本地路径, SHA, 文字 } from './存储.mjs';

const 结构 = `
CREATE TABLE IF NOT EXISTS 项目 (编号 TEXT PRIMARY KEY, 名称 TEXT NOT NULL, 初始化键 TEXT, UUID TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS 资产 (编号 TEXT PRIMARY KEY, 类型 TEXT NOT NULL, 标题 TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS 版本 (资产编号 TEXT REFERENCES 资产, 版本号 TEXT, 清单 TEXT NOT NULL,
  PRIMARY KEY (资产编号,版本号));
CREATE TABLE IF NOT EXISTS 采用 (资产编号 TEXT PRIMARY KEY, 版本号 TEXT NOT NULL, 依据 TEXT NOT NULL, 时间UTC TEXT NOT NULL,
  FOREIGN KEY (资产编号,版本号) REFERENCES 版本);
CREATE TABLE IF NOT EXISTS 原文 (导入编号 TEXT PRIMARY KEY, 文件 TEXT NOT NULL, 索引SHA256 TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS 选章 (导入编号 TEXT REFERENCES 原文, 片段序号 INTEGER, 资产编号 TEXT UNIQUE REFERENCES 资产,
  PRIMARY KEY (导入编号,片段序号));
CREATE TABLE IF NOT EXISTS 请求 (幂等键 TEXT PRIMARY KEY, 动作 TEXT NOT NULL, 摘要 TEXT NOT NULL, 结果 TEXT NOT NULL);
`;
function 开库(目录, 只读, 新建 = false) {
  const file = 本地路径(目录, '项目数据库.sqlite');
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const state = fs.lstatSync(本地路径(目录, path.basename(file) + suffix), { throwIfNoEntry: false });
    if (state && (!state.isFile() || state.nlink !== 1)) throw Error('数据库及旁文件必须是本项目独立普通文件。');
  }
  if (!新建 && !fs.existsSync(file)) throw Error('项目数据库不存在，请核对项目编号。');
  const db = new DatabaseSync(file, { readOnly: 只读 });
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY; PRAGMA trusted_schema = OFF');
  if (!只读) db.exec('PRAGMA journal_mode = WAL;');
  return db;
}
function 项目目录(root, id) {
  if (!/^[A-Z][A-Z0-9_-]{1,39}$/u.test(id)) throw Error('项目编号须由大写字母开头，只含大写字母、数字、下划线或短横线。');
  return 本地路径(root, '项目/' + id);
}
export function 初始化(root, options) {
  const name = 文字(options.名称, '项目名称');
  const key = options.幂等键 ?? null;
  const id = options.项目 === '新建' ? 'PJ-' + SHA(key ?? randomUUID()).slice(0, 12).toUpperCase() : options.项目;
  const dir = 项目目录(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const db = 开库(dir, false, true);
  try {
    db.exec('BEGIN IMMEDIATE');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    if (tables.length && !tables.some(t => t.name === '项目')) throw Error('该目录已有其他格式的数据库，请保留原库并选择新的项目目录。');
    db.exec(结构);
    const old = db.prepare('SELECT * FROM 项目').get();
    if (old && (old.编号 !== id || old.名称 !== name || old.初始化键 !== key)) throw Error('目录已属于不同的项目或初始化请求。');
    if (!old) db.prepare('INSERT INTO 项目 VALUES(?,?,?,?)').run(id, name, key, randomUUID());
    for (const sub of [
      '配置',
      '来源/待接入',
      '文档/操作请求',
      '制作资料/剧本',
      '制作资料/原著分章/索引卡',
      '制作资料/剧情与设定/角色',
      '制作资料/视觉底座',
      '制作资料/声音',
      '生产过程/制作准备',
      '交付/OpenFilm工程',
      '交付/定稿成片',
      '任务记录',
    ]) {
      fs.mkdirSync(本地路径(dir, sub), { recursive: true });
    }
    const aspectRatio = String(options.画幅 || options.aspectRatio || '9:16').trim() || '9:16';
    const ratioMatch = aspectRatio.match(/^(\d+):(\d+)$/u);
    if (!ratioMatch || Number(ratioMatch[1]) <= 0 || Number(ratioMatch[2]) <= 0) {
      throw Error(`无效画幅参数：${aspectRatio}（支持如 9:16、16:9 等正整数比例）。`);
    }
    const primaryModelRaw = String(options.主力模型 || options.oiioiiPrimaryModel || 'HappyWan').trim();
    let syncRule;
    if (/^(?:happywan|wan)$/iu.test(primaryModelRaw)) {
      syncRule = {
        enableOiiOii: true,
        aspectRatio,
        fps: 24,
        deliveryResolution: '1080p',
        oiioiiPrimaryModel: 'HappyWan',
        oiioiiMinDurationSec: 2,
        oiioiiMaxDurationSec: 45,
      };
    } else if (/^(?:happywan[-_\s]?prime)$/iu.test(primaryModelRaw)) {
      syncRule = {
        enableOiiOii: true,
        aspectRatio,
        fps: 24,
        deliveryResolution: '1080p',
        oiioiiPrimaryModel: 'HappyWanPrime',
        oiioiiMinDurationSec: 2,
        oiioiiMaxDurationSec: 45,
      };
    } else if (/^(?:legacy|magi-?2|old)$/iu.test(primaryModelRaw)) {
      syncRule = {
        enableOiiOii: true,
        aspectRatio,
        fps: 24,
        deliveryResolution: '1080p',
        oiioiiPrimaryModel: 'magi-2',
        legacyMagi2: true,
      };
    } else if (/^(?:seedance(?:2\.?5)?|toonflow)$/iu.test(primaryModelRaw)) {
      syncRule = {
        enableOiiOii: false,
        aspectRatio,
        fps: 24,
        deliveryResolution: '1080p',
      };
    } else {
      throw Error(`不支持的主力模型参数：${primaryModelRaw}（允许值：HappyWan / HappyWanPrime / Seedance2.5 / Toonflow / legacy）。`);
    }
    const syncRulePath = 本地路径(dir, '配置/同步规则.json');
    if (!fs.existsSync(syncRulePath)) {
      fs.writeFileSync(syncRulePath, JSON.stringify(syncRule, null, 2) + '\n', 'utf8');
    }
    const readmePath = 本地路径(dir, 'README.md');
    if (!fs.existsSync(readmePath)) {
      fs.writeFileSync(readmePath, [
        `# ${id}《${name}》`,
        '',
        `- **项目编号**：\`${id}\``,
        `- **剧目名称**：${name}`,
        `- **专属制作补充**：[制作资料/${id}专属制作补充.md](制作资料/${id}专属制作补充.md)`,
        '- **接入指南**：见工作室根目录 `docs/新剧接入指南.md` 与 `AGENTS.md`。',
        '',
        '## 当前进度',
        '',
        '- 阶段：刚初始化（待导入原著小说、锁定视觉底座与首集备稿）',
        '',
        '## 常用命令',
        '',
        '```powershell',
        '$cli = \'工作室/入口/工作室.mjs\'',
        `node $cli 接入 状态 --项目 ${id}`,
        `node $cli 接入 导出分章 --项目 ${id}`,
        `node $cli 编剧 备稿包 --项目 ${id} --章 1-2 --输出 生产过程/制作准备/备稿包/EP01_备稿包.md`,
        `node $cli sync --check --项目 ${id} --offline`,
        '```',
        '',
      ].join('\n'), 'utf8');
    }
    const supplementPath = 本地路径(dir, `制作资料/${id}专属制作补充.md`);
    if (!fs.existsSync(supplementPath)) {
      fs.writeFileSync(supplementPath, [
        `# ${id}《${name}》专属制作补充`,
        '',
        '> 本文件记录本剧特有的画风锁、单集节奏与声画特规；通用制作规则见根目录 `AGENTS.md`。',
        '',
        '## 1. 视觉画风与脱敏口径（首次定妆前按本剧题材拍板锁定）',
        '',
        '- **整体画风与材质**：`<由本剧自主锁定：如 3D 半写实 CG / 2D 赛璐璐国漫 / 水墨古风 / 废土战损做旧写实>`',
        '- **核心色调与光影弧线**：`<主色温 / 对比色 / 标志性环境光>`',
        '- **本剧专名与脱敏对照**：`<若原著含需替词专名，在本节列明替换表，同步写入 配置/同步规则.json>`',
        '',
        '## 2. 单集时长与改编口径',
        '',
        '- **目标平台与画幅**：`<目标平台 · 16:9 横屏 或 9:16 竖屏 · 1080p @ 24fps>`',
        '- **单集时长与断章**：`<按题材与平台自主设定，前 5 秒交代变局与代价，集末留强悬念>`',
        '- **双轨制作策略**：`<信息推进走 A 轨；核心戏眼/动作高潮/情绪核弹走 B 轨>`',
        '',
        '## 3. 角色定妆与声线约束',
        '',
        '- 角色卡存放于 `制作资料/剧情与设定/角色/`（可复制 `工作室/模板/角色卡.md`）。',
        '- 声线总表存放于 `制作资料/声音/`（可复制 `工作室/模板/角色声线总表.md`）。',
        '- 清晰四视图母版严禁直喂视频模型，须经 `工作室/源码/制作送模四视图.mjs` 拆单图或模糊送模。',
        '',
      ].join('\n'), 'utf8');
    }
    db.exec('COMMIT');
    return { 项目编号: id, 名称: name, 项目目录: dir };
  } finally { db.close(); }
}
export function 运行项目(root, id, 写入, callback) {
  const dir = 项目目录(root, id);
  const db = 开库(dir, !写入);
  const 本次新目录 = [];
  const rollbackOnError = () => {
    if (db.isTransaction) {
      // 在 SQLite 写锁释放前撤回本次新发布的目录，防止并发进程获锁后新写目录被无锁误删。
      for (const relative of 本次新目录.splice(0).reverse()) {
        try { fs.rmSync(本地路径(dir, relative), { recursive: true, force: true }); } catch {}
      }
      try { db.exec('ROLLBACK'); } catch {}
    }
  };
  let asyncPending = false;
  try {
    db.exec(写入 ? 'BEGIN IMMEDIATE' : 'BEGIN');
    const info = db.prepare('SELECT 编号,名称,UUID FROM 项目').get();
    if (info?.编号 !== id) throw Error('数据库项目编号与显式选择不符。');
    const result = callback({ db, dir, id, name: info.名称, uuid: info.UUID, 本次新目录 });
    if (result && typeof result.then === 'function') {
      asyncPending = true;
      return result.then(
        val => {
          try {
            db.exec('COMMIT');
            return val;
          } catch (commitErr) {
            rollbackOnError();
            throw commitErr;
          }
        },
        err => { rollbackOnError(); throw err; },
      ).finally(() => { db.close(); });
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    // 在 SQLite 写锁释放前撤回本次新发布的目录，复用的目录不在该集合。
    rollbackOnError();
    throw error;
  } finally {
    if (!asyncPending) db.close();
  }
}
