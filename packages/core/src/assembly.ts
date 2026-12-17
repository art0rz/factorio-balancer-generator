/** Returns a function that creates independent copies of a module in assembly.generated.ts. */
export function loadAssembly<Exports>(base64: string): () => Exports {
  let module: WebAssembly.Module | null = null;
  return () => {
    module ??= new WebAssembly.Module(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)));
    return new WebAssembly.Instance(module).exports as Exports;
  };
}
