// Files imported `with { type: "text" }` are bundled as strings (and embedded by `bun build --compile`).
declare module "*.md" {
  const text: string;
  export default text;
}
