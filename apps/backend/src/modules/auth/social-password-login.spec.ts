import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { emailBelongsToSocialAccountWithoutPassword } from './social-password-login';

function createLookup(options: {
  user?: { id: string } | null;
  credential?: { password: string | null } | null;
}) {
  return {
    user: {
      findFirst: async () => options.user ?? null,
    },
    account: {
      findFirst: async () => options.credential ?? null,
    },
  };
}

describe('emailBelongsToSocialAccountWithoutPassword', () => {
  it('returns false when the email is not registered', async () => {
    const matched = await emailBelongsToSocialAccountWithoutPassword(
      createLookup({ user: null }),
      'nobody@example.com',
    );
    assert.equal(matched, false);
  });

  it('returns true when the user exists without a credential password', async () => {
    const matched = await emailBelongsToSocialAccountWithoutPassword(
      createLookup({ user: { id: 'user-1' }, credential: null }),
      'Apple.User@Example.com',
    );
    assert.equal(matched, true);
  });

  it('returns true when the credential account has an empty password', async () => {
    const matched = await emailBelongsToSocialAccountWithoutPassword(
      createLookup({ user: { id: 'user-1' }, credential: { password: null } }),
      'user@example.com',
    );
    assert.equal(matched, true);
  });

  it('returns false when the user already has a password credential', async () => {
    const matched = await emailBelongsToSocialAccountWithoutPassword(
      createLookup({
        user: { id: 'user-1' },
        credential: { password: 'hashed-password' },
      }),
      'user@example.com',
    );
    assert.equal(matched, false);
  });
});
