/**
 * 入站图片处理
 *
 * 将 OneBot 消息中的图片下载到本地，调用 vision API 做 OCR/理解，
 * 将图片描述以文本形式注入到消息正文中，使非 vision 模型也能"看懂"图片。
 */

import { writeFileSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import type { OneBotMessage } from "./types.js";
import { describeImage, getImageOcrConfig, type ImageOcrOptions } from "./image-ocr.js";
import { getImage as getOneBotImage, resolveImageToLocalPath } from "./connection.js";

/** 入站图片专用临时目录（与 connection.ts 的出站临时目录分离） */
const IMAGE_TEMP_DIR = join(tmpdir(), "openclaw-onebot-inbound");
const INBOUND_IMAGE_MAX_AGE_MS = 60 * 60 * 1000; // 1 小时

let inboundCleanupTimer: ReturnType<typeof setInterval> | null = null;

/** 清理过期的入站临时图片 */
function cleanupInboundImages(): void {
  try {
    const files = readdirSync(IMAGE_TEMP_DIR);
    const now = Date.now();
    for (const f of files) {
      try {
        const p = join(IMAGE_TEMP_DIR, f);
        if (statSync(p).isFile() && now - statSync(p).mtimeMs > INBOUND_IMAGE_MAX_AGE_MS) {
          unlinkSync(p);
        }
      } catch {
        /* skip */
      }
    }
  } catch {
    /* dir not exist */
  }
}

/** 启动入站图片定期清理（每小时一次） */
export function startInboundImageCleanup(): void {
  if (inboundCleanupTimer) return;
  inboundCleanupTimer = setInterval(cleanupInboundImages, INBOUND_IMAGE_MAX_AGE_MS);
}

/** 停止入站图片定期清理 */
export function stopInboundImageCleanup(): void {
  if (inboundCleanupTimer) {
    clearInterval(inboundCleanupTimer);
    inboundCleanupTimer = null;
  }
}

/**
 * 将 OneBot 图片数据保存到本地临时文件
 * @param rawFile OneBot get_image 返回的 file 字段（base64:// 或 file:// 或绝对路径）
 * @param prefix 文件名前缀（用于区分来源）
 * @returns 本地文件路径，失败返回 null
 */
async function saveImageToTemp(
  rawFile: string,
  prefix: string
): Promise<string | null> {
  try {
    mkdirSync(IMAGE_TEMP_DIR, { recursive: true });
    const localPath = join(
      IMAGE_TEMP_DIR,
      `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}.png`
    );

    if (rawFile.startsWith("base64://")) {
      writeFileSync(localPath, Buffer.from(rawFile.slice(9), "base64"));
    } else {
      const resolved = await resolveImageToLocalPath(rawFile);
      writeFileSync(localPath, readFileSync(resolved));
    }
    return localPath;
  } catch {
    return null;
  }
}

/**
 * 判断是否为小图（表情/贴图）
 */
function isSticker(rawFile: string, localPath: string, minBytes: number): boolean {
  // base64 快速预估
  if (rawFile.startsWith("base64://")) {
    const estimatedSize = Math.ceil((rawFile.length - 9) * 3 / 4);
    if (estimatedSize < minBytes) return true;
  }
  // 文件大小检查
  try {
    if (statSync(localPath).size < minBytes) return true;
  } catch {
    return true;
  }
  return false;
}

/**
 * 处理单张图片：下载 → 过滤 → OCR → 清理临时文件
 */
async function processOneImage(
  fileId: string,
  api: any,
  prefix: string,
  opts: ImageOcrOptions
): Promise<string | null> {
  const log = api.logger ?? {};
  let localPath: string | null = null;

  try {
    // 通过 OneBot get_image API 获取图片数据
    const data = await getOneBotImage(fileId);
    const rawFile: string | undefined = data?.file;
    if (!rawFile) return null;

    // 保存到本地
    localPath = await saveImageToTemp(rawFile, prefix);
    if (!localPath) return null;

    // 过滤小图（表情/贴图）
    if (isSticker(rawFile, localPath, opts.minImageBytes ?? 10240)) {
      log.info?.(
        `[onebot] inbound-image: skipping small image (~${statSync(localPath).size} bytes, likely emote/sticker)`
      );
      return "[图片(表情/贴图)]";
    }

    log.info?.(
      `[onebot] inbound-image: saved ${localPath} (${statSync(localPath).size} bytes), calling vision API...`
    );

    // 调用 vision API
    const b64 = readFileSync(localPath).toString("base64");
    const desc = await describeImage(b64, api.config, opts);

    if (desc) {
      log.info?.(
        `[onebot] inbound-image: vision result: ${desc.substring(0, 80)}...`
      );
      return `[图片描述: ${desc}]`;
    }

    return null;
  } catch (e: any) {
    log.warn?.(`[onebot] inbound-image: processing failed: ${e?.message}`);
    return null;
  } finally {
    // 立即清理临时文件，防止积压（定时器作为兜底）
    if (localPath) {
      try { unlinkSync(localPath); } catch { /* already gone */ }
    }
  }
}

/** 并发处理上限，避免同时发太多 get_image 请求压垮 OneBot WS */
const MAX_CONCURRENT_IMAGES = 3;

/** 图片处理整体超时（毫秒） */
const IMAGE_PROCESSING_TIMEOUT_MS = 60_000;

/**
 * 带并发上限 + 超时的任务执行器。
 * - 最多 `limit` 个 worker 并发
 * - 超时后不再启动新任务，已完成的保留，进行中的丢弃
 * - 单任务失败不影响其他
 */
async function runWithConcurrencyLimit<T>(
  tasks: Array<() => Promise<T>>,
  limit: number = MAX_CONCURRENT_IMAGES,
  signal?: { timedOut: boolean }
): Promise<{ results: PromiseSettledResult<T>[]; timedOut: boolean }> {
  const results: PromiseSettledResult<T>[] = [];
  const queue = [...tasks];

  const shouldStop = () => signal?.timedOut ?? false;

  async function worker(): Promise<void> {
    while (queue.length > 0 && !shouldStop()) {
      const task = queue.shift()!;
      try {
        const value = await task();
        // 进行中的任务完成后，检查是否已超时才决定保留结果
        if (!signal?.timedOut) {
          results.push({ status: "fulfilled", value });
        }
      } catch (reason) {
        if (!signal?.timedOut) {
          results.push({ status: "rejected", reason });
        }
      }
    }
  }

  const workers = Array.from({ length: Math.min(limit, tasks.length) }, () =>
    worker()
  );
  await Promise.allSettled(workers);

  return { results, timedOut: signal?.timedOut ?? false };
}

export interface ImageProcessingResult {
  /** 图片描述文本（多个图片用换行分隔），追加到消息正文前面 */
  imageDescriptions: string;
  /** 是否实际处理了图片 */
  hadImages: boolean;
}

/**
 * 处理消息中的所有图片（包括引用消息中的图片），生成文字描述。
 * 多张图片并发处理（最多 3 张同时），单张失败不影响其他。
 *
 * @param msg OneBot 消息对象
 * @param quoted 引用消息（如果用户回复了某条消息）
 * @param api OpenClaw runtime API
 * @returns 图片描述文本和状态
 */
export async function processMessageImages(
  msg: OneBotMessage,
  quoted: OneBotMessage | null,
  api: any
): Promise<ImageProcessingResult> {
  const log = api.logger ?? {};
  const opts = getImageOcrConfig(api.config);

  if (!opts.enabled) {
    return { imageDescriptions: "", hadImages: false };
  }

  // 收集所有需要处理的图片任务
  const tasks: Array<{
    prefix: string;           // "quoted" | "inbound"
    formatResult: (desc: string | null) => string | null; // 格式化结果文本
  } & (() => Promise<string | null>)> = [];

  // 1. 引用消息中的图片
  if (quoted) {
    const quotedImages = ((quoted.message as any[]) || []).filter(
      (m: any) => m?.type === "image"
    );
    for (const qImg of quotedImages) {
      const fileId: string | undefined = qImg?.data?.file;
      if (!fileId) continue;
      tasks.push(
        Object.assign(
          () => processOneImage(fileId, api, "quoted", opts),
          {
            prefix: "quoted",
            formatResult: (desc: string | null) =>
              desc ? `\n[引用图片描述: ${desc.replace(/^\[图片描述: /, "")}]` : null,
          }
        )
      );
    }
  }

  // 2. 消息本身的图片
  const imageSegments = ((msg.message as any[]) || []).filter(
    (m: any) => m?.type === "image"
  );
  if (imageSegments.length > 0) {
    log.info?.(
      `[onebot] inbound-image: detected ${imageSegments.length} image(s)`
    );
  }
  for (const seg of imageSegments) {
    const fileId: string | undefined = seg?.data?.file;
    if (!fileId) continue;
    tasks.push(
      Object.assign(
        () => processOneImage(fileId, api, "inbound", opts),
        {
          prefix: "inbound",
          formatResult: (desc: string | null) => (desc ? `\n${desc}` : null),
        }
      )
    );
  }

  if (tasks.length === 0) {
    return { imageDescriptions: "", hadImages: false };
  }

  log.info?.(
    `[onebot] inbound-image: processing ${tasks.length} image(s) with max ${MAX_CONCURRENT_IMAGES} concurrent, ${IMAGE_PROCESSING_TIMEOUT_MS}ms timeout`
  );

  // 并发处理所有图片，带整体超时
  const signal: { timedOut: boolean } = { timedOut: false };
  const timeoutId = setTimeout(() => {
    signal.timedOut = true;
    log.warn?.(
      `[onebot] inbound-image: overall timeout (${IMAGE_PROCESSING_TIMEOUT_MS}ms) reached, stopping remaining images`
    );
  }, IMAGE_PROCESSING_TIMEOUT_MS);

  const { results, timedOut } = await runWithConcurrencyLimit(
    tasks,
    MAX_CONCURRENT_IMAGES,
    signal
  );
  clearTimeout(timeoutId);

  // 按原始顺序拼接结果
  let imageDescriptions = "";
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.status === "fulfilled") {
      const formatted = tasks[i].formatResult(r.value);
      if (formatted) imageDescriptions += formatted;
    }
    // rejected 静默跳过（已在 processOneImage 内部 warn）
  }

  if (timedOut && imageDescriptions) {
    imageDescriptions += "\n[注: 图片处理超时，部分图片未识别]";
  }

  if (imageDescriptions) {
    startInboundImageCleanup();
  }

  return { imageDescriptions, hadImages: imageDescriptions.length > 0 };
}
