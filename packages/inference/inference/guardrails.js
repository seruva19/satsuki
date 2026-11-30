/** Domain-neutral request validation. Product policies belong to adapters. */
export function checkPreflight(request) {
  if (typeof request !== 'string' || !request.trim()) {
    return { allowed: false, reason: 'empty', refusalMessage: 'Request must be a non-empty string.' };
  }
  return { allowed: true };
}
