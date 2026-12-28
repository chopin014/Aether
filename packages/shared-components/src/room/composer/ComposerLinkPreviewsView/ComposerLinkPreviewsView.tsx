import React, { type JSX } from "react";
import classNames from "classnames";
import { InlineSpinner } from "@vector-im/compound-web";
import CloseIcon from "@vector-im/compound-design-tokens/assets/web/icons/close";

import { type ViewModel, useViewModel } from "../../../core/viewmodel";
import { useI18n } from "../../../core/i18n/i18nContext";
import { type LinkPreviewItem } from "../../timeline/event-tile/body/LinkPreviewsView";
import { LinkRowLayout, LinkThumbnail, LinkTitle } from "../../timeline/event-tile/body/LinkPreviewsView/LinkRow";
import styles from "./ComposerLinkPreviewsView.module.css";

/** A link in the message being written, with the preview that goes with it. */
export interface ComposerLinkPreviewItem extends Pick<
    LinkPreviewItem,
    "url" | "domain" | "title" | "icon" | "picture"
> {
    /** Whether the preview is still being made. */
    loading: boolean;
}

export interface ComposerLinkPreviewsViewSnapshot {
    items: ComposerLinkPreviewItem[];
    /** The text of the message being written. */
    text: string;
    /** Whether a preview was removed. */
    changed: boolean;
}

export interface ComposerLinkPreviewsViewActions {
    /** Sends a link without its preview. */
    remove: (url: string) => void;
}

export type ComposerLinkPreviewsViewModel = ViewModel<
    ComposerLinkPreviewsViewSnapshot,
    ComposerLinkPreviewsViewActions
>;

interface ComposerLinkPreviewsViewProps {
    vm: ComposerLinkPreviewsViewModel;
    className?: string;
}

/** The previews that go with the message being written, above its text. */
export function ComposerLinkPreviewsView({ vm, className }: ComposerLinkPreviewsViewProps): JSX.Element | null {
    const { translate: _t } = useI18n();
    const { items } = useViewModel(vm);
    if (!items.length) return null;
    return (
        <ul className={classNames(styles.previews, className)} aria-label={_t("composer|link_previews|label")}>
            {items.map(({ loading, ...item }) => (
                <li key={item.url}>
                    <LinkRowLayout
                        icon={item.icon}
                        domain={item.domain}
                        title={<LinkTitle item={item} />}
                        status={loading ? _t("composer|link_previews|loading") : item.title && item.domain}
                        end={
                            <span className={styles.end}>
                                {loading && <InlineSpinner size={20} />}
                                {item.picture && <LinkThumbnail picture={item.picture} />}
                                <button
                                    type="button"
                                    className={styles.remove}
                                    aria-label={_t("composer|link_previews|remove")}
                                    title={_t("composer|link_previews|remove")}
                                    onClick={() => vm.remove(item.url)}
                                >
                                    <CloseIcon aria-hidden width="20" height="20" />
                                </button>
                            </span>
                        }
                    />
                </li>
            ))}
        </ul>
    );
}
