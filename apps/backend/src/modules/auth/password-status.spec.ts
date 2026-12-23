import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { userHasCredentialPassword } from './password-status';

function createLookup(credential?: { password: string | null } | null) {
  return {
    account: {
      findFirst: async () => credential ?? null,
    },
  };
}

describe('userHasCredentialPassword', () => {
  it('returns false when the user has no credential account', async () => {
    const hasPassword = await userHasCredentialPassword(createLookup(null), 'user-1');
    assert.equal(hasPassword, false);
  });

  it('returns false when the credential account has an empty password', async () => {
    const hasPassword = await userHasCredentialPassword(
      createLookup({ password: null }),
      'user-1',
    );
    assert.equal(hasPassword, false);
  });

  it('returns true when the user already has a password', async () => {
    const hasPassword = await userHasCredentialPassword(
      createLookup({ password: 'hashed-password' }),
      'user-1',
    );
    assert.equal(hasPassword, true);
  });
});
