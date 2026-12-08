/** Load the isolated audio-thread module using the same public-path handling as the recorder worklet. */
export async function loadMicrophoneGateWorklet(context: AudioContext): Promise<void> {
    const { microphoneGateWorkletUrl } = await import("./MicrophoneGateWorklet");
    await context.audioWorklet.addModule(microphoneGateWorkletUrl);
}
