/** A bash script imported as text (`with { type: "text" }`): the program
 * carries it and runs it from a temp file (`adapters/script-file.ts`). */
declare module "*.sh" {
  const text: string;
  export default text;
}
