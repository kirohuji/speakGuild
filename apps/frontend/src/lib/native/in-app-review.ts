import { CapgoInAppReview } from '@capgo/capacitor-in-app-review';
import { isCapacitorMobile } from './platform';

export async function requestInAppReview() {
  if (!isCapacitorMobile()) {
    return { requested: false, reason: 'web' as const };
  }

  await CapgoInAppReview.requestReview();
  return { requested: true as const };
}

export async function getInAppReviewPluginVersion() {
  return CapgoInAppReview.getPluginVersion();
}
