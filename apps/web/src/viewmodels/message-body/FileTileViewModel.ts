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
import { fetchSmallFile } from "../../utils/fetchSmallFile";
import { decodeText, filePeekKind, FilePeekSource, MAX_PEEK_SIZE } from "../../utils/filePeek";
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
    /** What fetches the file. It keeps the outcome of its one attempt, so trying again takes a new one. */
    private helper?: MediaEventHelper;
    private peek?: FilePeekSource;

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
        this.helper = props.mediaEventHelper;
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

    /** Whether it is a small file of text, going by its message. */
    private get canPreview(): boolean {
        const { name, mimetype, size } = this.snapshot.current;
        return !!filePeekKind(name, mimetype) && !!size && size <= MAX_PEEK_SIZE;
    }

    /** Shows how the file starts, if it is a small one of text. Fetches it the first time. */
    public showPreview = async (): Promise<void> => {
        const { name, mimetype, preview } = this.snapshot.current;
        const kind = filePeekKind(name, mimetype);
        if (preview || !kind || !this.canPreview) return;
        this.snapshot.merge({ preview: { hasMore: false, expanded: false } });
        try {
            const data = await fetchSmallFile(this.props.mxEvent, MAX_PEEK_SIZE);
            const text = data && decodeText(data);
            // It can be hidden meanwhile.
            if (this.isDisposed || !this.snapshot.current.preview) return;
            const peek = text === undefined ? undefined : new FilePeekSource(kind, name, text);
            if (!peek || peek.isEmpty) {
                this.hidePreview();
                return;
            }
            this.peek = peek;
            await this.fillPreview(false);
        } catch (error) {
            // The card is still there to download it from.
            logger.warn("Could not show how a file starts", error);
            this.hidePreview();
        }
    };

    /** Leaves only the card's row. */
    public hidePreview = (): void => {
        this.peek = undefined;
        if (!this.isDisposed) this.snapshot.merge({ preview: undefined, lineCount: undefined });
    };

    /** Whether the preview waits to be asked for, for files that share a card with others and stay short in it. */
    public setPreviewOnDemand(onDemand: boolean): void {
        this.snapshot.merge({ previewOnDemand: (onDemand && this.canPreview) || undefined });
    }

    public askForPreview = (): void => {
        if (this.snapshot.current.preview) this.hidePreview();
        else void this.showPreview();
    };

    public togglePreview = (): void => {
        const { preview } = this.snapshot.current;
        if (preview?.contents) void this.fillPreview(!preview.expanded);
    };

    private async fillPreview(expanded: boolean): Promise<void> {
        const peek = this.peek;
        if (!peek) return;
        const contents = await peek.contents(expanded);
        if (this.isDisposed || this.peek !== peek) return;
        this.snapshot.merge({
            lineCount: peek.count,
            preview: { contents, hasMore: peek.hasMore, expanded, cutAt: peek.cutAt },
        });
    }

    /** The file, decrypted on the way in encrypted rooms. */
    private async fetch(): Promise<Blob> {
        this.helper ??= new MediaEventHelper(this.props.mxEvent);
        try {
            return await this.helper.sourceBlob.value;
        } catch (error) {
            this.helper = undefined;
            throw error;
        }
    }

    private async save(): Promise<void> {
        const { downloadState, name } = this.snapshot.current;
        if (downloadState === "busy") return;
        this.snapshot.merge({ downloadState: "busy" });
        try {
            await this.downloader.download({ blob: await this.fetch(), name });
            if (!this.isDisposed) this.snapshot.merge({ downloadState: "idle" });
        } catch (error) {
            logger.warn("Could not download a file", error);
            if (!this.isDisposed) this.snapshot.merge({ downloadState: "failed" });
        }
    }
}
