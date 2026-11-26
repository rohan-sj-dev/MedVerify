// Logins, and the admin's tools for adding businesses and their staff.
//
//   POST  /auth/login             { username, password }  -> { token, expires_at, user }
//   POST  /auth/logout
//   GET   /auth/me
//   POST  /auth/password          { current, next }
//   POST  /admin/businesses       { id, name, role, msp_id }   also creates its Fabric identity
//   POST  /admin/users            { username, password, business }
//   PATCH /admin/users/:username  { disabled }

import express from 'express';

import {
  changePassword, createBusiness, createUser, login, logout, requireRole, requireUser, setDisabled,
} from '../auth.js';
import { LoginRequest, NewBusiness, NewUser, PasswordChange, UserChange } from '../contracts/auth.js';

//zod's error list, as short "field: problem" strings.
const problems = (error) => error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);

//`enroll(id, role, mspId)` gets a business its Fabric identity (network/ca.ts in the real server)
export function authRoutes({ db, enroll }) {
  const router = express.Router();
  const signedIn = requireUser(db);
  const admin = [signedIn, requireRole('admin')];

  //Parses the body with a zod schema, or answers 400
  const body = (schema) => (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'invalid_request', detail: problems(parsed.error) });
    req.body = parsed.data;
    return next();
  };

  //STAFF

  router.post('/auth/login', body(LoginRequest), async (req, res) => {
    res.json(await login(db, req.body.username, req.body.password));
  });

  router.post('/auth/logout', signedIn, async (req, res) => {
    await logout(db, req.token);
    res.status(204).end();
  });

  router.get('/auth/me', signedIn, (req, res) => {
    const { id, msp_id, ...user } = req.user;
    res.json(user);
  });

  router.post('/auth/password', signedIn, body(PasswordChange), async (req, res) => {
    await changePassword(db, req.user, req.body.current, req.body.next, req.token);
    res.status(204).end();
  });

  //ADMIN

  router.post('/admin/businesses', admin, body(NewBusiness), async (req, res) => {
    res.status(201).json(await createBusiness(db, req.body, enroll));
  });

  router.post('/admin/users', admin, body(NewUser), async (req, res) => {
    res.status(201).json(await createUser(db, req.body));
  });

  router.patch('/admin/users/:username', admin, body(UserChange), async (req, res) => {
    res.json(await setDisabled(db, req.params.username, req.body.disabled));
  });

  return router;
}