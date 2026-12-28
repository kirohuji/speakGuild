import { IsString, IsIn, IsOptional, IsBoolean, MaxLength } from 'class-validator';

export class CreateOrderDto {
  @IsString()
  planId: string;

  @IsIn(['alipay', 'wechat'])
  paymentMethod: 'alipay' | 'wechat';

  @IsIn(['monthly', 'yearly'])
  billingCycle: 'monthly' | 'yearly';

  @IsOptional()
  usePoints?: number;

  /** web: 电脑网页/扫码；android: 手机支付宝 WAP + 微信 APP 支付 */
  @IsOptional()
  @IsIn(['web', 'android'])
  clientScene?: 'web' | 'android';

  @IsOptional()
  @IsBoolean()
  alipayAppPay?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  returnPath?: string;
}

export class PaymentCallbackDto {
  /** 支付宝/微信回调的原始参数 */
  [key: string]: any;
}

export interface OrderResult {
  orderNo: string;
  amount: number;
  paymentMethod: string;
  payUrl?: string;       // 支付宝支付跳转 URL
  alipayOrderInfo?: string;
  qrCode?: string;       // 微信扫码支付 code_url
  appPay?: {
    appId?: string;
    partnerId: string;
    prepayId: string;
    nonceStr: string;
    timeStamp: string;
    package: string;
    sign: string;
  };
  status: string;
}
