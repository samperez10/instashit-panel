export class PanelError extends Error {
  constructor(public status: number, public code: string, message: string, public retryable = false, public retryAfter?: number) {
    super(message);
  }
}
export const upstreamMessages: Record<string, string> = {
  api_key_expired: 'The API key for this account has expired. Replace it.',
  api_key_revoked: 'The API key for this account was revoked. Replace it.',
  invalid_api_key: 'The API key is invalid. Check it and try again.',
  insufficient_scope: 'The API key lacks permission. Controlling machines requires machines:write.',
  permission_denied: 'This account is not allowed to perform that operation.',
  invite_required: 'Activate the account on the InstaBox website first.',
  not_found: 'The machine or operation no longer exists, or this account cannot access it.',
  operation_conflict: 'The machine is busy with another operation. Refresh and try again.',
  idempotency_conflict: 'The request ID does not match the earlier operation.',
  quota_exceeded: 'The account quota is exhausted. Check InstaBox for details.',
  no_capacity: 'InstaBox has no capacity right now. Try again shortly.',
  payment_required: 'The InstaBox account has a billing or quota issue to resolve.',
  machine_not_running: 'The machine is not in a state where this operation is allowed.',
  rate_limited: 'InstaBox is rate limiting requests. Try again shortly.',
  desktop_not_running: 'The desktop is not running. Start it first.',
  delete_confirmation_required: 'The delete confirmation did not match the snapshot. Confirm again.',
  name_taken: 'That name is already in use. Choose another.',
  snapshot_not_ready: 'The snapshot is not ready yet. Wait for it to finish saving.',
  live_snapshot_disabled: 'This machine does not support live snapshots. Stop it first, then create one.',
  machine_cooldown: 'The machine is in a platform cooldown and cannot be woken yet.',
};
export function safeUpstreamMessage(code: string): string {
  return upstreamMessages[code] ?? 'InstaBox could not complete the request. Try again later or check the official console.';
}
