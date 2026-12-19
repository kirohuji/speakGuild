let pending = false

/** Shared gate so Today planning can wait without importing the learning store. */
export function isPackProgressRestorePending() {
  return pending
}

export function setPackProgressRestorePending(value: boolean) {
  pending = value
}
