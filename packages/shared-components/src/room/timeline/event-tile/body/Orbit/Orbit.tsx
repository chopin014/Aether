import React, { type CSSProperties, type JSX, type ReactNode, useId } from "react";
import classNames from "classnames";
import { Avatar, Tooltip } from "@vector-im/compound-web";

import { ORBIT_SIZES, planetShadowPath, ringPath, ringPoint } from "./orbitGeometry";
import styles from "./Orbit.module.css";

/** Someone on the ring. */
export interface OrbitPerson {
    /** Their user ID. */
    id: string;
    name: string;
    avatarUrl?: string;
    /** The colour of their name, as a CSS colour. */
    colour: string;
    /** Whether they seem to be away, which draws them faintly. */
    away?: boolean;
}

/** A coloured part of the ring. */
export interface OrbitPart {
    /** A CSS colour. */
    colour: string;
    /** How much of the ring it takes, from 0 to 1. */
    share: number;
}

export interface OrbitProps {
    size?: keyof typeof ORBIT_SIZES;
    /** The icon in the middle. */
    icon: ReactNode;
    /** What the middle does when clicked; it is a mark rather than a button when not given. */
    onClick?: () => void;
    /** What the middle does, or says. */
    label?: string;
    /** Whether the middle is subdued, as nothing more is asked of the person looking. */
    ghost?: boolean;
    warning?: boolean;
    /** The people the files are with; the first few are shown. */
    people: OrbitPerson[];
    /** Says who all of them are, for assistive technology; the ring only shows them. */
    peopleLabel?: string;
    /** Whether the files come from here to those people, which puts the first of them where the ring starts. */
    outgoing?: boolean;
    /** The coloured parts of the ring, from its left tip along the front. */
    parts?: OrbitPart[];
    /** The colour of the rest of the ring. */
    ringColour?: string;
    /** Whether the ring is broken, as nobody can be reached. */
    broken?: boolean;
    /** Whether something is going on that has no measure, which sends a spark around the ring. */
    busy?: boolean;
    /** How far along it is, from 0 to 1, for assistive technology. */
    progress?: number;
    /** What the progress is of. */
    progressLabel?: string;
    className?: string;
}

/** Where people sit on the ring: the sharer at its right tip, the next at its left one, the third in front. */
const SEATS = [6, 180, 48];
const OUTGOING_SEATS = [180, 48, 6];

/** The parts of the ring as [colour, where it starts, how long it is], out of 100. */
function placeParts(parts: OrbitPart[] = []): Array<[string, number, number]> {
    let start = 0;
    return parts.map(({ colour, share }) => {
        const length = Math.max(0, Math.min(100 - start, share * 100));
        const placed: [string, number, number] = [colour, start, length];
        start += length;
        return placed;
    });
}

/**
 * The Aether mark as a control for files that come from people: the planet is the button, the people who have the
 * files are on its ring, and the ring fills with their colours as the files arrive from them.
 */
export function Orbit({
    size: sizeName = "small",
    icon,
    onClick,
    label,
    ghost,
    warning,
    people,
    peopleLabel,
    outgoing,
    parts,
    ringColour,
    broken,
    busy,
    progress,
    progressLabel,
    className,
}: OrbitProps): JSX.Element {
    const maskId = useId();
    const size = ORBIT_SIZES[sizeName];
    const ring = ringPath(size);
    const seats = (outgoing ? OUTGOING_SEATS : SEATS).map((angle) => ringPoint(size, angle));
    const seated = people.slice(0, seats.length);
    const percent = progress === undefined ? undefined : Math.floor(Math.max(0, Math.min(1, progress)) * 100);

    const planetClasses = classNames(styles.planet, ghost && styles.ghost, warning && styles.warning);

    return (
        <div className={classNames(styles.orbit, className)} data-size={sizeName}>
            {onClick ? (
                <Tooltip label={label ?? ""}>
                    <button type="button" className={planetClasses} onClick={onClick} aria-label={label}>
                        {icon}
                    </button>
                </Tooltip>
            ) : (
                <span className={planetClasses} aria-hidden>
                    {icon}
                </span>
            )}
            <svg
                className={styles.ring}
                viewBox={`0 0 ${size.width} ${size.height}`}
                width={size.width}
                height={size.height}
                strokeWidth={size.stroke}
                aria-hidden
            >
                <mask id={maskId} maskUnits="userSpaceOnUse" x="-20" y="-20" width="200" height="136">
                    <rect x="-20" y="-20" width="200" height="136" fill="#fff" />
                    <path d={planetShadowPath(size)} fill="#000" />
                    {seated.map((person, index) => (
                        <circle
                            key={person.id}
                            cx={seats[index][0]}
                            cy={seats[index][1]}
                            r={size.person + 2.5}
                            fill="#000"
                        />
                    ))}
                </mask>
                <g mask={`url(#${maskId})`}>
                    <path
                        className={styles.track}
                        d={ring}
                        style={ringColour ? { stroke: ringColour, strokeOpacity: 1 } : undefined}
                        strokeDasharray={broken ? "2 5" : undefined}
                    />
                    {placeParts(parts).map(
                        ([colour, start, length]) =>
                            length > 0 && (
                                <path
                                    key={start}
                                    className={styles.part}
                                    d={ring}
                                    pathLength={100}
                                    stroke={colour}
                                    strokeWidth={size.stroke + 1}
                                    strokeDasharray={`${length} 200`}
                                    strokeDashoffset={-start}
                                />
                            ),
                    )}
                    {busy && (
                        <path
                            className={styles.spark}
                            d={ring}
                            pathLength={100}
                            strokeWidth={size.stroke + 1}
                            strokeDasharray="14 86"
                        />
                    )}
                </g>
            </svg>
            {/* Apart from the ring, which is not there in little room. */}
            {percent !== undefined && (
                <span
                    className={styles.unseen}
                    role="progressbar"
                    aria-label={progressLabel}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent}
                />
            )}
            {peopleLabel && <span className={styles.unseen}>{peopleLabel}</span>}
            {seated.map((person, index) => (
                <span
                    key={person.id}
                    className={styles.person}
                    data-away={person.away || undefined}
                    title={person.name}
                    aria-hidden
                    style={
                        {
                            "left": seats[index][0],
                            "top": seats[index][1],
                            "--person-colour": person.colour,
                        } as CSSProperties
                    }
                >
                    <Avatar id={person.id} name={person.name} src={person.avatarUrl} size={`${size.person * 2}px`} />
                </span>
            ))}
        </div>
    );
}
