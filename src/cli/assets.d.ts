// Files imported `with { type: "text" }` are bundled as strings (and embedded by `bun build --compile`).
declare module "*.md" {
  const text: string;
  export default text;
}

// Files imported `with { type: "file" }` resolve to a path (embedded by `bun build --compile`).
declare module "*.wasm" {
  const path: string;
  export default path;
}
