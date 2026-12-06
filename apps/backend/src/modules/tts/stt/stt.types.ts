/**
 * STT（语音转文字）统一类型定义
 * 所有供应商的输入/输出都走这个契约
 */

/** 转写请求入参 */
export interface SttTranscribeInput {
  /** 音频原始 Buffer */
  audioBuffer: Buffer
  /** MIME 类型，如 audio/webm */
  mimeType: string
  /** 原始文件名（含扩展名） */
  fileName: string
  /** 可选：指定识别语言（如 zh-CN, en-US），不传则由供应商自行检测 */
  language?: string
  /** 可选：采样温度 0-1，默认 0.2。越高越随机 */
  temperature?: number
  /** 可选：是否返回词级别时间戳，默认 true。关闭可提速 */
  enableTimestamps?: boolean
  /** 可选：Whisper 本地推理服务地址，优先级高于环境变量 */
  inferenceUrl?: string
  /** 可选：Whisper 请求超时时间，单位毫秒 */
  timeoutMs?: number
  /** 可选：腾讯云 SecretId，优先级高于环境变量 */
  tencentSecretId?: string
  /** 可选：腾讯云 SecretKey，优先级高于环境变量 */
  tencentSecretKey?: string
  /** 可选：腾讯云地域，优先级高于环境变量 */
  tencentRegion?: string
  /** 可选：模型名（Groq 等云 STT） */
  model?: string
  /** 可选：Groq API Key */
  groqApiKey?: string
  /** 可选：Groq Base URL，默认 https://api.groq.com/openai/v1 */
  groqBaseUrl?: string
  /** 可选：MiniMax API Key（ASR 与 TTS 共用） */
  minimaxApiKey?: string
  /** 可选：MiniMax Base URL，默认 https://api.minimax.io */
  minimaxBaseUrl?: string
  /** 可选：可公网访问的音频 URL（Paraformer 等异步 file_url 模型需要） */
  audioUrl?: string
  /** 可选：DashScope / 百炼 API Key（Paraformer） */
  paraformerApiKey?: string
  /** 可选：DashScope API root，默认 https://dashscope.aliyuncs.com */
  paraformerBaseUrl?: string
}

/** 词级别时间戳 */
export interface SttWordTimestamp {
  text: string
  /** 起始时间，纳秒 */
  start_time: number
  /** 结束时间，纳秒（可选） */
  end_time?: number
}

/** 转写结果 */
export interface SttTranscribeResult {
  /** 转写全文，失败时为 null */
  text: string | null
  /** 词级别时间戳，供应商不支持时为 null */
  wordTimestamps: SttWordTimestamp[] | null
}
