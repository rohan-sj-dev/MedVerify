// The unit lifecycle

import type { Batch, Unit, UnitStatus } from './types';

// Which status may follow which
export const NEXT: Record<UnitStatus, UnitStatus[]> = {
  COMMISSIONED: ['IN_TRANSIT'],
  IN_TRANSIT: ['IN_TRANSIT', 'AT_PHARMACY'],
  AT_PHARMACY: ['DISPENSED', 'SUSPENDED'],
  DISPENSED: ['SUSPENDED'],
  SUSPENDED: ['AT_PHARMACY', 'DISPENSED'],
  RECALLED: [],
};

export function canMove(from: UnitStatus, to: UnitStatus): boolean {
  return NEXT[from].includes(to);
}

// What a scan should see.
export function effectiveStatus(unit: Unit, batch: Batch): UnitStatus {
  if (batch.status === 'RECALLED') return 'RECALLED';
  return unit.status;
}