import { get } from '@/lib/request'
import type { PortalAppRelease } from './download-links'

export function getLatestAppReleases() {
  return get<{ items: PortalAppRelease[] }>('/app-releases/latest', undefined, {
    failureCooldownMs: 0,
  })
}
