import { registerPlugin } from '@capacitor/core'

export const Alipay = registerPlugin<{
  isInstalled(): Promise<{ installed: boolean }>
  pay(options: { orderInfo: string }): Promise<{ resultStatus?: string }>
  openWebCheckout(options: { url: string }): Promise<void>
}>('Alipay')
