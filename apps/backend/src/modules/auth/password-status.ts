type CredentialLookup = {
  account: {
    findFirst: (args: {
      where: { userId: string; providerId: string };
      select: { password: true };
    }) => Promise<{ password: string | null } | null>;
  };
};

export async function userHasCredentialPassword(
  prisma: CredentialLookup,
  userId: string,
): Promise<boolean> {
  if (!userId) return false;

  const credential = await prisma.account.findFirst({
    where: { userId, providerId: 'credential' },
    select: { password: true },
  });

  return Boolean(credential?.password);
}
