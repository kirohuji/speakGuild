import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { MobileUpdatesService } from './mobile-updates.service';

interface BundleRow {
  id: string;
  version: string;
  platform: string;
  channel: string;
  enabled: boolean;
  isMandatory: boolean;
  rolloutPercent: number;
  allowMajorUpgrade: boolean;
  minNativeVersion: string | null;
  releaseLine: string | null;
  notifyPolicy: string | null;
  assetId: string;
}

function makeBundle(overrides: Partial<BundleRow> = {}): BundleRow {
  return {
    id: 'b-1',
    version: '1.0.3',
    platform: 'electron',
    channel: 'production',
    enabled: true,
    isMandatory: false,
    rolloutPercent: 100,
    allowMajorUpgrade: false,
    minNativeVersion: null,
    releaseLine: null,
    notifyPolicy: 'auto',
    assetId: 'asset-1',
    ...overrides,
  };
}

function createService(bundles: BundleRow[], tester: any = null) {
  let findUniqueCalls = 0;
  let lastReportedBundleId: string | null | undefined;
  const prisma = {
    $executeRaw: async () => 1,
    mobileOtaTester: {
      findUnique: async () => tester,
      upsert: async ({ update }: { update: { lastReportedBundleId: string | null } }) => {
        lastReportedBundleId = update.lastReportedBundleId;
        return {};
      },
    },
    userLoginLog: {
      findFirst: async () => null,
      update: async () => ({}),
    },
    mobileBundle: {
      findMany: async ({ where }: any) =>
        bundles.filter(
          (b) =>
            b.platform === where.platform &&
            (where.channel === undefined || b.channel === where.channel) &&
            (where.enabled === undefined || b.enabled === where.enabled) &&
            (where.version === undefined || b.version === where.version),
        ),
      findUnique: async ({ where }: any) => {
        findUniqueCalls += 1;
        const key = where.version_platform_channel;
        return (
          bundles.find(
            (b) =>
              b.version === key.version &&
              b.platform === key.platform &&
              b.channel === key.channel,
          ) ?? null
        );
      },
    },
  };
  const fileAssets = {
    getPrivateUrlByAssetId: async (assetId: string) => ({
      url: `https://cos.example.com/${assetId}.zip`,
    }),
  };
  return {
    service: new MobileUpdatesService(prisma as any, fileAssets as any),
    getFindUniqueCalls: () => findUniqueCalls,
    getLastReportedBundleId: () => lastReportedBundleId,
  };
}

describe('MobileUpdatesService running bundle statistics', () => {
  it('attributes a non-builtin report only when it identifies a single package', async () => {
    const params = {
      userId: 'user-1',
      platform: 'electron',
      currentBundleVersion: '1.0.3',
      isBuiltin: false,
    };
    const unique = createService([makeBundle()]);
    await unique.service.checkUpdate(params);
    assert.equal(unique.getLastReportedBundleId(), 'b-1');

    await unique.service.checkUpdate({ ...params, isBuiltin: true });
    assert.equal(unique.getLastReportedBundleId(), null);

    const ambiguous = createService([
      makeBundle(),
      makeBundle({ id: 'b-2', channel: 'staging' }),
    ]);
    await ambiguous.service.checkUpdate(params);
    assert.equal(ambiguous.getLastReportedBundleId(), null);
  });
});

