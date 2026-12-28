import React, { type JSX } from "react";
import classNames from "classnames";

import { fileExtension } from "./fileKind";
import styles from "./FileCard.module.css";

/**
 * A file's name on one line. When it does not fit, the middle goes: the end and the extension are what tell files
 * apart.
 */
export function FileName({ name, className }: { name: string; className?: string }): JSX.Element {
    const characters = Array.from(name);
    // A few characters before the extension stay with it, such as the number of a version.
    const extension = fileExtension(name);
    const tail = extension ? Math.min(extension.length + 4, Math.floor(characters.length / 2)) : 0;
    return (
        <span className={classNames(styles.name, className)} title={name} dir="auto">
            {/* What the direction goes by, so the parts keep their order; also read out, and found by a search, as one name. */}
            <span className={styles.wholeName}>{name}</span>
            <span className={styles.nameStart} data-text={characters.slice(0, characters.length - tail).join("")} />
            {tail > 0 && (
                <span className={styles.nameEnd} data-text={characters.slice(characters.length - tail).join("")} />
            )}
        </span>
    );
}
