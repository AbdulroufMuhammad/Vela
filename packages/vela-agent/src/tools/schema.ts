// The part of JSON Schema the tools use, and a checker for it. The schema goes to the model as is;
// models still send arguments that do not follow it, so every call is checked before it runs.
export interface JsonSchema {
    type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean';
    description?: string;
    enum?: readonly string[];
    properties?: Readonly<Record<string, JsonSchema>>;
    required?: readonly string[];
    additionalProperties?: boolean;
    items?: JsonSchema;
    minItems?: number;
    maxItems?: number;
    minimum?: number;
    maximum?: number;
}

/** What does not fit, one sentence each, naming the place; empty when the value fits. */
export function problems(schema: JsonSchema, value: unknown, at = 'arguments'): string[] {
    const { type } = schema;
    if (type === 'object') {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return [`${at} must be an object`];
        const obj = value as Record<string, unknown>;
        const props = schema.properties ?? {};
        const out: string[] = [];
        for (const key of schema.required ?? []) if (obj[key] === undefined || obj[key] === null) out.push(`${path(at, key)} is required`);
        for (const [key, v] of Object.entries(obj)) {
            // An optional field sent as null reads as left out: models fill unused fields that way.
            if (v === undefined || v === null) continue;
            const sub = Object.prototype.hasOwnProperty.call(props, key) ? props[key] : undefined;
            if (sub) out.push(...problems(sub, v, path(at, key)));
            else if (schema.additionalProperties !== true) out.push(`${path(at, key)} is not a known field (known: ${Object.keys(props).join(', ') || 'none'})`);
        }
        return out;
    }
    if (type === 'array') {
        if (!Array.isArray(value)) return [`${at} must be a list`];
        if (schema.minItems !== undefined && value.length < schema.minItems) return [`${at} needs at least ${schema.minItems}`];
        if (schema.maxItems !== undefined && value.length > schema.maxItems) return [`${at} takes at most ${schema.maxItems}, got ${value.length}`];
        return schema.items ? value.flatMap((v, i) => problems(schema.items!, v, `${at}[${i}]`)) : [];
    }
    if (type === 'string') {
        if (typeof value !== 'string') return [`${at} must be text`];
        return schema.enum && !schema.enum.includes(value) ? [`${at} must be one of: ${schema.enum.join(', ')}`] : [];
    }
    if (type === 'boolean') return typeof value === 'boolean' ? [] : [`${at} must be true or false`];
    if (type === 'number' || type === 'integer') {
        if (typeof value !== 'number' || !Number.isFinite(value)) return [`${at} must be a number`];
        if (type === 'integer' && !Number.isInteger(value)) return [`${at} must be a whole number`];
        if (schema.minimum !== undefined && value < schema.minimum) return [`${at} must be at least ${schema.minimum}`];
        if (schema.maximum !== undefined && value > schema.maximum) return [`${at} must be at most ${schema.maximum}`];
    }
    return [];
}

function path(at: string, key: string): string {
    return at === 'arguments' ? key : `${at}.${key}`;
}
