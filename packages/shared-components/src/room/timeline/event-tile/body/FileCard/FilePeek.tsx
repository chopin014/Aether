import React, { type JSX } from "react";
import ChevronDownIcon from "@vector-im/compound-design-tokens/assets/web/icons/chevron-down";
import ChevronUpIcon from "@vector-im/compound-design-tokens/assets/web/icons/chevron-up";
import classNames from "classnames";

import { useI18n } from "../../../../../core/i18n/i18nContext";
import styles from "./FilePeek.module.css";

/** What a piece of code is, which gives its colour. */
export type FilePeekTone = "keyword" | "name" | "value" | "comment";

/** A piece of a line, in one colour. */
export interface FilePeekToken {
    text: string;
    tone?: FilePeekTone;
}

/** Part of a file's contents: rows of a table, of which the first names the columns, or lines of text or code. */
export type FilePeekContents =
    | { kind: "table"; rows: string[][] }
    | { kind: "text" | "code"; lines: FilePeekToken[][] };

/** What a file starts with, or all of it. */
export interface FilePeekPreview {
    /** Nothing while it is on its way. */
    contents?: FilePeekContents;
    /** Whether there is more of the file than its first lines. */
    hasMore: boolean;
    /** Whether more than the first lines are shown. */
    expanded: boolean;
    /** How many lines are shown, when even the expanded file is not all of it. */
    cutAt?: number;
}

export interface FilePeekProps extends FilePeekPreview {
    /** Shows more of the file, or only its first lines again. */
    onToggle: () => void;
}

// A file's rows, cells, lines and pieces have nothing but their place to tell them apart, and never change places.
/* oxlint-disable react/no-array-index-key */
function Table({ rows: [head, ...body] }: { rows: string[][] }): JSX.Element {
    return (
        <table className={styles.table}>
            <thead>
                <tr>
                    {head?.map((cell, i) => (
                        <th key={i} scope="col">
                            {cell}
                        </th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {body.map((row, i) => (
                    <tr key={i}>
                        {row.map((cell, j) => (
                            <td key={j}>{cell}</td>
                        ))}
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

function Lines({ lines, code }: { lines: FilePeekToken[][]; code: boolean }): JSX.Element {
    // Text is for reading, so it takes the font of the messages around it.
    const Tag = code ? "pre" : "div";
    return (
        <Tag className={classNames(styles.lines, code && styles.code)}>
            {lines.map((line, i) => (
                <React.Fragment key={i}>
                    {i > 0 && "\n"}
                    {line.map(({ text, tone }, j) =>
                        tone ? (
                            <span key={j} data-tone={tone}>
                                {text}
                            </span>
                        ) : (
                            text
                        ),
                    )}
                </React.Fragment>
            ))}
        </Tag>
    );
}

/* oxlint-enable react/no-array-index-key */

/** What a file starts with, under its card's row. */
export function FilePeek({ contents, hasMore, expanded, cutAt, onToggle }: FilePeekProps): JSX.Element {
    const { translate: _t } = useI18n();
    const label = expanded ? _t("timeline|m.file|show_less") : _t("timeline|m.file|show_more");

    return (
        <div
            className={styles.peek}
            data-loading={!contents || undefined}
            data-more={(hasMore && !expanded) || undefined}
            data-expanded={expanded || undefined}
        >
            {contents && (
                <div
                    className={styles.contents}
                    role="group"
                    aria-label={_t("timeline|m.file|contents")}
                    // It scrolls then, which has to work from the keyboard.
                    // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
                    tabIndex={expanded ? 0 : undefined}
                >
                    {contents.kind === "table" ? (
                        <Table rows={contents.rows} />
                    ) : (
                        <Lines lines={contents.lines} code={contents.kind === "code"} />
                    )}
                    {expanded && cutAt !== undefined && (
                        <p className={styles.cut}>{_t("timeline|m.file|cut_at", { count: cutAt })}</p>
                    )}
                </div>
            )}
            {contents && hasMore && (
                <button type="button" className={styles.toggle} onClick={onToggle} aria-expanded={expanded}>
                    {label}
                    {expanded ? <ChevronUpIcon /> : <ChevronDownIcon />}
                </button>
            )}
        </div>
    );
}
