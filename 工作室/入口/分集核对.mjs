// 专用只读入口，不经过派生、画布、同步或剪辑执行命令。
import { 查询分集核对 } from '../源码/分集核对.mjs';

try {
  const [projectId, episodeId, base, target, expected] = process.argv.slice(2);
  if (!process.env.STUDIO_ROOT || !projectId || !episodeId) throw Error();
  const plan = 查询分集核对(process.env.STUDIO_ROOT, { projectId, episodeId, base, target, expected });
  process.stdout.write(JSON.stringify(plan));
} catch (err) {
  process.exitCode = 1;
  process.stdout.write(JSON.stringify({ error: err.message === '项目库忙' ? 'busy' : 'conflict' }));
}
