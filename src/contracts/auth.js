/**
 * Request shapes for logins and the admin's tools.
 */

import { z } from 'zod';

export const ROLES = ['manufacturer', 'distributor', 'pharmacy', 'regulator', 'system'];

const Username = z.string().regex(/^[a-z0-9._-]{3,40}$/, 'lowercase letters, digits, . _ - (3 to 40)');
const Password = z.string().min(10, 'at least 10 characters').max(128, 'at most 128 characters');

/** Not format-checked: a wrong format is just a wrong login. */
export const LoginRequest = z.object({
  username: z.string().max(40),
  password: z.string().max(128),
});

export const PasswordChange = z.object({
  current: z.string().max(128),
  next: Password,
});

export const NewBusiness = z.object({
  id: z.string().regex(/^[a-z0-9-]{3,40}$/, 'lowercase letters, digits and - (3 to 40)'),
  name: z.string().trim().min(1).max(120),
  role: z.enum(ROLES),
  msp_id: z.string().regex(/^[A-Za-z0-9]{1,30}MSP$/, 'an MSP ID such as Org2MSP'),
});

export const NewUser = z.object({
  username: Username,
  password: Password,
  business: z.string(),
});

export const UserChange = z.object({
  disabled: z.boolean(),
});