import { Injectable, Logger } from '@nestjs/common';
import { createDecipheriv, createPublicKey, createVerify } from 'crypto';
import type WxPay from 'wechatpay-node-v3';
import type {
  PaymentProvider,
  CreatePaymentParams,
  PaymentResult,
  CallbackVerification,
} from './payment-provider.interface';

function toPemPrivateKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.startsWith('-----BEGIN')) return trimmed;
  const body = trimmed.match(/.{1,64}/g)?.join('\n') || trimmed;
  return `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`;
}

@Injectable()
export class WechatProvider implements PaymentProvider {
  private readonly logger = new Logger(WechatProvider.name);
  private readonly client: WxPay | null = null;
  private readonly appId = process.env.WECHAT_PAY_APP_ID || '';
  private readonly mchId = process.env.WECHAT_PAY_MCH_ID || '';
  private readonly apiV3Key = process.env.WECHAT_PAY_API_V3_KEY || '';
  private readonly platformKeyId = process.env.WECHAT_PAY_PUBLIC_KEY_ID;
  private readonly platformKey = process.env.WECHAT_PAY_PUBLIC_KEY?.replace(/\\n/g, '\n');

  constructor() {
    const appId = process.env.WECHAT_PAY_APP_ID;
    const mchId = process.env.WECHAT_PAY_MCH_ID;
    const apiV3Key = process.env.WECHAT_PAY_API_V3_KEY;
    const privateKey = process.env.WECHAT_PAY_PRIVATE_KEY;
    const serialNo = process.env.WECHAT_PAY_SERIAL_NO;

    if (appId && mchId && apiV3Key && Buffer.byteLength(apiV3Key) === 32 && privateKey && serialNo) {
      try {
        const sdk = require('wechatpay-node-v3');
        const Client: typeof WxPay = sdk.default || sdk;
        const merchantKey = toPemPrivateKey(privateKey.replace(/\\n/g, '\n'));
        this.client = new Client({
          appid: appId,
          mchid: mchId,
          publicKey: Buffer.from(createPublicKey(merchantKey).export({ type: 'spki', format: 'pem' })),
          privateKey: Buffer.from(merchantKey),
          serial_no: serialNo,
          key: apiV3Key,
        });
        this.logger.log('微信支付 SDK 已初始化');
      } catch (e) {
        this.logger.warn('微信支付 SDK 初始化失败');
      }
    } else {
      this.logger.warn('微信支付配置不完整');
    }
  }

  async createPayment(params: CreatePaymentParams): Promise<PaymentResult> {
    if (!this.client) {
      return process.env.NODE_ENV === 'production' ? { success: false } : this.createMockPayment(params);
    }

    try {
      if (params.clientScene === 'android') {
        return await this.createAppPayment(this.client, params);
      }

      const result = await this.client.transactions_native({
        description: params.subject,
        out_trade_no: params.orderNo,
        notify_url: params.notifyUrl,
        amount: {
          total: params.amount,
          currency: 'CNY',
        },
      });

      if (result.status === 200 && result.data?.code_url) {
        return {
          success: true,
          qrCode: result.data.code_url,
        };
      }

      return { success: false };
    } catch (error) {
      this.logger.error('微信支付创建支付失败', error);
      return { success: false };
    }
  }

  private async createAppPayment(client: WxPay, params: CreatePaymentParams): Promise<PaymentResult> {
    const result = await client.transactions_app({
      description: params.subject,
      out_trade_no: params.orderNo,
      notify_url: params.notifyUrl,
      amount: {
        total: params.amount,
        currency: 'CNY',
      },
    });

    const data = result.data;
    if (result.status !== 200 || !data?.prepayid || !data.sign || data.appid !== this.appId) {
      this.logger.error(`微信 APP 支付下单失败: ${JSON.stringify(result.data || result)}`);
      return { success: false };
    }

    return {
      success: true,
      appPay: {
        appId: data.appid,
        partnerId: data.partnerid,
        prepayId: data.prepayid,
        nonceStr: data.noncestr,
        timeStamp: data.timestamp,
        package: data.package,
        sign: data.sign,
      },
    };
  }

  async verifyCallback(params: Record<string, any>): Promise<CallbackVerification> {
    const invalid = { success: false, orderNo: '', paymentRef: '', amount: 0, rawData: params.body };
    if (!this.client) return invalid;

    try {
      const headers = params.headers || {};
      const sign = headers['wechatpay-signature'];
      const timestamp = headers['wechatpay-timestamp'];
      const nonce = headers['wechatpay-nonce'];
      const serial = headers['wechatpay-serial'];
      const bodyStr = params.rawBody;
      if (![sign, timestamp, nonce, serial, bodyStr].every((value) => typeof value === 'string' && value)) return invalid;

      const verified = serial.startsWith('PUB_KEY_ID_')
        ? Boolean(this.platformKey && serial === this.platformKeyId &&
          createVerify('RSA-SHA256').update(`${timestamp}\n${nonce}\n${bodyStr}\n`).verify(this.platformKey, sign, 'base64'))
        : await this.client.verifySign({ signature: sign, timestamp, nonce, body: bodyStr, serial, apiSecret: this.apiV3Key });
      if (!verified) return invalid;

      const body = JSON.parse(bodyStr);
      const resource = body.resource;
      if (body.event_type !== 'TRANSACTION.SUCCESS' || resource?.algorithm !== 'AEAD_AES_256_GCM') return invalid;

      const encrypted = Buffer.from(resource.ciphertext, 'base64');
      if (encrypted.length <= 16) return invalid;
      const decipher = createDecipheriv('aes-256-gcm', this.apiV3Key, resource.nonce, { authTagLength: 16 });
      decipher.setAAD(Buffer.from(resource.associated_data ?? ''));
      decipher.setAuthTag(encrypted.subarray(-16));
      const data = JSON.parse(Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()]).toString('utf8'));
      if (data.trade_state !== 'SUCCESS' || data.appid !== this.appId || data.mchid !== this.mchId ||
        !data.out_trade_no || !data.transaction_id || !Number.isInteger(data.amount?.total)) return invalid;

      return {
        success: true,
        orderNo: data.out_trade_no,
        paymentRef: data.transaction_id,
        amount: data.amount.total,
        rawData: body,
      };
    } catch (error) {
      this.logger.error('微信支付回调验证失败', error);
      return invalid;
    }
  }

  private async createMockPayment(params: CreatePaymentParams): Promise<PaymentResult> {
    this.logger.log(`[Mock 微信支付] 创建支付: ${params.orderNo}, ¥${(params.amount / 100).toFixed(2)}`);
    if (params.clientScene === 'android') {
      return {
        success: true,
        appPay: {
          partnerId: 'mock_mch',
          prepayId: `mock_prepay_${params.orderNo}`,
          nonceStr: 'mock_nonce',
          timeStamp: Math.floor(Date.now() / 1000).toString(),
          package: 'Sign=WXPay',
          sign: 'mock_sign',
        },
      };
    }
    return {
      success: true,
      qrCode: `wechat://mock-pay?orderNo=${params.orderNo}&amount=${(params.amount / 100).toFixed(2)}`,
    };
  }

}
