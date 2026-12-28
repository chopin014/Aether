import React, { type JSX, useState } from "react";
import { Blurhash } from "react-blurhash";
import classNames from "classnames";

import styles from "./LinkPreviewsView.module.css";

/** A preview's picture. Its size is always known, so its place is there before it is. */
export interface LinkPreviewPicture {
    /** Where the picture is. Nothing while it is still being decrypted, or when media is hidden. */
    src?: string;
    /** A tiny blurred version, shown until the picture is there. */
    blurhash?: string;
    width: number;
    height: number;
    alt?: string;
}

interface LinkPictureProps {
    picture: LinkPreviewPicture;
    className?: string;
}

/** Shows a preview's picture over its blurred version, without ever changing size. */
export function LinkPicture({ picture, className }: LinkPictureProps): JSX.Element {
    const { src, blurhash, width, height, alt } = picture;
    const [shown, setShown] = useState<string>();
    const [failed, setFailed] = useState<string>();
    const loaded = !!src && shown === src;

    return (
        <span className={classNames(styles.picture, className)} style={{ aspectRatio: `${width} / ${height}` }}>
            {blurhash && !loaded && (
                <Blurhash
                    className={styles.blur}
                    hash={blurhash}
                    width="100%"
                    height="100%"
                    resolutionX={32}
                    resolutionY={32}
                />
            )}
            {src && failed !== src && (
                <img
                    // A picture that is already in memory is there from the first frame, with no fade.
                    ref={(img) => {
                        if (img?.complete && img.naturalWidth > 0) setShown(src);
                    }}
                    className={styles.image}
                    data-loaded={loaded || undefined}
                    src={src}
                    alt={alt ?? ""}
                    draggable={false}
                    onLoad={() => setShown(src)}
                    onError={() => setFailed(src)}
                />
            )}
        </span>
    );
}
