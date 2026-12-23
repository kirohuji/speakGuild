export const SOCIAL_ACCOUNT_PASSWORD_NOT_SET = 'SOCIAL_ACCOUNT_PASSWORD_NOT_SET'

export function isSocialAccountPasswordNotSet(error: any): boolean {
  const code = String(
    error?.code || error?.data?.code || error?.response?.data?.code || '',
  ).toUpperCase()
  if (code === SOCIAL_ACCOUNT_PASSWORD_NOT_SET) return true

  const message = String(
    error?.data?.message ||
    error?.response?.data?.message ||
    error?.message ||
    '',
  )
  return (
    message.includes('尚未设置密码') ||
    message.toLowerCase().includes('no password has been set') ||
    message.includes('パスワードが設定されていません')
  )
}

export function mapLoginError(error: any, t: (key: string) => string): string {
  if (isSocialAccountPasswordNotSet(error)) {
    return t('auth.socialLoginPasswordNotSet')
  }

  const code = String(error?.code || error?.data?.code || error?.response?.data?.code || '').toUpperCase()
  const rawMessage =
    error?.data?.message ||
    error?.response?.data?.message ||
    error?.message ||
    ''
  const message = String(rawMessage).toLowerCase()

  if (
    code === 'INVALID_EMAIL_OR_PASSWORD' ||
    code === 'USER_NOT_FOUND' ||
    message.includes('invalid email') ||
    message.includes('password') ||
    message.includes('user not found')
  ) {
    return t('auth.invalidCredentials')
  }
  if (!message) return t('auth.loginFailed')
  if (message.includes('otp') || message.includes('verification code')) return t('auth.invalidOtp')
  if (message.includes('too many requests') || message.includes('rate limit')) return t('auth.rateLimit')
  if (message.includes('network') || message.includes('failed to fetch')) return t('auth.networkError')
  if (message.includes('email')) return t('auth.invalidEmail')

  return rawMessage || t('auth.loginFailed')
}
