import React, { type JSX, type ReactNode } from "react";
import classNames from "classnames";
import { Tooltip } from "@vector-im/compound-web";

import { FileName } from "./FileName";
import { FileSheet } from "./FileSheet";
import styles from "./FileCard.module.css";

/** What a card's second line says something about: a problem, a thing gone right, or neither. */
export type FileCardTone = "neutral" | "good" | "warning" | "critical";

export interface FileCardLineProps {
    /** What it says. */
    status: ReactNode;
    /** Buttons that read as part of the line under the name; they stay when the line itself is cut short. */
    links?: ReactNode;
    tone?: FileCardTone;
    /** Whether the line changes many times a second, so assistive technology should not read each change out. */
    ticking?: boolean;
}

/** Where a card is among those joined into one, for files sent together. */
export type FileCardPlace = "first" | "middle" | "last";

export interface FileCardProps extends FileCardLineProps {
    /** The file's name, or the folder's. */
    name: string;
    mimetype?: string;
    folder?: boolean;
    /** What is at the end of the card. */
    actions?: ReactNode;
    /** What is under the row, such as the first lines of the file. */
    children?: ReactNode;
    /** Whether there is nothing left to do with it. */
    quiet?: boolean;
    /** Set when it is joined with the cards of the messages around it. */
    place?: FileCardPlace;
    className?: string;
}

/** The line that says how a file is doing, under its name. */
export function FileCardLine({ status, links, tone = "neutral", ticking }: FileCardLineProps): JSX.Element {
    return (
        <div className={styles.status} data-tone={tone} aria-live={ticking ? "off" : "polite"}>
            <span className={styles.statusText}>{status}</span>
            {links}
        </div>
    );
}

/** The frame every file in the timeline shares: its icon, its name, one line about it and what can be done with it. */
export function FileCard({
    name,
    mimetype,
    folder,
    actions,
    children,
    quiet,
    place,
    className,
    ...line
}: FileCardProps): JSX.Element {
    return (
        <div className={classNames(styles.card, className)} data-quiet={quiet || undefined} data-place={place}>
            <div className={styles.row}>
                <FileSheet name={name} mimetype={mimetype} folder={folder} />
                <div className={styles.titles}>
                    <FileName name={name} />
                    <FileCardLine {...line} />
                </div>
                {actions && <div className={styles.actions}>{actions}</div>}
            </div>
            {children}
        </div>
    );
}

/** A button that reads as part of a card's line of text. */
export function FileCardLink({ onClick, children }: { onClick: () => void; children: ReactNode }): JSX.Element {
    return (
        <span className={styles.linkPart}>
            <span aria-hidden>·</span>
            <button type="button" className={styles.link} onClick={onClick}>
                {children}
            </button>
        </span>
    );
}

/** The dot before who has a file, saying whether any of them seem to be around. */
export function FileCardPresence({ online }: { online: boolean }): JSX.Element {
    // The words after it say the same.
    return <span className={styles.presence} data-online={online || undefined} aria-hidden />;
}

/** Words in a card's line about something that went right. */
export function FileCardDone({ children }: { children: ReactNode }): JSX.Element {
    return <span className={styles.done}>{children}</span>;
}

interface FileCardIconButtonProps {
    /** What it does, as its tooltip and accessible name. */
    label: string;
    onClick: () => void;
    /** Whether it has no surface of its own, as when a more important button is beside it. */
    plain?: boolean;
    disabled?: boolean;
    /** Whether what it shows is there, for a button that shows and hides something. */
    expanded?: boolean;
    children: ReactNode;
}

/** A round icon button at the end of a card. */
export function FileCardIconButton({
    label,
    onClick,
    plain,
    disabled,
    expanded,
    children,
}: FileCardIconButtonProps): JSX.Element {
    return (
        <Tooltip label={label}>
            <button
                type="button"
                className={classNames(styles.iconButton, plain && styles.plain)}
                onClick={onClick}
                aria-label={label}
                aria-disabled={disabled || undefined}
                aria-expanded={expanded}
            >
                {children}
            </button>
        </Tooltip>
    );
}

/** A button with words at the end of a card. */
export function FileCardButton({ onClick, children }: { onClick: () => void; children: ReactNode }): JSX.Element {
    return (
        <button type="button" className={styles.button} onClick={onClick}>
            {children}
        </button>
    );
}
