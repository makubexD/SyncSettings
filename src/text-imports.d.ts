/** A bash script imported as text (`with { type: "text" }`): the program
 * carries it and runs it from a temp file (`adapters/script-file.ts`). */
declare module "*.sh" {
  const text: string;
  export default text;
}

/** A starter file imported as text (`adapters/starter.ts`). `.json` needs no
 * declaration: `resolveJsonModule` types it, and `builtInScript` checks that
 * the import gave a string. */
declare module "*.txt" {
  const text: string;
  export default text;
}

declare module "*.yml" {
  const text: string;
  export default text;
}
