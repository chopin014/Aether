import React, { type JSX, type ReactNode } from "react";

import { LinkPicture, type LinkPreviewPicture } from "./LinkPicture";
import styles from "./LinkPreviewsView.module.css";

/** A picture is given the whole width when it is wide enough for it; square and tall ones go at the end of a row. */
export function isWide({ width, height }: LinkPreviewPicture): boolean {
    return width >= 300 && width / height >= 1.3;
}

/** The title, as the link that the whole card stands for. */
export function LinkTitle({ item }: { item: { url: string; domain: string; title?: string } }): JSX.Element {
    return (
        <a className={styles.title} href={item.url} title={item.url} target="_blank" rel="noreferrer noopener">
            {item.title ?? item.domain}
        </a>
    );
}

/** A picture at the end of a row. */
export function LinkThumbnail({ picture }: { picture: LinkPreviewPicture }): JSX.Element {
    return (
        <span className={styles.thumbnail} data-wide={isWide(picture) || undefined}>
            <LinkPicture picture={picture} />
        </span>
    );
}

interface LinkRowLayoutProps {
    /** The site's icon. Without one its initial stands in. */
    icon?: string;
    domain: string;
    title: ReactNode;
    /** What the second line says. */
    status?: string;
    /** What is at the end, such as a picture or a button. */
    end?: ReactNode;
}

/** A link in a single row, always as tall. */
export function LinkRowLayout({ icon, domain, title, status, end }: LinkRowLayoutProps): JSX.Element {
    return (
        <div className={styles.row}>
            <span className={styles.tile} aria-hidden>
                {icon ? <img src={icon} alt="" draggable={false} /> : domain.charAt(0).toUpperCase()}
            </span>
            <div className={styles.titles}>
                {title}
                {status && <div className={styles.status}>{status}</div>}
            </div>
            {end && <span className={styles.end}>{end}</span>}
        </div>
    );
}
