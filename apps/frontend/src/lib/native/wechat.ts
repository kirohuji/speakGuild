import { CapacitorWechat } from '@capgo/capacitor-wechat'
import { isCapacitorMobile } from './platform'

let initialized = false
let pendingAuthCode: Promise<string> | null = null

const WECHAT_AUTH_TIMEOUT_MS = 90_000

export interface NativeWechatPayParams {
  appId?: string
  partnerId: string
  prepayId: string
  nonceStr: string
  timeStamp: string
  package: string
  sign: string
}

function createState() {
  return crypto.randomUUID()
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string) {
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timeoutId) clearTimeout(timeoutId)
  })
}

export const WECHAT_NOT_INSTALLED = 'WECHAT_NOT_INSTALLED'

async function ensureWechatInitialized() {
  if (!isCapacitorMobile()) {
    throw new Error('Native WeChat is only available inside the mobile app')
  }

  const appId = import.meta.env.VITE_WECHAT_APP_ID
  const universalLink = import.meta.env.VITE_WECHAT_UNIVERSAL_LINK

  if (!appId) {
    throw new Error('WeChat App ID is not configured')
  }

  if (!initialized) {
    await CapacitorWechat.initialize({ appId, universalLink })
    initialized = true
  }
}

async function ensureWechatReady() {
  await ensureWechatInitialized()

  const { installed } = await CapacitorWechat.isInstalled()
  if (!installed) {
    throw new Error(WECHAT_NOT_INSTALLED)
  }
}

export async function isNativeWechatInstalled() {
  await ensureWechatInitialized()
  const { installed } = await CapacitorWechat.isInstalled()
  return installed
}

export async function requestNativeWechatAuthCode() {
  if (pendingAuthCode) {
    return pendingAuthCode
  }

  pendingAuthCode = requestNativeWechatAuthCodeOnce().finally(() => {
    pendingAuthCode = null
  })

  return pendingAuthCode
}

async function requestNativeWechatAuthCodeOnce() {
  await ensureWechatReady()

  const state = createState()
  const response = await withTimeout(
    CapacitorWechat.auth({
      scope: 'snsapi_userinfo',
      state,
    }),
    WECHAT_AUTH_TIMEOUT_MS,
    'WeChat authorization timed out',
  )

  if (!response.code || response.state !== state) {
    throw new Error('Invalid WeChat authorization response')
  }

  return response.code
}

export async function requestNativeWechatPay({ appId, ...params }: NativeWechatPayParams) {
  if (appId && appId !== import.meta.env.VITE_WECHAT_APP_ID) {
    throw new Error('WeChat payment App ID does not match the installed app')
  }
  await ensureWechatReady()
  await CapacitorWechat.sendPaymentRequest(params)
}
