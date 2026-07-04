/**
 * 图片 OCR TUI 配置向导
 * openclaw onebot setup-image-ocr
 *
 * 引导用户选择 vision LLM provider 和模型，配置入站图片 OCR。
 * 配置完成后自动验证 API key 是否有效。
 */

import {
  confirm as clackConfirm,
  intro as clackIntro,
  note as clackNote,
  outro as clackOutro,
  select as clackSelect,
  spinner as clackSpinner,
  text as clackText,
} from "@clack/prompts";
import { writeFileSync } from "fs";
import { CONFIG_PATH, guardCancel, readExistingConfig } from "./cli-utils.js";
import {
  listVisionProviders,
  listProviderModels,
  describeImage,
  type DiscoveredProvider,
} from "./image-ocr.js";

/** 1×1 透明 PNG，用于验证 API key */
const TEST_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/**
 * 发送测试图片验证 API key 是否有效
 */
async function validateApiKey(
  apiConfig: any,
  providerKey: string,
  model?: string
): Promise<{ ok: boolean; message: string }> {
  const s = clackSpinner();
  s.start("正在验证 API key...");

  try {
    const result = await describeImage(TEST_PNG_BASE64, apiConfig, {
      enabled: true,
      provider: providerKey,
      model,
      maxChars: 20,
      prompt: "Reply with just the word OK.",
    });

    s.stop(result ? "API key 有效 ✓" : "API 返回为空，但未报错");
    return {
      ok: true,
      message: result
        ? "API key 验证通过"
        : "API 连接正常（返回为空，但未报认证错误）",
    };
  } catch (e: any) {
    s.stop("API key 验证失败");
    const msg = e?.message ?? String(e);
    if (msg.includes("401") || msg.includes("403")) {
      return { ok: false, message: "API key 无效（401/403 认证失败）" };
    }
    if (msg.includes("404")) {
      return { ok: false, message: `模型 ${model || "?"} 不存在（404）` };
    }
    return { ok: false, message: `验证失败: ${msg.slice(0, 100)}` };
  }
}

export async function runImageOcrSetup(): Promise<void> {
  clackIntro("OneBot 入站图片 OCR 配置");

  // 读取现有配置
  const existing = readExistingConfig();

  // 自动发现可用的 vision provider（复用 image-ocr.ts 的 listVisionProviders）
  const discovered = listVisionProviders(existing);

  if (discovered.length === 0) {
    clackNote(
      "未检测到已配置 API key 的 vision provider。\n\n" +
        "请先在 openclaw.json 的 models.providers 中配置至少一个多模态 LLM，\n" +
        "例如 Kimi、OpenAI GPT-4V、Claude Opus 等。\n\n" +
        "配置示例：\n" +
        '  "models": {\n' +
        '    "providers": {\n' +
        '      "kimi": {\n' +
        '        "apiKey": "sk-xxx",\n' +
        '        "baseUrl": "https://api.moonshot.cn/v1",\n' +
        '        "models": [{ "id": "moonshot-v1-8k-vision-preview", "input": ["image", "text"] }]\n' +
        "      }\n" +
        "    }\n" +
        "  }",
      "未找到 Vision Provider"
    );
    clackOutro("配置 vision provider 后，重新运行 openclaw onebot setup-image-ocr");
    return;
  }

  // 选择 provider
  const providerKey = guardCancel(
    await clackSelect({
      message: "选择图片 OCR 使用的 vision LLM provider：",
      options: discovered.map((d) => ({
        value: d.key,
        label: d.label,
        hint: d.baseUrl || undefined,
      })),
      initialValue: discovered[0].key,
    })
  );

  // 获取该 provider 的模型列表（复用 image-ocr.ts 的 listProviderModels）
  const providerModels = listProviderModels(existing, providerKey);

  let selectedModel: string | undefined;
  if (providerModels.length > 0) {
    const choices = [
      {
        value: "__auto__",
        label: "自动选择（推荐）",
        hint: "使用 provider 配置中的第一个 vision 模型",
      },
      ...providerModels.map((m) => ({
        value: m.id,
        label: m.label,
      })),
      { value: "__custom__", label: "自定义模型 ID", hint: "手动输入模型名" },
    ];

    const modelChoice = guardCancel(
      await clackSelect({
        message: "选择模型：",
        options: choices,
        initialValue: "__auto__",
      })
    );

    if (modelChoice === "__custom__") {
      selectedModel = guardCancel(
        await clackText({
          message: "输入模型 ID：",
          placeholder: "moonshot-v1-8k-vision-preview",
        })
      );
    } else if (modelChoice !== "__auto__") {
      selectedModel = modelChoice;
    }
  } else {
    const customModel = guardCancel(
      await clackText({
        message: "输入要使用的 vision 模型 ID：",
        placeholder: "moonshot-v1-8k-vision-preview",
      })
    );
    selectedModel = customModel || undefined;
  }

  // OCR 参数
  const maxCharsStr = guardCancel(
    await clackText({
      message: "图片描述文字上限（字符数）：",
      initialValue: "500",
    })
  );

  const minImageBytesStr = guardCancel(
    await clackText({
      message: "最小图片大小（字节，小于视为表情/贴图跳过）：",
      initialValue: "10240",
    })
  );

  const customPrompt = guardCancel(
    await clackText({
      message: "自定义 OCR prompt（可选，留空使用内置 prompt）：",
      placeholder: "留空回车跳过",
      initialValue: "",
    })
  );

  // ===== API key 验证 =====
  const shouldValidate = guardCancel(
    await clackConfirm({
      message: "是否验证 API key（发送一张 1×1 测试图片）？",
      initialValue: true,
    })
  );

  let validationOk = true;
  if (shouldValidate) {
    const validation = await validateApiKey(existing, providerKey, selectedModel);
    if (validation.ok) {
      clackNote(validation.message, "验证结果");
    } else {
      clackNote(validation.message + "\n\n建议检查 API key 和模型 ID 后再试。", "验证失败");
      const continueAnyway = guardCancel(
        await clackConfirm({
          message: "验证未通过，是否仍然保存配置？",
          initialValue: false,
        })
      );
      if (!continueAnyway) {
        clackOutro("已取消。修复问题后重新运行 openclaw onebot setup-image-ocr");
        return;
      }
      validationOk = false;
    }
  }

  const enableNow = guardCancel(
    await clackConfirm({
      message: "是否立即启用入站图片 OCR？",
      initialValue: validationOk,
    })
  );

  // 保存配置
  const channels = existing.channels || {};
  const onebotConfig = channels.onebot || {};

  const imageOcr: Record<string, unknown> = {
    enabled: enableNow,
    provider: providerKey,
    ...(selectedModel ? { model: selectedModel } : {}),
    maxChars: parseInt(String(maxCharsStr).trim(), 10) || 500,
    minImageBytes: parseInt(String(minImageBytesStr).trim(), 10) || 10240,
    ...(customPrompt?.trim() ? { prompt: customPrompt.trim() } : {}),
  };

  channels.onebot = {
    ...onebotConfig,
    imageOcr,
  };

  const next = { ...existing, channels };
  writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), "utf-8");

  clackNote(
    `配置已保存到 ${CONFIG_PATH}\n\n` +
      `Provider: ${providerKey}\n` +
      `模型: ${selectedModel || "自动选择"}\n` +
      `API 验证: ${validationOk ? "通过 ✓" : "未通过 ⚠"}\n` +
      `状态: ${enableNow ? "已启用" : "未启用（可手动将 imageOcr.enabled 改为 true）"}`,
    "配置摘要"
  );
  clackOutro("运行 openclaw gateway restart 使配置生效");
}
