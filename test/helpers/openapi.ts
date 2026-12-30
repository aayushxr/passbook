// Checks what a server answers against openapi.yaml. It knows only the part of OpenAPI and JSON
// Schema that the file uses, and refuses a file that uses more, so nothing goes unchecked.
//
// It is stricter than a client: a field the file does not name is a problem here.

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

type Json = unknown;
type Table = Record<string, Json>;

export interface Schema {
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  enum?: Json[];
  allOf?: Schema[];
  anyOf?: Schema[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
  examples?: Json[];
  description?: string;
}

interface Body {
  content?: { "application/json": { schema: Schema; examples?: Record<string, { value: Json }> } };
}

export interface Operation {
  method: Method;
  route: string;
  parameters: { name: string; in: string; required?: boolean; schema: Schema }[];
  requestBody: Body | null;
  responses: Record<string, Body>;
  /** Whether it needs a token, and the permission to change things. */
  needs: { token: boolean; permission: boolean };
}

const KEYWORDS = new Set([
  ...["$ref", "type", "properties", "required", "items", "enum", "allOf", "anyOf", "minimum"],
  ...["maximum", "minLength", "maxLength", "pattern", "format", "examples", "description"],
]);
const METHODS: Method[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const FORMATS: Record<string, RegExp> = {
  date: /^\d{4}-\d{2}-\d{2}$/,
  "date-time": /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/,
};

const isTable = (value: Json): value is Table =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export class Contract {
  readonly operations: Operation[];
  /** Where each named field is, until an answer had it. */
  private readonly unseen = new Map<Schema, string>();

  constructor(private readonly document: Table) {
    const { paths, security } = document as {
      paths: Record<string, Table>;
      security: Table[];
    };
    this.operations = Object.entries(paths).flatMap(([route, item]) => {
      const shared = (item.parameters ?? []) as Table[];
      const extra = Object.keys(item).filter(
        (key) => key !== "parameters" && !METHODS.some((m) => m.toLowerCase() === key),
      );
      if (extra.length > 0) throw new Error(`${route}: unknown ${extra.join(", ")}`);
      return METHODS.filter((method) => item[method.toLowerCase()]).map((method) => {
        const own = item[method.toLowerCase()] as Table;
        const [scheme] = (own.security ?? security) as { device?: string[] }[];
        return {
          method,
          route,
          parameters: [...shared, ...((own.parameters ?? []) as Table[])].map((parameter) =>
            this.resolve(parameter),
          ) as unknown as Operation["parameters"],
          requestBody: (own.requestBody as Body | undefined) ?? null,
          responses: Object.fromEntries(
            Object.entries(own.responses as Record<string, Table>).map(([status, response]) => [
              status,
              this.resolve(response) as Body,
            ]),
          ),
          needs: {
            token: scheme !== undefined,
            permission: scheme?.device?.includes("may_change") ?? false,
          },
        };
      });
    });
    for (const { method, route, parameters, requestBody, responses } of this.operations) {
      const at = `${method} ${route}`;
      for (const { name, schema } of parameters) this.accept(schema, `${at} ?${name}`);
      const sent = requestBody?.content?.["application/json"];
      if (sent) {
        this.accept(sent.schema, `${at} body`);
        for (const [name, { value }] of Object.entries(sent.examples ?? {})) {
          this.mustFit(sent.schema, value, `${at} example ${name}`);
        }
      }
      for (const [status, { content }] of Object.entries(responses)) {
        if (content) {
          this.accept(content["application/json"].schema, `${at} ${status}`, status === "200");
        }
      }
    }
    const { schemas = {} } = (document.components ?? {}) as { schemas?: Record<string, Schema> };
    for (const [name, schema] of Object.entries(schemas)) this.accept(schema, name);
  }

  /** The operation a request is for, by the path without its query. */
  find(method: string, path: string): Operation | null {
    return (
      this.operations.find(
        (operation) =>
          operation.method === method &&
          new RegExp(`^${operation.route.replace(/\{\w+\}/g, "[^/]+")}$`).test(path),
      ) ?? null
    );
  }

  /** What is wrong with an answer. Empty when it is as the file says. */
  checkAnswer(method: string, path: string, status: number, body: Json): string[] {
    const operation = this.find(method, path);
    if (!operation) return [`${method} ${path} is not in the file`];
    const response = operation.responses[status];
    if (!response) return [`${method} ${operation.route} does not name the status ${status}`];
    const schema = response.content?.["application/json"].schema;
    return schema ? this.check(schema, body, `${method} ${operation.route} ${status}`) : [];
  }

  /** What is wrong with a body that is sent. */
  checkBody(method: string, path: string, body: Json): string[] {
    const operation = this.find(method, path);
    const schema = operation?.requestBody?.content?.["application/json"].schema;
    return schema ? this.check(schema, body, `${method} ${path} body`) : ["it takes no body"];
  }

  /** Fields of a good answer that no answer had so far. */
  neverSeen(): string[] {
    return [...this.unseen.values()];
  }

  check(schema: Schema, value: Json, at: string): string[] {
    if (schema.$ref) return this.check(this.resolve(schema), value, at);
    if (schema.anyOf) {
      const tries = schema.anyOf.map((one) => this.check(one, value, at));
      return tries.some((problems) => problems.length === 0) ? [] : tries.flat();
    }
    const { type, properties, required, ...rest } = this.merged(schema);
    const types = type === undefined ? [] : [type].flat();
    if (!types.some((one) => isType(one, value))) {
      return [`${at} is ${JSON.stringify(value)}, not ${types.join(" or ")}`];
    }
    const problems: string[] = [];
    const wrong = (what: string) => problems.push(`${at} is ${JSON.stringify(value)}, ${what}`);
    if (rest.enum && !rest.enum.includes(value)) wrong("which is not in the list");
    if (typeof value === "number") {
      if (rest.minimum !== undefined && value < rest.minimum) wrong("which is too small");
      if (rest.maximum !== undefined && value > rest.maximum) wrong("which is too large");
    }
    if (typeof value === "string") {
      if (rest.minLength !== undefined && value.length < rest.minLength) wrong("too short");
      if (rest.maxLength !== undefined && value.length > rest.maxLength) wrong("too long");
      if (rest.pattern && !new RegExp(rest.pattern).test(value)) wrong(`not ${rest.pattern}`);
      if (rest.format && !FORMATS[rest.format]?.test(value)) wrong(`not a ${rest.format}`);
    }
    if (Array.isArray(value)) {
      const { items } = rest;
      if (items) problems.push(...value.flatMap((v, i) => this.check(items, v, `${at}[${i}]`)));
    } else if (isTable(value)) {
      for (const name of required ?? []) {
        if (!Object.hasOwn(value, name)) problems.push(`${at}.${name} is missing`);
      }
      for (const [name, field] of Object.entries(value)) {
        const known = properties && Object.hasOwn(properties, name) ? properties[name] : undefined;
        if (!known) {
          problems.push(`${at}.${name} is not in the file`);
          continue;
        }
        this.unseen.delete(known);
        problems.push(...this.check(known, field, `${at}.${name}`));
      }
    }
    return problems;
  }

  /** Every part of an `allOf` as one schema. */
  private merged(schema: Schema): Schema {
    if (!schema.allOf) return schema;
    const parts = schema.allOf.map((part) => this.merged(this.resolve(part)));
    return {
      type: "object",
      properties: Object.assign({}, ...parts.map((part) => part.properties)),
      required: parts.flatMap((part) => part.required ?? []),
    };
  }

  private resolve<T extends { $ref?: unknown }>(value: T): T {
    if (typeof value.$ref !== "string") return value;
    let found: Json = this.document;
    for (const key of value.$ref.replace(/^#\//, "").split("/")) {
      found = isTable(found) ? found[key] : undefined;
    }
    if (!isTable(found)) throw new Error(`${value.$ref} leads nowhere`);
    return this.resolve(found as T);
  }

  /** Refuses a schema this checker would not check in full. */
  private accept(schema: Schema, at: string, answered = false): void {
    if (!schema) throw new Error(`${at} has no schema`);
    for (const key of Object.keys(schema)) {
      if (!KEYWORDS.has(key)) throw new Error(`${at} uses ${key}, which is not checked`);
    }
    if (schema.format && !FORMATS[schema.format]) throw new Error(`${at}: ${schema.format}`);
    if (schema.$ref) {
      this.accept(this.resolve(schema), at, answered);
      return;
    }
    const parts = [...(schema.allOf ?? []), ...(schema.anyOf ?? [])];
    if (parts.length === 0 && schema.type === undefined) throw new Error(`${at} has no type`);
    for (const part of parts) this.accept(part, at, answered);
    if (schema.items) this.accept(schema.items, `${at}[]`, answered);
    const { properties = {} } = this.merged(schema);
    for (const name of schema.required ?? []) {
      if (!Object.hasOwn(properties, name)) throw new Error(`${at}.${name} is required, not named`);
    }
    for (const [name, field] of Object.entries(schema.properties ?? {})) {
      if (answered) this.unseen.set(field, `${at}.${name}`);
      this.accept(field, `${at}.${name}`, answered);
    }
    for (const example of schema.examples ?? []) this.mustFit(schema, example, `${at} example`);
  }

  private mustFit(schema: Schema, value: Json, at: string): void {
    const before = new Map(this.unseen);
    const problems = this.check(schema, value, at);
    for (const [field, where] of before) this.unseen.set(field, where);
    if (problems.length > 0) throw new Error(problems.join("\n"));
  }
}

function isType(type: string, value: Json): boolean {
  switch (type) {
    case "null":
      return value === null;
    case "integer":
      return Number.isSafeInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return isTable(value);
    case "string":
    case "boolean":
      return typeof value === type;
    default:
      throw new Error(`the type ${type} is not checked`);
  }
}
