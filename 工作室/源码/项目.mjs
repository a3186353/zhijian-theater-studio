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
    for (const sub of ['来源/待接入', '文档/操作请求', '生产过程/制作准备', '交付']) {
      fs.mkdirSync(本地路径(dir, sub), { recursive: true });
    }
    db.exec('COMMIT');
    return { 项目编号: id, 名称: name, 项目目录: dir };
  } finally { db.close(); }
}
export function 运行项目(root, id, 写入, callback) {
  const dir = 项目目录(root, id);
  const db = 开库(dir, !写入);
  const 本次新目录 = [];
  try {
    db.exec(写入 ? 'BEGIN IMMEDIATE' : 'BEGIN');
    const info = db.prepare('SELECT 编号,名称,UUID FROM 项目').get();
    if (info?.编号 !== id) throw Error('数据库项目编号与显式选择不符。');
    const result = callback({ db, dir, id, name: info.名称, uuid: info.UUID, 本次新目录 });
    db.exec('COMMIT');
    return result;
  } catch (error) {
    // 在 SQLite 写锁释放前撤回本次新发布的目录，复用的目录不在该集合。
    if (db.isTransaction) for (const relative of 本次新目录.reverse()) {
      fs.rmSync(本地路径(dir, relative), { recursive: true, force: true });
    }
    throw error;
  } finally { db.close(); }
}
