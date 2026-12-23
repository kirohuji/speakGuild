import { betterAuth } from 'better-auth';
import { prismaAdapter } from '@better-auth/prisma-adapter';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { bearer, emailOTP, phoneNumber } from 'better-auth/plugins';
import { importPKCS8, SignJWT } from 'jose';
import { PrismaService } from '../../common/prisma/prisma.service';
import { TencentSmsService } from './sms/tencent-sms.service';
import { sendVerificationEmail } from './email/smtp-mailer';
import {
  SOCIAL_ACCOUNT_PASSWORD_NOT_SET,
  SOCIAL_ACCOUNT_PASSWORD_NOT_SET_MESSAGE,
  emailBelongsToSocialAccountWithoutPassword,
} from './social-password-login';

const prisma = new PrismaService();
const smsService = new TencentSmsService();

async function generateAppleClientSecret(
  clientId: string,
  teamId: string,
  keyId: string,
  privateKey: string,
) {
  const key = await importPKCS8(privateKey, 'ES256');
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: keyId })
    .setIssuer(teamId)
    .setSubject(clientId)
    .setAudience('https://appleid.apple.com')
    .setIssuedAt(now)
    .setExpirationTime(now + 180 * 24 * 60 * 60) // 6 months
    .sign(key);
}

function getTrustedOrigins() {
  const origins = (process.env.FRONTEND_URL || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  // Apple OAuth requires this origin for authentication.
  // Native Capacitor / Electron schemes are always trusted (FRONTEND_URL often omits them).
  const trusted = [
    'https://appleid.apple.com',
    'capacitor://localhost',
    'ionic://localhost',
    'capacitor-electron://localhost',
  ];

  if (origins.length) return [...new Set([...trusted, ...origins])];

  return [...trusted, 'http://localhost:5173', 'http://localhost'];
}

export const auth: any = betterAuth({
  appName: 'engjourney',
  baseURL: process.env.BETTER_AUTH_URL || `http://localhost:${process.env.PORT || 3001}`,
  basePath: '/api/auth',
  secret: process.env.BETTER_AUTH_SECRET,
  trustedOrigins: getTrustedOrigins(),
  database: prismaAdapter(prisma, {
    provider: 'postgresql',
  }),
  advanced: {
    disableCSRFCheck: true, // 原生 App 无 Origin 头，关闭 CSRF 校验（移动端无浏览器 CSRF 威胁）
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== '/sign-in/email') return;

      const body = (ctx.body || {}) as { email?: unknown; password?: unknown };
      const email = String(body.email || '');
      const password = String(body.password || '');
      const socialWithoutPassword = await emailBelongsToSocialAccountWithoutPassword(prisma, email);
      if (!socialWithoutPassword) return;

      // Keep response time close to a normal password check.
      if (password) {
        await ctx.context.password.hash(password);
      }

      throw new APIError('UNAUTHORIZED', {
        code: SOCIAL_ACCOUNT_PASSWORD_NOT_SET,
        message: SOCIAL_ACCOUNT_PASSWORD_NOT_SET_MESSAGE,
      });
    }),
  },
  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          await prisma.userOperationLog.create({
            data: {
              userId: user.id,
              action: 'auth.signup',
              summary: '用户注册',
              meta: { email: user.email },
            },
          }).catch(() => { /* 操作日志失败不能阻断注册 */ });
        },
      },
    },
    session: {
      create: {
        after: async (session) => {
          await prisma.userLoginLog.create({
            data: {
              userId: session.userId,
              sessionId: session.id,
              loginAt: session.createdAt,
              expiresAt: session.expiresAt,
              ipAddress: session.ipAddress,
              userAgent: session.userAgent,
            },
          }).catch(() => { /* 登录日志失败不能阻断用户登录 */ });
          await prisma.userOperationLog.create({
            data: {
              userId: session.userId,
              action: 'auth.login',
              summary: '用户登录',
              targetType: 'session',
              targetId: session.id,
              ipAddress: session.ipAddress,
              userAgent: session.userAgent,
            },
          }).catch(() => { /* 操作日志失败不能阻断用户登录 */ });
        },
      },
      delete: {
        after: async (session) => {
          await prisma.userOperationLog.create({
            data: {
              userId: session.userId,
              action: 'auth.logout',
              summary: '用户登出',
              targetType: 'session',
              targetId: session.id,
              ipAddress: session.ipAddress,
              userAgent: session.userAgent,
            },
          }).catch(() => { /* 操作日志失败不能阻断登出 */ });
        },
      },
    },
    account: {
      create: {
        after: async (account) => {
          if (account.providerId === 'credential') return;
          await prisma.userOperationLog.create({
            data: {
              userId: account.userId,
              action: 'auth.oauth_link',
              summary: `绑定第三方账号：${account.providerId}`,
              targetType: 'account',
              targetId: account.id,
              meta: { providerId: account.providerId },
            },
          }).catch(() => { /* 操作日志失败不能阻断绑定 */ });
        },
      },
      delete: {
        after: async (account) => {
          if (account.providerId === 'credential') return;
          await prisma.userOperationLog.create({
            data: {
              userId: account.userId,
              action: 'auth.oauth_unlink',
              summary: `解绑第三方账号：${account.providerId}`,
              targetType: 'account',
              targetId: account.id,
              meta: { providerId: account.providerId },
            },
          }).catch(() => { /* 操作日志失败不能阻断解绑 */ });
        },
      },
    },
  },
  emailAndPassword: {
    enabled: true,
  },
  session: {
    cookieCache: {
      enabled: true,
      maxAge: 60 * 60 * 24 * 7, // 7 天
    },
    cookieOptions: {
      sameSite: "none",
      secure: true
    },
  },
  socialProviders: {
    wechat: {
      clientId: process.env.WECHAT_CLIENT_ID || process.env.WECHAT_NATIVE_APP_ID || '',
      clientSecret: process.env.WECHAT_CLIENT_SECRET || process.env.WECHAT_NATIVE_APP_SECRET || '',
      lang: 'cn',
    },
    // Apple：native 端用 idToken 登录/绑定（verifyIdToken 只需 clientId，不需要 clientSecret）；
    // clientSecret 仅在 Web OAuth 授权码流程需要，未配置 APPLE_PRIVATE_KEY 时留空，避免误用 Web 流程。
    apple: async () => ({
      clientId: process.env.APPLE_CLIENT_ID || '',
      clientSecret: process.env.APPLE_PRIVATE_KEY
        ? await generateAppleClientSecret(
            process.env.APPLE_CLIENT_ID || '',
            process.env.APPLE_TEAM_ID || '',
            process.env.APPLE_KEY_ID || '',
            process.env.APPLE_PRIVATE_KEY,
          )
        : '',
      appBundleIdentifier: process.env.APPLE_APP_BUNDLE_IDENTIFIER || '',
    }),
  },
  account: {
    accountLinking: {
      // Apple 登录的 email 默认未验证，标记为可信 provider，允许显式绑定（linkSocial）
      trustedProviders: ['apple'],
      // 微信用户 email 为 xxx@wechat.local，与 Apple 邮箱不同，允许不同 email 显式绑定
      allowDifferentEmails: true,
    },
  },
  plugins: [
    bearer(),
    emailOTP({
      otpLength: 6,
      expiresIn: 300,
      changeEmail: { enabled: true },
      async sendVerificationOTP({ email, otp, type }) {
        await sendVerificationEmail({ email, otp, type });
      },
    }),
    phoneNumber({
      async sendOTP({ phoneNumber: phone, code }) {
        // 通过腾讯云短信服务发送验证码
        const result = await smsService.sendVerificationCode(phone, code);
        // 发送失败时打印日志，方便本地开发调试
        if (!result.sent) {
          console.log(`[SMS-FALLBACK][Phone OTP] phone=${phone} otp=${code}`);
        }
      },
      signUpOnVerification: {
        getTempEmail: (phone) => `${phone}@temp.local`,
        getTempName: (phone) => phone,
      },
    }),
  ],
  user: {
    additionalFields: {
      username: {
        type: 'string',
        required: false,
      },
      phoneNumber: {
        type: 'string',
        required: false,
      },
      phoneNumberVerified: {
        type: 'boolean',
        required: false,
        defaultValue: false,
      },
      role: {
        type: ['user', 'creator', 'admin'],
        required: false,
        defaultValue: 'user',
        input: false,
      },
    },
  },
});
