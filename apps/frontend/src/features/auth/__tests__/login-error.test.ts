import { describe, expect, it } from 'vitest'
import { mapLoginError } from '../login-error'

const t = (key: string) => key

describe('mapLoginError', () => {
  it('maps social accounts without a password to the short hint', () => {
    expect(mapLoginError({
      code: 'SOCIAL_ACCOUNT_PASSWORD_NOT_SET',
      message: '该邮箱已通过 Apple 等第三方登录注册，尚未设置密码。',
    }, t)).toBe('auth.socialLoginPasswordNotSet')
  })

  it('keeps ordinary credential failures generic', () => {
    expect(mapLoginError({
      code: 'INVALID_EMAIL_OR_PASSWORD',
      message: 'Invalid email or password',
    }, t)).toBe('auth.invalidCredentials')
  })
})
