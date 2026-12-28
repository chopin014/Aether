import React, { type JSX } from "react";

import { fileExtension, fileKind, type FileKind } from "./fileKind";
import styles from "./FileSheet.module.css";

/** Lines of a page: where each starts, how long it is, and whether it stands out, as a heading does. */
type Line = [x: number, y: number, width: number, strong?: boolean];

const TEXT: Line[] = [
    [7, 12, 16, true],
    [7, 17, 28],
    [7, 22, 28],
    [7, 27, 19],
];
const CODE: Line[] = [
    [7, 12, 8, true],
    [17, 12, 9],
    [11, 17, 14],
    [11, 22, 8],
    [21, 22, 8, true],
    [7, 27, 6, true],
];
const TABLE: Line[] = [0, 1, 2, 3].flatMap((row) =>
    [0, 1, 2].map((column): Line => [7 + column * 9.6, 13 + row * 5, column === 0 ? 7 : 7.6, row === 0]),
);
/** The heights of a sound's bars, and where the teeth of a zip start. */
const WAVE = [6, 12, 18, 9, 15, 7, 3].map((height, index) => ({ x: 9 + index * 3.6, height }));
const ZIP = [0, 1, 2, 3, 4, 5, 6].map((tooth) => ({ x: tooth % 2 ? 21 : 17.5, y: 4 + tooth * 3.8 }));

function lines(list: Line[]): JSX.Element[] {
    return list.map(([x, y, width, strong]) => (
        <rect key={`${x} ${y}`} x={x} y={y} width={width} height="2.6" rx="1.2" opacity={strong ? 0.95 : 0.45} />
    ));
}

/** What the page shows of its contents. */
function Contents({ kind }: { kind: FileKind }): JSX.Element {
    switch (kind) {
        case "table":
            return <>{lines(TABLE)}</>;
        case "code":
            return <>{lines(CODE)}</>;
        case "archive":
            return (
                <>
                    {ZIP.map(({ x, y }) => (
                        <rect key={y} x={x} y={y} width="3.5" height="2.8" rx=".8" opacity=".85" />
                    ))}
                </>
            );
        case "video":
            return <path d="M16.5 14.6v12.8a1 1 0 0 0 1.5.9l10.4-6.4a1 1 0 0 0 0-1.8L18 13.7a1 1 0 0 0-1.5.9Z" />;
        case "audio":
            return (
                <>
                    {WAVE.map(({ x, height }) => (
                        <rect key={x} x={x} y={20 - height / 2} width="2.2" height={height} rx="1.1" />
                    ))}
                </>
            );
        case "image":
            return (
                <>
                    <circle cx="13.5" cy="15" r="3.2" opacity=".95" />
                    <path d="M7 30v-2.6l6.6-5.6 4.6 3.9 7.6-7.2L35 27v3Z" opacity=".6" />
                </>
            );
        default:
            return <>{lines(TEXT)}</>;
    }
}

interface FileSheetProps {
    /** The file's name, whose extension is written on the page. */
    name: string;
    /** Its MIME type, for names whose extension says nothing. */
    mimetype?: string;
    /** Whether it is a folder rather than a file. */
    folder?: boolean;
}

/** A file's icon: a small page with its real extension and a hint of what is inside. Folders look like folders. */
export function FileSheet({ name, mimetype, folder }: FileSheetProps): JSX.Element {
    if (folder) {
        return (
            <svg className={styles.sheet} viewBox="0 0 42 52" width="42" height="52" aria-hidden>
                <rect className={styles.fold} x="8" y="6" width="26" height="24" rx="3" />
                <rect className={styles.inside} x="5" y="10" width="32" height="24" rx="3" />
                <path
                    className={styles.folder}
                    d="M1 19a4 4 0 0 1 4-4h9.5a4 4 0 0 1 2.9 1.2l1.5 1.6a4 4 0 0 0 2.9 1.2H37a4 4 0 0 1 4 4v19a4 4 0 0 1-4 4H5a4 4 0 0 1-4-4Z"
                />
                <path className={styles.crease} d="M1 27h40" />
            </svg>
        );
    }
    const kind = fileKind(name, mimetype);
    const extension = fileExtension(name);
    return (
        <svg className={styles.sheet} data-kind={kind} viewBox="0 0 42 52" width="42" height="52" aria-hidden>
            <path className={styles.page} d="M0 7a6 6 0 0 1 6-6h24.5L42 12.5V45a6 6 0 0 1-6 6H6a6 6 0 0 1-6-6Z" />
            <path className={styles.fold} d="M30.5 1 42 12.5h-7.5a4 4 0 0 1-4-4Z" />
            <g className={styles.ink}>
                <Contents kind={kind} />
                {/* Longer ones would not fit legibly; the name beside the icon shows them anyway. */}
                {extension.length > 0 && extension.length <= 6 && (
                    <text x="21" y="44.5" textAnchor="middle" fontSize={extension.length > 4 ? 8.2 : 10}>
                        {extension.toUpperCase()}
                    </text>
                )}
            </g>
        </svg>
    );
}
