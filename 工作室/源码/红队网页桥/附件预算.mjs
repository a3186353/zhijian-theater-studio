export const MAX_WEB_ATTACHMENTS_PER_BATCH = 10;
export const MAX_WEB_SINGLE_FILE_BYTES = 2 * 1024 ** 3;
export const MAX_WEB_VIDEO_SECONDS_PER_BATCH = 3600;

export function checkBatchBudget(files) {
  if (files.length > MAX_WEB_ATTACHMENTS_PER_BATCH) throw Error('附件数量超过 ' + MAX_WEB_ATTACHMENTS_PER_BATCH);
  let total = 0;
  for (const { size, videoSeconds } of files) {
    if (size > MAX_WEB_SINGLE_FILE_BYTES) throw Error('单个附件超过 2 GiB');
    if (videoSeconds === undefined) continue;
    if (!Number.isFinite(videoSeconds) || videoSeconds <= 0) throw Error('附件视频时长无法确定');
    total += videoSeconds;
  }
  if (total > MAX_WEB_VIDEO_SECONDS_PER_BATCH) throw Error('附件视频总时长超过 60 分钟');
}
