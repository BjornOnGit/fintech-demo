export const GATEWAY_STATUSES = ['pending', 'success', 'failed'] as const;

export type GatewayStatus = (typeof GATEWAY_STATUSES)[number];

// A pending transaction may settle either way. A settled one never changes again, so
// success and failed allow nothing, not even themselves, and nothing goes back to pending.
const ALLOWED_TRANSITIONS: Record<GatewayStatus, readonly GatewayStatus[]> = {
  pending: ['success', 'failed'],
  success: [],
  failed: [],
};

export function canTransition(from: GatewayStatus, to: GatewayStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}