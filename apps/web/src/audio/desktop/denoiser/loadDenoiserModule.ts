let compiled: Promise<WebAssembly.Module> | undefined;

/**
 * Fetches and compiles the noise suppression once, for every microphone worklet to instantiate. The file is
 * large, so it is fetched only when microphone preparation, a call or a microphone test needs it. Failures retry.
 */
export function loadDenoiserModule(): Promise<WebAssembly.Module> {
    compiled ??= (async (): Promise<WebAssembly.Module> => {
        const { default: url } = await import("./aether-denoiser.wasm");
        const response = await fetch(url);
        if (!response.ok) throw new Error(`Could not fetch noise suppression: ${response.status}`);
        return WebAssembly.compile(await response.arrayBuffer());
    })();
    compiled.catch(() => {
        compiled = undefined;
    });
    return compiled;
}
