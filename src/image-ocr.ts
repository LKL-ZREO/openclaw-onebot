/**
 * 图片 OCR / Vision API 抽象
 *
 * 通过配置的 AI provider 对图片做 OCR / 理解，返回纯文本描述。
 * 支持多 provider（Kimi/Moonshot、OpenAI、Anthropic），自动降级。
 */

export interface ImageOcrOptions {
  /** 是否启用入站图片 OCR（默认 false，优先使用 OpenClaw tools.media） */
  enabled: boolean;
  /** 指定 provider，默认自动从 models.providers 中查找支持 image 的 */
  provider?: string;
  /** 覆盖模型 ID */
  model?: string;
  /** 描述文字上限（字符数），默认 500 */
  maxChars?: number;
  /** 小于此字节数的图片跳过（表情/贴图过滤），默认 10240 (10KB) */
  minImageBytes?: number;
  /** 自定义 OCR prompt */
  prompt?: string;
}

const DEFAULT_OCR_PROMPT = [
  "请识别并提取这张图片中的所有文字内容。要求：",
  "1. 保持原文的格式和排版结构（段落、换行、列表等）",
  "2. 对于表格或表单，用文本方式还原其结构",
  "3. 对于代码，原样输出",
  "4. 如果图片中没有文字，简要描述图片内容",
  "5. 直接输出结果，不要加任何前缀说明或评论",
].join("\n");

/**
 * 从 api.config 中读取 imageOcr 配置
 */
export function getImageOcrConfig(apiConfig: any): ImageOcrOptions {
  const raw = apiConfig?.channels?.onebot?.imageOcr ?? {};
  return {
    enabled: Boolean(raw.enabled),
    provider: typeof raw.provider === "string" ? raw.provider : undefined,
    model: typeof raw.model === "string" ? raw.model : undefined,
    maxChars: typeof raw.maxChars === "number" ? raw.maxChars : 500,
    minImageBytes: typeof raw.minImageBytes === "number" ? raw.minImageBytes : 10240,
    prompt: typeof raw.prompt === "string" ? raw.prompt : undefined,
  };
}

export interface ProviderVisionConfig {
  apiKey: string;
  baseUrl: string;
  models: string[];
  /** API 格式类型，决定请求体结构 */
  format: "openai" | "anthropic";
}

/** 供 TUI 配置向导使用的 provider 摘要 */
export interface DiscoveredProvider {
  key: string;
  label: string;
  modelCount: number;
  baseUrl: string;
}

const PROVIDER_LABELS: Record<string, string> = {
  kimi: "Kimi / Moonshot",
  moonshot: "Moonshot / Kimi",
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google Gemini",
  minimax: "MiniMax",
  zai: "Z.AI / GLM",
};

/**
 * 列出所有已配置 API key 的 vision provider（供 TUI 向导使用）。
 * 与 extractProviderConfig 共享同一套 provider 读取逻辑。
 */
export function listVisionProviders(apiConfig: any): DiscoveredProvider[] {
  const providers = apiConfig?.models?.providers ?? apiConfig?.providers ?? {};
  const discovered: DiscoveredProvider[] = [];

  for (const [key, p] of Object.entries(providers) as [string, any][]) {
    const apiKey =
      p?.apiKey || p?.auth?.apiKey || p?.api_key || "";
    if (!apiKey) continue;

    const models: any[] = p?.models ?? [];
    const visionModels = models.filter((m: any) => {
      const input = m?.input;
      if (!input) return false;
      return Array.isArray(input) && input.includes("image");
    });

    const label = PROVIDER_LABELS[key] ?? key;
    const baseUrl = p?.baseUrl || p?.auth?.baseUrl || "";

    // 有 vision 模型，或是知名 vision provider（即使没声明 input）
    if (
      visionModels.length > 0 ||
      ["kimi", "moonshot", "openai", "anthropic", "google"].includes(key)
    ) {
      discovered.push({
        key,
        label: `${label}${visionModels.length > 0 ? ` (${visionModels.length} 个 vision 模型)` : ""}`,
        modelCount: visionModels.length,
        baseUrl,
      });
    }
  }

  return discovered;
}

/**
 * 获取指定 provider 的模型列表（供 TUI 向导使用）
 */
export function listProviderModels(
  apiConfig: any,
  providerKey: string
): Array<{ id: string; label: string }> {
  const p = apiConfig?.models?.providers?.[providerKey];
  if (!p) return [];

  const models: any[] = p?.models ?? [];
  return models
    .filter((m: any) => m?.id)
    .map((m: any) => {
      const input = m?.input;
      const tags: string[] = [];
      if (Array.isArray(input)) {
        if (input.includes("image")) tags.push("vision");
        if (input.includes("text")) tags.push("text");
      }
      const tag = tags.length > 0 ? ` [${tags.join("+")}]` : "";
      return { id: m.id, label: `${m.id}${tag}` };
    });
}

/**
 * 从 openclaw.json 的 models.providers 中提取某个 provider 的 vision 配置
 */
