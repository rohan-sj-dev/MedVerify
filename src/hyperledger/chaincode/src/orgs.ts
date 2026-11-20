// Roles each organisation may issue, keyed by MSP ID

import type { Role } from './types';

export const ROLES_OF_MSP: Record<string, Role[]> = {
  Org1MSP: ['manufacturer', 'distributor'],
  Org2MSP: ['pharmacy'],
  Org3MSP: ['regulator', 'system'],
};

// Roles that can receive any shipment
export const RECEIVERS: Role[] = ['distributor', 'pharmacy'];