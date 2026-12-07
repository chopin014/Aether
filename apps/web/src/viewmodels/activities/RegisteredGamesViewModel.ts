/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type RegisteredGameRow,
    type RegisteredGamesViewActions,
    type RegisteredGamesViewSnapshot,
} from "@element-hq/web-shared-components";

import { type ActivitySource, OWN_SETTINGS_CHANGED } from "../../activities/presence/ActivitySource";
import { type RegisteredGame } from "../../activities/presence/RegisteredGame";
import { activityImageUrl, platformLabel } from "./activityPresentation";
import { openActivityPrivacySettings } from "./activityContext";

interface Props {
    source: ActivitySource;
    /** Open the activity privacy page. Replaceable in tests. */
    openPrivacySettings?: () => void;
}

function toRow(game: RegisteredGame): RegisteredGameRow {
    return {
        id: game.id,
        name: game.name,
        detectedName: game.detectedName,
        platformLabel: platformLabel(game.platform) ?? game.platform,
        iconUrl: activityImageUrl(game.iconUrl),
        sharing: game.sharing,
        hideFromHistory: game.hideFromHistory,
        addedByUser: game.addedByUser,
        lastPlayedAt: game.lastPlayedAt,
        playing: game.playing,
    };
}

/** The registered games page: the games on this computer and the person's per-game choices. */
export class RegisteredGamesViewModel
    extends BaseViewModel<RegisteredGamesViewSnapshot, Props>
    implements RegisteredGamesViewActions
{
    public constructor(props: Props) {
        super(props, RegisteredGamesViewModel.compute(props.source));
        this.disposables.track(
            props.source.subscribe((changed) => {
                if (changed.includes(OWN_SETTINGS_CHANGED)) {
                    this.snapshot.set(RegisteredGamesViewModel.compute(this.props.source));
                }
            }),
        );
    }

    private static compute(source: ActivitySource): RegisteredGamesViewSnapshot {
        const environment = source.environment();
        const games = [...source.getRegisteredGames()]
            .sort(
                (a, b) =>
                    Number(b.playing) - Number(a.playing) ||
                    (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0) ||
                    a.name.localeCompare(b.name),
            )
            .map(toRow);
        return {
            detection: environment.detection,
            wayland: environment.wayland,
            saveFailed: source.settingsSaveFailed(),
            current: games.find((game) => game.playing),
            games,
            candidates: source.getCandidates().map((candidate) => ({
                pid: candidate.pid,
                name: candidate.name,
                exePath: candidate.exePath,
                platformLabel: platformLabel(candidate.platform) ?? candidate.platform,
            })),
        };
    }

    public setSharing = (id: string, sharing: boolean): void => {
        this.props.source.updateGame(id, { sharing });
    };

    public rename = (id: string, name: string): void => {
        const trimmed = name.trim();
        if (trimmed) this.props.source.updateGame(id, { name: trimmed.slice(0, 128) });
    };

    public setHideFromHistory = (id: string, hideFromHistory: boolean): void => {
        this.props.source.updateGame(id, { hideFromHistory });
    };

    public remove = (id: string): void => {
        this.props.source.removeGame(id);
    };

    public report = (id: string): void => {
        this.props.source.reportDetection(id);
    };

    public addCandidate = (pid: number, name?: string): void => {
        this.props.source.addCandidate(pid, name);
    };

    public openPrivacySettings = (): void => {
        (this.props.openPrivacySettings ?? openActivityPrivacySettings)();
    };
}
