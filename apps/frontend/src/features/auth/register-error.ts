export function mapRegisterError(error: any, t: (key: string) => string): string {
  const code = String(error?.code || error?.data?.code || error?.response?.data?.code || '').toUpperCase()
  const rawMessage = String(
    error?.data?.message ||
    error?.response?.data?.message ||
    error?.message ||
    '',
  )
  const message = rawMessage.toLowerCase()

  if (
    code === 'USER_ALREADY_EXISTS' ||
    code === 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL' ||
    message.includes('already exists') ||
    message.includes('already registered') ||
    message.includes('email already')
  ) {
    return t('auth.emailAlreadyRegistered')
  }
  if (code === 'INVALID_EMAIL' || message.includes('invalid email')) {
    return t('auth.invalidEmail')
  }
  if (code === 'PASSWORD_TOO_SHORT' || message.includes('password too short')) {
    return t('auth.passwordMinLength')
  }
  if (message.includes('too many requests') || message.includes('rate limit') || code === 'TOO_MANY_REQUESTS') {
    return t('auth.rateLimit')
  }
  if (message.includes('network') || message.includes('failed to fetch')) {
    return t('auth.networkError')
  }
  if (code === 'SIGN_UP_SESSION_MISSING' || message.includes('未登录') || message.includes('unauthorized')) {
    return t('auth.registerFailedRetry')
  }
  return rawMessage || t('auth.registerFailed')
}
