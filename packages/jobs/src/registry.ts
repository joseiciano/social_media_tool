import type { z } from "zod";
import { JobUnknownTypeError } from "./errors";

const schemas = new Map<string, z.ZodType>();

export function registerJobSchema(type: string, schema: z.ZodType): void {
	schemas.set(type, schema);
}

export function getJobSchema(type: string): z.ZodType {
	const schema = schemas.get(type);
	if (!schema) throw new JobUnknownTypeError(type);
	return schema;
}
