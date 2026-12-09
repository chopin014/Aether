/** The game someone may be asked to stream: its name as they may see it, and its process. */
export interface StreamableGame {
    /** The running game's detection key, stable while it runs. */
    key: string;
    name: string;
    pid: number;
}