function extractProviderConfig(
  apiConfig: any,
  preferredProvider?: string
): ProviderVisionConfig | null {
  const providers = apiConfig?.models?.providers ?? apiConfig?.providers ?? {};

  // 如果指定了 provider，优先用它
  const providerKeys = preferredProvider
    ? [preferredProvider]
    : Object.keys(providers);

  for (const key of providerKeys) {
    const p = providers[key];
    if (!p) continue;

    const apiKey =
      p?.apiKey || p?.auth?.apiKey || p?.api_key || "";

    if (!apiKey) continue;

    const baseUrl =
      p?.baseUrl ||
      p?.auth?.baseUrl ||
      (key === "kimi" || key === "moonshot" ? "https://api.moonshot.cn/v1" : "") ||
      (key === "openai" ? "https://api.openai.com/v1" : "") ||
      "";

    if (!baseUrl) continue;

    // 取支持 image 输入的模型
    const models: string[] = (p?.models ?? [])
      .filter((m: any) => {
        const input = m?.input;
        if (!input) return true; // 没声明 input 的也试试
        return Array.isArray(input) && input.includes("image");
      })
      .map((m: any) => m?.id)
      .filter(Boolean);

    // 如果没有找到带 image 标记的，就用所有模型
    if (models.length === 0) {
      const allModels: string[] = (p?.models ?? [])
        .map((m: any) => m?.id)
        .filter(Boolean);
      models.push(...allModels);
    }

    if (models.length === 0) {
      // 没有配置模型列表，使用 provider 特定的降级
      if (key === "kimi" || key === "moonshot") {
        models.push("kimi-k2.6");
      }
    }

    // 判断 API 格式
    const format: "openai" | "anthropic" =
      key === "anthropic" ? "anthropic" : "openai";

    return { apiKey, baseUrl, models, format };
  }

  return null;
}

/**
 * Kimi/Moonshot 专用降级模型列表
 */
const MOONSHOT_FALLBACK_MODELS = [
  "moonshot-v1-8k-vision-preview",
  "moonshot-v1-32k-vision-preview",
  "moonshot-v1-128k-vision-preview",
];

/**
 * 调用 vision API 对图片做 OCR / 理解
 * @param base64Image 图片的 base64 编码（不含 data: 前缀）
 * @param apiConfig openclaw 的 api.config 对象
 * @param options OCR 配置
 * @returns 文字描述，失败返回 null
 */
export async function describeImage(
  base64Image: string,
  apiConfig: any,
  options?: Partial<ImageOcrOptions>
): Promise<string | null> {
  const log = (globalThis as any).__onebotApi?.logger ?? {};
  const opts = { ...getImageOcrConfig(apiConfig), ...options };

  // 单层守卫：调用方（processMessageImages）负责检查 enabled，
  // 此处仅作为公共 API 的兜底防线
  if (!opts.enabled) return null;

  const provider = extractProviderConfig(apiConfig, opts.provider);
  if (!provider) {
    log.warn?.("[onebot] image-ocr: no vision provider configured");
    return null;
  }

  const prompt = opts.prompt || DEFAULT_OCR_PROMPT;
  const maxChars = opts.maxChars ?? 500;

  // 构建模型尝试列表：用户指定 > provider 配置 > 降级列表
  const modelsToTry: string[] = [];
  if (opts.model) modelsToTry.push(opts.model);
  modelsToTry.push(...provider.models.filter((m) => !modelsToTry.includes(m)));
  // 如果是 Kimi/Moonshot provider，追加降级模型
  if (
    provider.baseUrl.includes("moonshot") ||
    provider.baseUrl.includes("kimi")
  ) {
    for (const fm of MOONSHOT_FALLBACK_MODELS) {
      if (!modelsToTry.includes(fm)) modelsToTry.push(fm);
    }
  }

  for (const model of modelsToTry) {
    const isPrimary = model === modelsToTry[0];
    const timeoutMs = isPrimary ? 15000 : 30000;

    log.info?.(
      `[onebot] image-ocr: trying model=${model} baseUrl=${provider.baseUrl}`
    );

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      if (provider.format === "anthropic") {
        // Anthropic Messages API
        response = await fetch(`${provider.baseUrl}/messages`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": provider.apiKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model,
            max_tokens: Math.min(maxChars * 2, 4096),
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: prompt },
                  {
                    type: "image",
                    source: {
                      type: "base64",
                      media_type: "image/png",
                      data: base64Image,
                    },
                  },
                ],
              },
            ],
          }),
          signal: controller.signal,
        });
      } else {
        // OpenAI-compatible API (Kimi, OpenAI, etc.)
        response = await fetch(`${provider.baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${provider.apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: prompt },
                  {
                    type: "image_url",
                    image_url: { url: `data:image/png;base64,${base64Image}` },
                  },
                ],
              },
            ],
            max_tokens: Math.min(maxChars * 2, 4096),
            temperature: 1,
          }),
          signal: controller.signal,
        });
      }
    } catch (e: any) {
      clearTimeout(timer);
      log.warn?.(
        `[onebot] image-ocr: fetch failed for ${model}: ${e?.message}, trying next...`
      );
      continue;
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      log.warn?.(
        `[onebot] image-ocr: API error for ${model}: ${response.status} ${errText.substring(0, 200)}, trying next...`
      );
      continue;
    }

    const json = await response.json();
    let content: string | undefined;

    if (provider.format === "anthropic") {
      content = json?.content?.[0]?.text?.trim();
    } else {
      content = json?.choices?.[0]?.message?.content?.trim();
    }

    if (content) {
      if (content.length > maxChars) {
        content = content.slice(0, maxChars) + "...";
      }
      return content;
    }
    log.warn?.(
      `[onebot] image-ocr: ${model} returned empty content, trying next...`
    );
  }

  return null;
}
