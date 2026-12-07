/** Call data transport; sender identities come from validated MatrixRTC participant mappings. */
export interface SoundboardTransport {
    send(payload: Uint8Array): Promise<void>;
    subscribe(listener: (payload: Uint8Array, sender: string) => void): () => void;
}
