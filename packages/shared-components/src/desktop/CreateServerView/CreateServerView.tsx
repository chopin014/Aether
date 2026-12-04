/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, type ReactNode, useId, useRef } from "react";
import { Button, InlineSpinner, RadioInput, Text, TextInput } from "@vector-im/compound-web";
import {
    ChevronRightIcon,
    DownloadIcon,
    ExploreIcon,
    GroupIcon,
    LockIcon,
    PlusIcon,
    PublicIcon,
    TakePhotoSolidIcon,
    UserAddSolidIcon,
    VolumeOnIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import classNames from "classnames";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { _t } from "../../core/i18n/i18n";
import { TextChannelIcon } from "../TextChannelIcon";
import styles from "./CreateServerView.module.css";

/**
 * Which screen of the flow is showing. Importing from Discord goes through `import` (paste a template link),
 * `importPreview` (review what will be created) and `importing` (progress).
 */
export type CreateServerStep = "start" | "audience" | "customise" | "join" | "import" | "importPreview" | "importing";

/** Who the new server is for: friends join by invite, a community is open to anyone with the link. */
export type CreateServerAudience = "friends" | "community";

/** A channel an import will create. */
export interface DiscordImportPreviewChannel {
    /** Tells channels apart, such as the template's id for it. */
    key: string;
    name: string;
    kind: "text" | "voice";
    /** Whether only people invited to it can join it. */
    private: boolean;
    /** Whether only moderators can post in it. */
    readOnly: boolean;
    /** What it was in Discord, when Aether has no channel of that kind, such as "Announcement". */
    convertedFrom?: string;
}

/** A category an import will create, with its channels in order. */
export interface DiscordImportPreviewCategory {
    /** Tells categories apart, such as the template's id for it. */
    key: string;
    /** Its name, or undefined for the channels outside any category, which come first. */
    name?: string;
    channels: DiscordImportPreviewChannel[];
}

/** What an import from Discord will create, shown before it starts. */
export interface DiscordImportPreview {
    categories: DiscordImportPreviewCategory[];
    channelCount: number;
    /** The template's roles, @everyone left out. */
    roleCount: number;
    /** How channels change on the way, one line each. */
    changes: string[];
    /** What is not imported and why, one line each. */
    notImported: string[];
}

/** Everything the server creation and joining flow shows. */
export interface CreateServerViewSnapshot {
    /** The screen that is showing. */
    step: CreateServerStep;
    /** Whether the user may choose a community server, which anyone can join. */
    canChooseAudience: boolean;
    /** Whether the homeserver can list public servers to explore. */
    canExplore: boolean;
    /** Who the server is for. */
    audience: CreateServerAudience;
    /** The server's name. */
    name: string;
    /** A preview of the chosen icon. */
    avatarUrl?: string;
    /** The invite link or address typed on the join screen. */
    joinAddress: string;
    /** The Discord template link typed on the import screen. */
    importLink: string;
    /** What the import will create, once its template is loaded. */
    importPreview?: DiscordImportPreview;
    /** How many of the import's channels are done, while it runs. */
    importDone?: number;
    /** How many channels the import creates. */
    importTotal?: number;
    /** Whether the import stopped part way and can carry on. */
    canRetryImport?: boolean;
    /** Whether the server is being created. */
    busy: boolean;
    /** What creation is doing now. */
    progress?: string;
    /** Why the last attempt failed. */
    error?: string;
}

/** What the flow's controls do. */
export interface CreateServerViewActions {
    /** Go from the first screen to creating a server. */
    startCreate: () => void;
    /** Go from the first screen to joining a server with an invite. */
    startJoin: () => void;
    /** Choose who the server is for and move on to naming it. */
    chooseAudience: (audience: CreateServerAudience) => void;
    /** Return to the previous screen. */
    back: () => void;
    /** Change the server's name. */
    setName: (name: string) => void;
    /** Choose the server's icon. */
    setAvatar: (file: File) => void;
    /** Create the server with a text and a voice channel. */
    create: () => void;
    /** Change the typed invite. */
    setJoinAddress: (address: string) => void;
    /** Open the typed invite and join it. */
    join: () => void;
    /** Browse public servers instead. */
    explore: () => void;
    /** Go from the first screen to importing a server from Discord. */
    startImport: () => void;
    /** Change the typed Discord template link. */
    setImportLink: (link: string) => void;
    /** Load the typed template and show what it will create. */
    loadImport: () => void;
    /** Choose who the imported server is for, without leaving the preview. */
    setAudience: (audience: CreateServerAudience) => void;
    /** Create the server from the template. */
    runImport: () => void;
    /** Carry on with an import that stopped part way. */
    retryImport: () => void;
}

/** The model behind the server creation and joining flow. */
export type CreateServerViewModel = ViewModel<CreateServerViewSnapshot, CreateServerViewActions>;

interface OptionProps {
    icon: ReactNode;
    label: string;
    description?: string;
    onClick: () => void;
}

/** A full-width choice with an icon and a chevron. */
function Option({ icon, label, description, onClick }: OptionProps): JSX.Element {
    return (
        <button type="button" className={styles.option} onClick={onClick}>
            <span className={styles.optionIcon} aria-hidden>
                {icon}
            </span>
            <span className={styles.optionText}>
                <Text as="span" weight="semibold">
                    {label}
                </Text>
                {description && (
                    <Text as="span" size="md" className={styles.secondary}>
                        {description}
                    </Text>
                )}
            </span>
            <ChevronRightIcon className={styles.chevron} aria-hidden />
        </button>
    );
}

function Header({ title, description }: { title: string; description: string }): JSX.Element {
    return (
        <header className={styles.header}>
            <Text as="h2" size="lg" weight="semibold" className={styles.title}>
                {title}
            </Text>
            <Text as="p" className={styles.secondary}>
                {description}
            </Text>
        </header>
    );
}

function Footer({ onBack, children }: { onBack?: () => void; children?: ReactNode }): JSX.Element {
    return (
        <footer className={styles.footer}>
            {onBack ? (
                <Button type="button" kind="tertiary" size="md" onClick={onBack}>
                    {_t("action|back")}
                </Button>
            ) : (
                <span />
            )}
            {children}
        </footer>
    );
}

function ErrorText({ error }: { error?: string }): JSX.Element | null {
    if (!error) return null;
    return (
        <Text as="p" size="md" role="alert" className={styles.error}>
            {error}
        </Text>
    );
}

function Status({ busy, text }: { busy: boolean; text?: string }): JSX.Element {
    return (
        <div role="status" className={styles.progress}>
            {busy && (
                <>
                    <InlineSpinner />
                    {text}
                </>
            )}
        </div>
    );
}

/** A short list under a heading, left out when empty. */
function Notes({ title, items }: { title: string; items: string[] }): JSX.Element | null {
    if (items.length === 0) return null;
    return (
        <section className={styles.notes}>
            <Text as="h3" size="sm" weight="semibold" className={styles.title}>
                {title}
            </Text>
            <ul className={styles.noteList}>
                {items.map((item) => (
                    <Text as="li" size="sm" key={item} className={styles.secondary}>
                        {item}
                    </Text>
                ))}
            </ul>
        </section>
    );
}

/** The categories and channels an import will create, as the channel list will show them. */
function ImportChannels({ categories }: { categories: DiscordImportPreviewCategory[] }): JSX.Element {
    return (
        <div className={styles.channelPreview} aria-label={_t("desktop|create_server|import_channels")} role="group">
            {categories.map((category) => (
                <section key={category.key} className={styles.channelGroup}>
                    {category.name !== undefined && (
                        <Text as="h3" size="xs" weight="semibold" className={styles.channelGroupTitle}>
                            {category.name}
                        </Text>
                    )}
                    <ul className={styles.channelList}>
                        {category.channels.map((channel) => {
                            const Icon = channel.kind === "voice" ? VolumeOnIcon : TextChannelIcon;
                            return (
                                <li key={channel.key} className={styles.channelRow}>
                                    <Icon className={styles.channelIcon} aria-hidden />
                                    <Text as="span" size="md" className={styles.channelName}>
                                        {channel.name}
                                    </Text>
                                    {channel.private && (
                                        <LockIcon
                                            className={styles.channelIcon}
                                            role="img"
                                            aria-label={_t("desktop|create_server|import_private")}
                                        />
                                    )}
                                    {(channel.readOnly || channel.convertedFrom) && (
                                        <Text as="span" size="xs" className={styles.channelNote}>
                                            {[
                                                channel.convertedFrom,
                                                channel.readOnly
                                                    ? _t("desktop|create_server|import_read_only")
                                                    : undefined,
                                            ]
                                                .filter(Boolean)
                                                .join(" · ")}
                                        </Text>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                </section>
            ))}
        </div>
    );
}

/**
 * A Discord-style flow for adding a server: create your own (who it is for, then its name and icon) or join one with
 * an invite. The host supplies the dialog around it.
 */
export function CreateServerView({
    vm,
}: {
    /** The flow's model. */
    vm: CreateServerViewModel;
}): JSX.Element {
    const s = useViewModel(vm);
    const fileInput = useRef<HTMLInputElement>(null);
    const nameId = useId();
    const joinId = useId();
    const importId = useId();
    const audienceId = useId();

    switch (s.step) {
        case "start":
            return (
                <div className={styles.content}>
                    <Header
                        title={_t("desktop|create_server|start_title")}
                        description={_t("desktop|create_server|start_description")}
                    />
                    <Option
                        icon={<PlusIcon />}
                        label={_t("desktop|create_server|create_own")}
                        onClick={vm.startCreate}
                    />
                    <Option
                        icon={<DownloadIcon />}
                        label={_t("desktop|create_server|import_discord")}
                        description={_t("desktop|create_server|import_discord_description")}
                        onClick={vm.startImport}
                    />
                    <div className={styles.joinSection}>
                        <Text as="h3" size="md" weight="semibold" className={styles.title}>
                            {_t("desktop|create_server|have_invite")}
                        </Text>
                        <Button type="button" kind="secondary" onClick={vm.startJoin}>
                            {_t("desktop|create_server|join_server")}
                        </Button>
                        {s.canExplore && (
                            <Button type="button" kind="tertiary" size="md" Icon={ExploreIcon} onClick={vm.explore}>
                                {_t("desktop|create_server|explore")}
                            </Button>
                        )}
                    </div>
                </div>
            );

        case "audience":
            return (
                <div className={styles.content}>
                    <Header
                        title={_t("desktop|create_server|audience_title")}
                        description={_t("desktop|create_server|audience_description")}
                    />
                    <Option
                        icon={<GroupIcon />}
                        label={_t("desktop|create_server|audience_friends")}
                        description={_t("desktop|create_server|audience_friends_description")}
                        onClick={() => vm.chooseAudience("friends")}
                    />
                    <Option
                        icon={<PublicIcon />}
                        label={_t("desktop|create_server|audience_community")}
                        description={_t("desktop|create_server|audience_community_description")}
                        onClick={() => vm.chooseAudience("community")}
                    />
                    <Text as="p" size="md" className={styles.centred}>
                        {_t(
                            "desktop|create_server|audience_skip",
                            {},
                            {
                                skip: (sub) => (
                                    <button
                                        type="button"
                                        className={styles.link}
                                        onClick={() => vm.chooseAudience("friends")}
                                    >
                                        {sub}
                                    </button>
                                ),
                            },
                        )}
                    </Text>
                    <Footer onBack={vm.back} />
                </div>
            );

        case "customise":
            return (
                <form
                    className={styles.content}
                    aria-busy={s.busy}
                    onSubmit={(event) => {
                        event.preventDefault();
                        vm.create();
                    }}
                >
                    <Header
                        title={_t("desktop|create_server|customise_title")}
                        description={_t("desktop|create_server|customise_description")}
                    />
                    <div className={styles.avatarRow}>
                        <button
                            type="button"
                            className={styles.avatar}
                            onClick={() => fileInput.current?.click()}
                            disabled={s.busy}
                            aria-label={_t("desktop|create_server|upload_icon")}
                        >
                            {s.avatarUrl ? (
                                <img src={s.avatarUrl} alt="" className={styles.avatarImage} />
                            ) : (
                                <>
                                    <TakePhotoSolidIcon className={styles.avatarIcon} aria-hidden />
                                    <Text as="span" size="xs" weight="semibold">
                                        {_t("desktop|create_server|upload")}
                                    </Text>
                                </>
                            )}
                            <span className={styles.avatarBadge} aria-hidden>
                                <PlusIcon />
                            </span>
                        </button>
                        <input
                            ref={fileInput}
                            type="file"
                            accept="image/*"
                            hidden
                            data-testid="server-icon-input"
                            onChange={(event) => {
                                const file = event.target.files?.[0];
                                if (file) vm.setAvatar(file);
                                event.target.value = "";
                            }}
                        />
                    </div>
                    <label className={styles.field} htmlFor={nameId}>
                        <Text as="span" size="md" weight="semibold">
                            {_t("desktop|create_server|name_label")}
                            <span className={styles.required} aria-hidden>
                                {" *"}
                            </span>
                        </Text>
                        <TextInput
                            id={nameId}
                            value={s.name}
                            onChange={(event) => vm.setName(event.target.value)}
                            disabled={s.busy}
                            required
                            autoFocus
                            autoComplete="off"
                            maxLength={100}
                        />
                    </label>
                    <Text as="p" size="md" className={styles.secondary}>
                        {_t("desktop|create_server|starter_channels")}
                    </Text>
                    {s.error && (
                        <Text as="p" size="md" role="alert" className={styles.error}>
                            {s.error}
                        </Text>
                    )}
                    <div role="status" className={styles.progress}>
                        {s.busy && (
                            <>
                                <InlineSpinner />
                                {s.progress}
                            </>
                        )}
                    </div>
                    <Footer onBack={s.busy ? undefined : vm.back}>
                        <Button type="submit" kind="primary" disabled={s.busy || !s.name.trim()}>
                            {_t("action|create")}
                        </Button>
                    </Footer>
                </form>
            );

        case "join":
            return (
                <form
                    className={styles.content}
                    onSubmit={(event) => {
                        event.preventDefault();
                        vm.join();
                    }}
                >
                    <Header
                        title={_t("desktop|create_server|join_title")}
                        description={_t("desktop|create_server|join_description")}
                    />
                    <label className={styles.field} htmlFor={joinId}>
                        <Text as="span" size="md" weight="semibold">
                            {_t("desktop|create_server|invite_label")}
                            <span className={styles.required} aria-hidden>
                                {" *"}
                            </span>
                        </Text>
                        <TextInput
                            id={joinId}
                            value={s.joinAddress}
                            onChange={(event) => vm.setJoinAddress(event.target.value)}
                            placeholder="https://matrix.to/#/#aether:matrix.org"
                            required
                            autoFocus
                            autoComplete="off"
                            spellCheck={false}
                        />
                    </label>
                    {s.error && (
                        <Text as="p" size="md" role="alert" className={styles.error}>
                            {s.error}
                        </Text>
                    )}
                    <div className={styles.examples}>
                        <Text as="h3" size="md" weight="semibold" className={styles.title}>
                            {_t("desktop|create_server|invite_examples")}
                        </Text>
                        <Text as="p" size="md" className={styles.secondary}>
                            https://matrix.to/#/#aether:matrix.org
                        </Text>
                        <Text as="p" size="md" className={styles.secondary}>
                            #aether:matrix.org
                        </Text>
                    </div>
                    <Footer onBack={vm.back}>
                        <Button type="submit" kind="primary" Icon={UserAddSolidIcon} disabled={!s.joinAddress.trim()}>
                            {_t("desktop|create_server|join_server")}
                        </Button>
                    </Footer>
                </form>
            );

        case "import":
            return (
                <form
                    className={styles.content}
                    aria-busy={s.busy}
                    onSubmit={(event) => {
                        event.preventDefault();
                        vm.loadImport();
                    }}
                >
                    <Header
                        title={_t("desktop|create_server|import_title")}
                        description={_t("desktop|create_server|import_description")}
                    />
                    <label className={styles.field} htmlFor={importId}>
                        <Text as="span" size="md" weight="semibold">
                            {_t("desktop|create_server|import_link_label")}
                            <span className={styles.required} aria-hidden>
                                {" *"}
                            </span>
                        </Text>
                        <TextInput
                            id={importId}
                            value={s.importLink}
                            onChange={(event) => vm.setImportLink(event.target.value)}
                            placeholder="https://discord.new/…"
                            disabled={s.busy}
                            required
                            autoFocus
                            autoComplete="off"
                            spellCheck={false}
                        />
                    </label>
                    <Text as="p" size="md" className={styles.secondary}>
                        {_t("desktop|create_server|import_link_help")}
                    </Text>
                    <ErrorText error={s.error} />
                    <Status busy={s.busy} text={s.progress} />
                    <Footer onBack={s.busy ? undefined : vm.back}>
                        <Button type="submit" kind="primary" disabled={s.busy || !s.importLink.trim()}>
                            {_t("action|continue")}
                        </Button>
                    </Footer>
                </form>
            );

        case "importPreview": {
            const preview = s.importPreview;
            return (
                <form
                    className={styles.content}
                    onSubmit={(event) => {
                        event.preventDefault();
                        vm.runImport();
                    }}
                >
                    <Header
                        title={_t("desktop|create_server|import_preview_title")}
                        description={_t("desktop|create_server|import_preview_description")}
                    />
                    <label className={styles.field} htmlFor={nameId}>
                        <Text as="span" size="md" weight="semibold">
                            {_t("desktop|create_server|name_label")}
                            <span className={styles.required} aria-hidden>
                                {" *"}
                            </span>
                        </Text>
                        <TextInput
                            id={nameId}
                            value={s.name}
                            onChange={(event) => vm.setName(event.target.value)}
                            required
                            autoComplete="off"
                            maxLength={100}
                        />
                    </label>
                    {s.canChooseAudience && (
                        <div role="radiogroup" aria-labelledby={audienceId} className={styles.field}>
                            <Text as="span" size="md" weight="semibold" id={audienceId}>
                                {_t("desktop|create_server|import_audience")}
                            </Text>
                            {(
                                [
                                    [
                                        "friends",
                                        _t("desktop|create_server|audience_friends"),
                                        _t("desktop|create_server|audience_friends_description"),
                                    ],
                                    [
                                        "community",
                                        _t("desktop|create_server|audience_community"),
                                        _t("desktop|create_server|audience_community_description"),
                                    ],
                                ] as const
                            ).map(([audience, label, description]) => (
                                <label
                                    key={audience}
                                    htmlFor={`${audienceId}-${audience}`}
                                    className={classNames(styles.choice, s.audience === audience && styles.chosen)}
                                >
                                    <RadioInput
                                        id={`${audienceId}-${audience}`}
                                        name={audienceId}
                                        checked={s.audience === audience}
                                        onChange={() => vm.setAudience(audience)}
                                    />
                                    <span className={styles.optionText}>
                                        <Text as="span" size="md" weight="semibold">
                                            {label}
                                        </Text>
                                        <Text as="span" size="sm" className={styles.secondary}>
                                            {description}
                                        </Text>
                                    </span>
                                </label>
                            ))}
                        </div>
                    )}
                    {preview && (
                        <>
                            <Text as="p" size="md" className={styles.secondary}>
                                {_t("desktop|create_server|import_channel_count", { count: preview.channelCount })}
                                {" · "}
                                {_t("desktop|create_server|import_role_count", { count: preview.roleCount })}
                            </Text>
                            <ImportChannels categories={preview.categories} />
                            <Notes title={_t("desktop|create_server|import_changes")} items={preview.changes} />
                            <Notes
                                title={_t("desktop|create_server|import_not_imported")}
                                items={preview.notImported}
                            />
                        </>
                    )}
                    <ErrorText error={s.error} />
                    <Footer onBack={vm.back}>
                        <Button type="submit" kind="primary" Icon={DownloadIcon} disabled={!s.name.trim()}>
                            {_t("desktop|create_server|import_create")}
                        </Button>
                    </Footer>
                </form>
            );
        }

        case "importing":
            return (
                <div className={styles.content} aria-busy={s.busy}>
                    <Header
                        title={_t("desktop|create_server|importing_title")}
                        description={_t("desktop|create_server|importing_description")}
                    />
                    {s.importTotal !== undefined && s.importTotal > 0 && (
                        <progress
                            className={styles.meter}
                            value={s.importDone ?? 0}
                            max={s.importTotal}
                            aria-label={_t("desktop|create_server|importing_title")}
                        />
                    )}
                    <Status busy={s.busy} text={s.progress} />
                    <ErrorText error={s.error} />
                    <Text as="p" size="sm" className={styles.secondary}>
                        {_t("desktop|create_server|importing_pause_note")}
                    </Text>
                    {s.canRetryImport && (
                        <Footer>
                            <Button type="button" kind="primary" onClick={vm.retryImport}>
                                {_t("action|retry")}
                            </Button>
                        </Footer>
                    )}
                </div>
            );
    }
}
