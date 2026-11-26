// Helpers shared by the route files.

// zod's error list, as short "field: problem" strings.
export const problems = (error) => error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);

// Parses the body with a zod schema, or answers 400
export const body = (schema) => (req, res, next) => {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request', detail: problems(parsed.error) });
  req.body = parsed.data;
  return next();
};