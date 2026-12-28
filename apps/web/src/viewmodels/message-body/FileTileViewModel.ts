import {
    BaseViewModel,
    type FileTileViewModel as FileTileViewModelInterface,
    type FileTileViewSnapshot,
} from "@element-hq/web-shared-components";
import { type MatrixEvent } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { _t } from "../../languageHandler";
import { FileDownloader } from "../../utils/FileDownloader";
import { documentViewerForEvent, openDocumentViewer } from "../../utils/documentViewer";
import { MediaEventHelper } from "../../utils/MediaEventHelper";

export interface FileTileViewModelProps {
    mxEvent: MatrixEvent;
    mediaEventHelper: MediaEventHelper;
    /** Whether files the app knows how to show can be opened in it. */
    documentPreviewsEnabled: boolean;
}

/** The card of a message with a file. */
export class FileTileViewModel
    extends BaseViewModel<FileTileViewSnapshot, FileTileViewModelProps>
    implements FileTileViewModelInterface
{
    private readonly downloader = new FileDownloader();

    public constructor(props: FileTileViewModelProps) {
        // Whoever sent it wrote these, so they may be anything at all.
        const info: Record<string, unknown> | undefined = props.mxEvent.getContent().info;
        const name: unknown = props.mediaEventHelper.fileName;
        super(props, {
            name: typeof name === "string" && name ? name : _t("common|attachment"),
            mimetype: typeof info?.mimetype === "string" ? info.mimetype : undefined,
            size: typeof info?.size === "number" && info.size >= 0 ? info.size : undefined,
            openLabel: FileTileViewModel.openLabel(props.mxEvent, props.documentPreviewsEnabled),
            downloadState: "idle",
        });
    }

    private static openLabel(mxEvent: MatrixEvent, enabled: boolean): string | undefined {
        return enabled ? documentViewerForEvent(mxEvent)?.openLabel() : undefined;
    }

    /** Follows the document previews lab, which can change while the card is on screen. */
    public setDocumentPreviewsEnabled(enabled: boolean): void {
        this.snapshot.merge({ openLabel: FileTileViewModel.openLabel(this.props.mxEvent, enabled) });
    }

    public open = (): void => {
        openDocumentViewer(this.props.mxEvent);
    };

    public download = (): void => {
        void this.save();
    };

    private async save(): Promise<void> {
        const { mxEvent, mediaEventHelper } = this.props;
        const { downloadState, name } = this.snapshot.current;
        if (downloadState === "busy") return;
        this.snapshot.merge({ downloadState: "busy" });
        // A helper keeps the outcome of its one attempt, so trying again takes a new one.
        const helper = downloadState === "failed" ? new MediaEventHelper(mxEvent) : mediaEventHelper;
        try {
            // Decrypted on the way, in encrypted rooms.
            await this.downloader.download({ blob: await helper.sourceBlob.value, name });
            if (!this.isDisposed) this.snapshot.merge({ downloadState: "idle" });
        } catch (error) {
            logger.warn("Could not download a file", error);
            if (!this.isDisposed) this.snapshot.merge({ downloadState: "failed" });
        }
    }
}
