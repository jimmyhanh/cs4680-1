import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';

/**
 * Validates creative bundles against the Creative Director's machine-readable contract
 * (templates/schemas/creative.schema.json, JSON Schema draft 2020-12). The schema file is
 * the single source of truth: it is loaded at runtime rather than re-typed, so the server
 * can never drift from it.
 */
function findSchemaFile(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, 'templates', 'schemas', 'creative.schema.json');
    if (fs.existsSync(candidate)) return candidate;
    dir = path.dirname(dir);
  }
  throw new Error('templates/schemas/creative.schema.json not found; the creative contract is required');
}

export const SCHEMA_PATH = findSchemaFile();
const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8')) as Record<string, unknown>;

const addFormats = (addFormatsModule as unknown as { default?: typeof addFormatsModule }).default ?? addFormatsModule;
const ajv = new Ajv2020({ allErrors: true, strict: false });
(addFormats as unknown as (a: Ajv2020) => void)(ajv);
ajv.addSchema(schema, 'creative');

const validators = new Map<string, ValidateFunction>();
function validator(ref: string): ValidateFunction {
  let v = validators.get(ref);
  if (!v) {
    const fn = ajv.getSchema(ref);
    if (!fn) throw new Error(`Schema reference ${ref} missing`);
    v = fn;
    validators.set(ref, v);
  }
  return v;
}

const format = (errors: ErrorObject[] | null | undefined, prefix = ''): string[] =>
  (errors ?? []).map((e) => `schema: ${prefix}${e.instancePath || '/'}: ${e.message ?? 'invalid'}${e.params && 'additionalProperty' in e.params ? ` (${String(e.params['additionalProperty'])})` : ''}`);

export function bundleSchemaErrors(bundle: unknown): string[] {
  const v = validator('creative');
  return v(bundle) ? [] : format(v.errors);
}

export type DefName =
  | 'character'
  | 'costume'
  | 'voice'
  | 'prop'
  | 'environment'
  | 'scene'
  | 'shot'
  | 'writtenBoard'
  | 'storyboardFrame'
  | 'referenceRequest'
  | 'brief'
  | 'review'
  | 'finding'
  | 'promptPackage';

export function defSchemaErrors(def: DefName, value: unknown, prefix = ''): string[] {
  const v = validator(`creative#/$defs/${def}`);
  return v(value) ? [] : format(v.errors, prefix);
}

export function idPattern(def: string): RegExp {
  const defs = schema['$defs'] as Record<string, { pattern?: string }>;
  const p = defs[def]?.pattern;
  if (!p) throw new Error(`No id pattern for ${def}`);
  return new RegExp(p);
}
