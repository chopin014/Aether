/** WebAssembly modules that webpack copies as files; the import is the file's URL. */
declare module "*.wasm" {
    const url: string;
    export default url;
}
