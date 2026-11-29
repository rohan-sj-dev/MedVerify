// Google Gemini, for the web agent (agent.js) and the page reader (reader.js).
//
// Both run on Gemini's free tier: set GEMINI_API_KEY (a key from Google AI
// Studio, https://aistudio.google.com/apikey) and nothing else. The free tier
// has Flash and Flash-Lite models only, with small per-minute and per-day
// limits per project, so:
//   - the models are Flash for the agent and Flash-Lite for reading pages
//     (set WEB_AGENT_MODEL / READER_MODEL for others; AI Studio lists them);
//   - Gemini's own Google Search is not in the free tier, so the agent
//     searches with search.js unless GEMINI_GOOGLE_SEARCH=on;
//   - a request is not retried: a rate-limited scan simply gets no AI answer,
//     and the fixed checks' answer stands.
// On the free tier Google may use what is sent to improve its products. Only
// public web pages and what is printed on a pack are sent, never who scanned it.

import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';

// Tried with a free key on 29 Nov 2026: both answer in a few seconds.
// (gemini-3.8-flash was often overloaded: 503 / 504.)
export const AGENT_MODEL = 'gemini-3.5-flash';
export const READER_MODEL = 'gemini-3.5-flash-lite';

export function geminiFromEnv(env = process.env) {
  if (!env.GEMINI_API_KEY) return null;
  return new GoogleGenAI({ apiKey: env.GEMINI_API_KEY, httpOptions: { retryOptions: { attempts: 1 } } });
}

// A zod schema as the JSON Schema Gemini takes for tool arguments and answers.
export function jsonSchema(schema) {
  const { $schema, ...rest } = z.toJSONSchema(schema);
  return rest;
}

// Why a request failed, in a few words for the log.
export function why(err) {
  const status = err?.status ?? err?.code;
  if (status === 429) return 'the free-tier rate limit was reached';
  return String(err?.message ?? err).slice(0, 160);
}
