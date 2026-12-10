import { randomBytes } from 'node:crypto';
import { cp, copyFile, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const toolDirectory = path.dirname(fileURLToPath(import.meta.url));
const providerId = 'newApiImageResumable';
const modelId = 'gpt-image-2.6-sunburst';

function replaceOnce(source, before, after) {
  const first = source.indexOf(before);
  if (first === -1 || source.indexOf(before, first + before.length) !== -1) {
    throw new Error('Toonflow 安装包与验收基线不同，无法应用隔离适配');
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

function parsePort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('端口必须在 1024–65535 范围内');
  return port;
}

function isWithin(parent, candidate) {
  const normParent = process.platform === 'win32' ? path.resolve(parent).toLowerCase() : path.resolve(parent);
  const normCandidate = process.platform === 'win32' ? path.resolve(candidate).toLowerCase() : path.resolve(candidate);
  const relative = path.relative(normParent, normCandidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

async function resolveTargetViaExistingAncestor(targetAbs) {
  const resolved = path.resolve(targetAbs);
  const missingSegments = [];
  let cur = resolved;
  while (true) {
    try {
      await lstat(cur);
      const realBase = await realpath(cur);
      return path.join(realBase, ...missingSegments.reverse());
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      const parent = path.dirname(cur);
      if (parent === cur) return resolved;
      missingSegments.push(path.basename(cur));
      cur = parent;
    }
  }
}

async function main() {
  const [requestedSandbox, appPort = '51965', brokerPort = '51964', requestedInstall = 'D:/stable', ...extra] = process.argv.slice(2);
  if (!requestedSandbox || !path.isAbsolute(requestedSandbox) || extra.length) {
    throw new Error('用法：node 准备隔离Toonflow.mjs <新隔离目录绝对路径> [Toonflow端口] [生图任务服务端口] [安装目录]');
  }
  const port = parsePort(appPort);
  const brokerUrl = `http://127.0.0.1:${parsePort(brokerPort)}`;
  if (new URL(brokerUrl).port === String(port)) throw new Error('两个服务须使用不同端口');
  const install = await realpath(requestedInstall);
  const prevalidatedSandbox = await resolveTargetViaExistingAncestor(requestedSandbox);
  if (isWithin(install, prevalidatedSandbox) || isWithin(prevalidatedSandbox, install)) {
    throw new Error('隔离目录须独立于现有 Toonflow 安装');
  }
  await mkdir(path.dirname(requestedSandbox), { recursive: true });
  const sandbox = path.join(await realpath(path.dirname(requestedSandbox)), path.basename(requestedSandbox));
  if (isWithin(install, sandbox) || isWithin(sandbox, install)) throw new Error('隔离目录须独立于现有 Toonflow 安装');

  const resourceDirectory = path.join(install, 'app', 'Resources');
  const about = JSON.parse(await readFile(path.join(resourceDirectory, 'version.json'), 'utf8'));
  if (about.version !== '2.0.11') throw new Error('当前隔离适配针对 Toonflow 2.0.11');
  const appDirectory = path.join(resourceDirectory, 'app');
  const runtimeDirectory = path.join(appDirectory, 'bun');
  const baseNode = await readFile(path.join(appDirectory, 'nodes', 'imageGenerationNode.umd.js'), 'utf8');
  let entry = await readFile(path.join(runtimeDirectory, 'index.js'), 'utf8');

  let imageNode = replaceOnce(baseNode,
    'catch(e){await C(),h.value=`failed`;let t=e?.response?.data?.message;throw g.value=e instanceof Error&&e.name===`AbortError`?`生成已取消`:t||(e instanceof Error?e.message:`生成失败`),e}',
    'catch(e){let t=l.value.mediaTask?.providerId===`newApiImageResumable`&&x();t||await C(),h.value=`failed`;let n=e?.response?.data?.message;throw g.value=t?`连接中断，原任务已保留。重开画布可按原任务续查。`:e instanceof Error&&e.name===`AbortError`?`生成已取消`:n||(e instanceof Error?e.message:`生成失败`),e}');
  imageNode = replaceOnce(imageNode,
    '生成或恢复失败即结束任务，可直接重新生成；仅画布关闭时中断的任务会在重新打开后自动复查',
    '断线续查模型会保留未决任务；重开原画布时会按原任务号复查。请先查询已有任务的结果');

  entry = replaceOnce(entry,
    'Z==="image"?await U.generateImage(P):await U.generateVideo(P)',
    'Z==="image"?await U.generateImage(U.id==="newApiImageResumable"?{...P,taskId:B?.taskId}:P):await U.generateVideo(P)');

  const data = path.join(sandbox, 'data');
  const workspace = path.join(data, 'workspaces', 'Toonflow生图断线续查验收');
  const nodeSources = path.join(sandbox, 'nodes');
  const toolSources = path.join(sandbox, 'tools');
  const serverFile = path.join(sandbox, '隔离服务.mjs');
  const appConfig = {
    webRoot: path.join(appDirectory, 'views', 'mainview'),
    appVersion: about.version,
    dataDirectory: data,
    nodesRoot: nodeSources,
    toolsRoot: toolSources,
    pluginRevision: `${about.hash}-resume-pilot-1`,
  };
  const cliPath = path.join(appDirectory, 'mcp', 'stdio.js');
  const bunPath = path.join(install, 'app', 'bin', 'bun.exe');
  const url = `http://127.0.0.1:${port}`;
  const isolatedEntry = `await LFk();
const isolatedToonflow = await my4(${JSON.stringify(appConfig)});
await new Promise((resolve, reject) => {
  const server = isolatedToonflow.listen(${port}, '127.0.0.1', resolve);
  server.once('error', reject);
});
await gI0(isolatedToonflow, ${JSON.stringify(url)}, ${JSON.stringify(cliPath)}, ${JSON.stringify(bunPath)});
console.log(JSON.stringify({ url: ${JSON.stringify(url)}, pid: process.pid }));`;
  entry = replaceOnce(entry,
    'try{await Promise.resolve().then(() => (bFk(),gj4))}catch(A){console.error("桌面入口加载失败：",A),process.exit(1)}',
    isolatedEntry);
  entry = `process.chdir(${JSON.stringify(sandbox)});\nprocess.env.TOONFLOW_DATA_DIR = ${JSON.stringify(data)};\n${entry}`;

  const project = { directory: workspace, name: path.basename(workspace), lastOpenedAt: Date.now() };
  const settings = { settings: {
    helloCompleted: true,
    multiTenantEnabled: false,
    privacy: { dataCollectionEnabled: false },
    mcp: { enabled: true, token: randomBytes(32).toString('hex'), port },
    mediaProviderConfigs: { [providerId]: { brokerUrl } },
    stores: {
      'toonflow.projectList': { project, projectList: [project], sceneList: [] },
      'toonflow.nodeModels': { image: JSON.stringify([providerId, modelId]) },
    },
  } };

  await mkdir(sandbox);
  await mkdir(workspace, { recursive: true });
  await mkdir(path.join(data, 'providers'));
  await mkdir(nodeSources);
  await mkdir(toolSources);
  await cp(path.join(runtimeDirectory, 'node_modules'), path.join(sandbox, 'node_modules'), { recursive: true });
  for (const file of ['ffmpegWorker.js', 'sandboxProcess.js']) await copyFile(path.join(runtimeDirectory, file), path.join(sandbox, file));
  await writeFile(serverFile, entry, { flag: 'wx' });
  await writeFile(path.join(nodeSources, 'imageGenerationNode.umd.js'), imageNode, { flag: 'wx' });
  await copyFile(path.join(appDirectory, 'tools', 'canvas.tool.js'), path.join(toolSources, 'canvas.tool.js'));
  await copyFile(path.join(toolDirectory, 'Toonflow生图供应商.ts'), path.join(data, 'providers', `${providerId}.ts`));
  await writeFile(path.join(data, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ sandbox, workspace, serverFile, bunPath, url, brokerUrl }));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
