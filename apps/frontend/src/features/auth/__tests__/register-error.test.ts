import { describe, expect, it } from 'vitest'
import { mapRegisterError } from '../register-error'

const t = (key: string) => key

describe('mapRegisterError', () => {
  it('maps duplicate email codes to a login hint', () => {
    expect(mapRegisterError({
      code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL',
      message: 'User already exists. Use another email.',
    }, t)).toBe('auth.emailAlreadyRegistered')
  })

  it('maps already-exists messages even without a code', () => {
    expect(mapRegisterError({
      message: 'User already exists. Use another email.',
    }, t)).toBe('auth.emailAlreadyRegistered')
  })

  it('does not treat a failed signup as success-path copy', () => {
    expect(mapRegisterError({
      code: 'SIGN_UP_SESSION_MISSING',
      message: '注册失败',
    }, t)).toBe('auth.registerFailedRetry')
  })
})