describe('MobileUpdatesService.checkUpdate rollbackToBuiltin', () => {
  it('never rolls back when client reports isBuiltin=true', async () => {
    const { service, getFindUniqueCalls } = createService([
      makeBundle({ version: '1.0.0', enabled: false }),
    ]);

    const res = await service.checkUpdate({
      platform: 'electron',
      nativeVersion: '1.0.0',
      currentBundleVersion: '1.0.0',
      isBuiltin: true,
    });

    assert.deepEqual(res, { message: 'No update available' });
    assert.equal(getFindUniqueCalls(), 0);
  });

  it('never rolls back for legacy client without isBuiltin when current matches nativeVersion or nativeVersion is missing', async () => {
    const { service, getFindUniqueCalls } = createService([
      makeBundle({ version: '1.0.0', enabled: false }),
    ]);

    const same = await service.checkUpdate({
      platform: 'ios',
      nativeVersion: '1.0.0',
      currentBundleVersion: '1.0.0',
    });
    assert.deepEqual(same, { message: 'No update available' });

    const missingNative = await service.checkUpdate({
      platform: 'ios',
      currentBundleVersion: '1.0.3',
    });
    assert.deepEqual(missingNative, { message: 'No update available' });
    assert.equal(getFindUniqueCalls(), 0);
  });

  it('returns rollbackToBuiltin=true when running OTA is disabled and no newer bundle exists', async () => {
    const { service } = createService([
      makeBundle({ version: '1.0.3', enabled: false }),
    ]);

    const res = await service.checkUpdate({
      platform: 'electron',
      nativeVersion: '1.0.0',
      currentBundleVersion: '1.0.3',
      isBuiltin: false,
    });

    assert.deepEqual(res, { message: 'No update available', rollbackToBuiltin: true });
  });

  it('returns rollbackToBuiltin=true when running OTA was deleted from database', async () => {
    const { service } = createService([]);

    const res = await service.checkUpdate({
      platform: 'ios',
      nativeVersion: '1.0.0',
      currentBundleVersion: '1.0.3',
      isBuiltin: false,
    });

    assert.deepEqual(res, { message: 'No update available', rollbackToBuiltin: true });
  });

  it('returns rollbackToBuiltin=true even when OTA version equals nativeVersion if isBuiltin=false', async () => {
    const { service } = createService([
      makeBundle({ version: '1.0.0', enabled: false }),
    ]);

    const res = await service.checkUpdate({
      platform: 'electron',
      nativeVersion: '1.0.0',
      currentBundleVersion: '1.0.0',
      isBuiltin: false,
    });

    assert.deepEqual(res, { message: 'No update available', rollbackToBuiltin: true });
  });

  it('stays on current OTA when it is still enabled and no newer bundle exists', async () => {
    const { service } = createService([
      makeBundle({ version: '1.0.3', enabled: true }),
    ]);

    const res = await service.checkUpdate({
      platform: 'electron',
      nativeVersion: '1.0.0',
      currentBundleVersion: '1.0.3',
      isBuiltin: false,
    });

    assert.deepEqual(res, { message: 'No update available' });
  });

  it('prefers upgrading to a newer enabled bundle instead of rolling back disabled current OTA', async () => {
    const { service, getFindUniqueCalls } = createService([
      makeBundle({ id: 'b-3', version: '1.0.3', enabled: false }),
      makeBundle({ id: 'b-4', version: '1.0.4', enabled: true, assetId: 'asset-4' }),
    ]);

    const res = await service.checkUpdate({
      platform: 'electron',
      nativeVersion: '1.0.0',
      currentBundleVersion: '1.0.3',
      isBuiltin: false,
    });

    assert.equal((res as any).version, '1.0.4');
    assert.equal((res as any).url, 'https://cos.example.com/asset-4.zip');
    assert.equal((res as any).rollbackToBuiltin, undefined);
    assert.equal(getFindUniqueCalls(), 0);
  });

  it('rolls back disabled current OTA when newer bundle rollout skips the device', async () => {
    const { service } = createService([
      makeBundle({ id: 'b-3', version: '1.0.3', enabled: false }),
      makeBundle({ id: 'b-4', version: '1.0.4', enabled: true, rolloutPercent: 0 }),
    ]);

    const res = await service.checkUpdate({
      platform: 'electron',
      deviceId: 'device-1',
      nativeVersion: '1.0.0',
      currentBundleVersion: '1.0.3',
      isBuiltin: false,
    });

    assert.deepEqual(res, { message: 'No update available', rollbackToBuiltin: true });
  });

  it('scopes disabled-bundle lookup by effective channel', async () => {
    const { service } = createService(
      [
        makeBundle({ id: 'b-prod', version: '1.0.3', channel: 'production', enabled: false }),
        makeBundle({ id: 'b-stg', version: '1.0.3', channel: 'staging', enabled: true }),
      ],
      { enabled: true, channel: 'staging' },
    );

    const stagingRes = await service.checkUpdate({
      platform: 'electron',
      userId: 'tester-1',
      nativeVersion: '1.0.0',
      currentBundleVersion: '1.0.3',
      isBuiltin: false,
    });
    assert.deepEqual(stagingRes, { message: 'No update available' });

    const prodRes = await service.checkUpdate({
      platform: 'electron',
      nativeVersion: '1.0.0',
      currentBundleVersion: '1.0.3',
      isBuiltin: false,
    });
    assert.deepEqual(prodRes, { message: 'No update available', rollbackToBuiltin: true });
  });

  it('does not serve an ios bundle to an android client even when versions match', async () => {
    const { service } = createService([
      makeBundle({ id: 'b-ios', version: '1.0.4', platform: 'ios', enabled: true }),
    ]);

    const res = await service.checkUpdate({
      platform: 'android',
      nativeVersion: '1.0.2',
      currentBundleVersion: '1.0.3',
      isBuiltin: false,
    });

    assert.deepEqual(res, { message: 'No update available', rollbackToBuiltin: true });
  });
});
