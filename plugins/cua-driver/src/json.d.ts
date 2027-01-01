// TypeScript 6 does not declare JSON source text access.
interface JSON {
  parse(text: string, reviver: (key: string, value: unknown, context: { source?: string }) => unknown): any;
  rawJSON(text: string): unknown;
}
