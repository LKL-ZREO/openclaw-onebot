/**
 * CLI 公共工具
 *
 * 供 setup.ts、image-ocr-setup.ts 等 TUI 配置向导共用。
 */

import { cancel as clackCancel, isCancel } from "@clack/prompts";
import { existsSync, readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";

export const OPENCLAW_HOME = join(homedir(), ".openclaw");
export const CONFIG_PATH = join(OPENCLAW_HOME, "openclaw.json");

/** 统一的取消守卫：用户按 ESC/Ctrl+C 时退出 */
export function guardCancel<T>(v: T | symbol): T {
  if (isCancel(v)) {
    clackCancel("已取消。");
    process.exit(0);
  }
  return v as T;
}

/** 读取 openclaw.json，解析失败返回 {} */
export function readExistingConfig(): any {
  if (!existsSync(CONFIG_PATH)) return {};
  try {
    return JSON.parse(readFileSync(CONFIG_PATH, "utf-8"));
  } catch {
    return {};
  }
}
