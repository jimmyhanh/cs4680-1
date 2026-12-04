import { z } from 'zod';
import rawCatalog from '../catalog/higgsfield-models.json' with { type: 'json' };
import { badRequest } from '../lib/errors.js';

const FieldSchema = z.object({
  type: z.enum(['string', 'integer', 'number', 'boolean']),
  required: z.boolean().optional(),
  enum: z.array(z.union([z.string(), z.number()])).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  maxLength: z.number().int().positive().optional(),
  format: z.literal('https-url').optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

const ModelSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  kind: z.enum(['image', 'video']),
  apiPath: z.string().regex(/^[a-z0-9._-]+(\/[a-z0-9._-]+)+$/),
  sourceUrl: z.string().url(),
  verifiedAt: z.string(),
  costUnit: z.enum(['per_generation', 'per_second']),
  durationField: z.string().optional(),
  fields: z.record(z.string(), FieldSchema),
});

const CatalogSchema = z.object({
  source: z.string().url(),
  verifiedAt: z.string(),
  models: z.array(ModelSchema),
});

export type CatalogModel = z.infer<typeof ModelSchema>;
export type CatalogField = z.infer<typeof FieldSchema>;

export const CATALOG = CatalogSchema.parse(rawCatalog);

export function getModel(id: string): CatalogModel {
  const model = CATALOG.models.find((m) => m.id === id);
  if (!model) throw badRequest('unknown_model', `Model "${id}" is not in the verified Higgsfield catalog`);
  return model;
}

/**
 * Validates request parameters against the verified schema. Unknown fields are rejected,
 * documented defaults are applied so the stored body is exactly what is sent (idempotency
 * requires an identical body on any resubmission).
 */
export function buildRequestBody(model: CatalogModel, params: Record<string, unknown>): Record<string, unknown> {
  const problems: string[] = [];
  for (const key of Object.keys(params)) {
    if (!(key in model.fields)) problems.push(`${key}: not a documented field of ${model.id}`);
  }
  const body: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(model.fields)) {
    let value = params[name];
    if (value === undefined || value === null || value === '') {
      if (field.required) problems.push(`${name}: required`);
      else if (field.default !== undefined) body[name] = field.default;
      continue;
    }
    switch (field.type) {
      case 'string':
        if (typeof value !== 'string') {
          problems.push(`${name}: must be a string`);
          continue;
        }
        if (field.maxLength && value.length > field.maxLength) problems.push(`${name}: longer than ${field.maxLength} characters`);
        if (field.format === 'https-url' && !/^https:\/\/[^\s]+$/.test(value)) problems.push(`${name}: must be an https URL`);
        break;
      case 'integer':
      case 'number': {
        if (typeof value === 'string' && value.trim() !== '') value = Number(value);
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          problems.push(`${name}: must be a number`);
          continue;
        }
        if (field.type === 'integer' && !Number.isInteger(value)) problems.push(`${name}: must be a whole number`);
        if (field.min !== undefined && value < field.min) problems.push(`${name}: below minimum ${field.min}`);
        if (field.max !== undefined && value > field.max) problems.push(`${name}: above maximum ${field.max}`);
        break;
      }
      case 'boolean':
        if (typeof value !== 'boolean') problems.push(`${name}: must be true or false`);
        break;
    }
    if (field.enum && !field.enum.includes(value as string | number)) problems.push(`${name}: must be one of ${field.enum.join(', ')}`);
    body[name] = value;
  }
  if (problems.length) throw badRequest('invalid_model_parameters', 'Generation parameters do not match the verified model schema', problems);
  return body;
}

/** Units used for cost estimation: seconds of output for per_second models, otherwise outputs. */
export function costUnits(model: CatalogModel, body: Record<string, unknown>): number {
  if (model.costUnit === 'per_second' && model.durationField) {
    const d = body[model.durationField];
    return typeof d === 'number' ? d : 0;
  }
  const batch = body['batch_size'];
  return typeof batch === 'number' ? batch : 1;
}
