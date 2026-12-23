export const SOCIAL_ACCOUNT_PASSWORD_NOT_SET = 'SOCIAL_ACCOUNT_PASSWORD_NOT_SET';

export const SOCIAL_ACCOUNT_PASSWORD_NOT_SET_MESSAGE =
  '该邮箱已通过 Apple 等第三方登录注册，尚未设置密码。';

type EmailAccountLookup = {
  user: {
    findFirst: (args: {
      where: { email: { equals: string; mode: 'insensitive' } };
      select: { id: true };
    }) => Promise<{ id: string } | null>;
  };
  account: {
    findFirst: (args: {
      where: { userId: string; providerId: string };
      select: { password: true };
    }) => Promise<{ password: string | null } | null>;
  };
};

export async function emailBelongsToSocialAccountWithoutPassword(
  prisma: EmailAccountLookup,
  email: string,
): Promise<boolean> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;

  const user = await prisma.user.findFirst({
    where: { email: { equals: normalized, mode: 'insensitive' } },
    select: { id: true },
  });
  if (!user) return false;

  const credential = await prisma.account.findFirst({
    where: { userId: user.id, providerId: 'credential' },
    select: { password: true },
  });

  return !credential?.password;
}
