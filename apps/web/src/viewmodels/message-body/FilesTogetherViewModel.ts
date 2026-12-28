import {
    BaseViewModel,
    type FilesTogetherViewModel as FilesTogetherViewModelInterface,
    type FilesTogetherViewSnapshot,
} from "@element-hq/web-shared-components";
import { type MatrixEvent } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { _t } from "../../languageHandler";
import PlatformPeg from "../../PlatformPeg";
import { FileDownloader } from "../../utils/FileDownloader";
import { MediaEventHelper } from "../../utils/MediaEventHelper";

export interface FilesTogetherViewModelProps {
    /** The messages of the files, oldest first. */
    events: readonly MatrixEvent[];
}

/** What the files add up to. Their messages may be missing a size, or have anything at all for one. */
function totalOf(events: readonly MatrixEvent[]): Pick<FilesTogetherViewSnapshot, "count" | "size"> {
    let size: number | undefined = 0;
    for (const event of events) {
        const each: unknown = event.getContent().info?.size;
        size = size !== undefined && typeof each === "number" && each >= 0 ? size + each : undefined;
    }
    return { count: events.length, size };
}

function nameOf(event: MatrixEvent): string {
    const { filename, body } = event.getContent();
    const name: unknown = filename || body;
    return typeof name === "string" && name ? name : _t("common|attachment");
}

/** The line under files sent together, which downloads all of them. */
export class FilesTogetherViewModel
    extends BaseViewModel<FilesTogetherViewSnapshot, FilesTogetherViewModelProps>
    implements FilesTogetherViewModelInterface
{
    private readonly downloader = new FileDownloader();
    private busy = false;
    /** Those that could not be downloaded, which are all that trying again asks for. */
    private missing: MatrixEvent[] = [];

    public constructor(props: FilesTogetherViewModelProps) {
        super(props, totalOf(props.events));
    }

    /** Follows files that join the others. */
    public setEvents(events: readonly MatrixEvent[]): void {
        if (events === this.props.events) return;
        this.props = { events };
        this.missing = this.missing.filter((event) => events.includes(event));
        this.snapshot.merge({ ...totalOf(events), failed: this.missing.length || undefined });
    }

    public downloadAll = (): void => {
        void this.save();
    };

    private async save(): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        const wanted = this.missing.length ? this.missing : this.props.events;
        const missing: MatrixEvent[] = [];
        try {
            const announce = await PlatformPeg.get()?.prepareDownloads();
            if (!announce) return;
            // One at a time, so that only one of them is held in memory. It goes on when the line leaves the screen.
            for (const [i, event] of wanted.entries()) {
                if (!this.isDisposed) {
                    this.snapshot.merge({ downloading: this.props.events.indexOf(event) + 1 || i + 1 });
                }
                try {
                    const blob = await new MediaEventHelper(event).sourceBlob.value;
                    const name = nameOf(event);
                    await announce(name);
                    await this.downloader.download({ blob, name });
                } catch (error) {
                    logger.warn("Could not download one of several files", error);
                    missing.push(event);
                }
            }
            this.missing = missing;
        } finally {
            this.busy = false;
            if (!this.isDisposed) {
                this.snapshot.merge({ downloading: undefined, failed: this.missing.length || undefined });
            }
        }
    }
}
