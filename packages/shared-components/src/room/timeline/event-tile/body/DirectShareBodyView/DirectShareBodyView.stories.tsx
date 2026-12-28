import React, { type ReactNode } from "react";
import { fn } from "storybook/test";

import type { Meta, StoryObj } from "@storybook/react-vite";
import {
    DirectShareBodyView,
    type DirectShareBodyViewActions,
    type DirectShareBodyViewSnapshot,
    type DirectSharePerson,
} from "./DirectShareBodyView";
import { useMockedViewModel } from "../../../../../core/viewmodel/useMockedViewModel";
import { withViewDocs } from "../../../../../../.storybook/withViewDocs";

type Props = DirectShareBodyViewSnapshot & DirectShareBodyViewActions;

const WrapperImpl = ({
    download,
    play,
    pause,
    resume,
    cancel,
    retry,
    open,
    showInFolder,
    stopSharing,
    explain,
    videoFailed,
    ...snapshot
}: Props): ReactNode => {
    const vm = useMockedViewModel(snapshot, {
        download,
        play,
        pause,
        resume,
        cancel,
        retry,
        open,
        showInFolder,
        stopSharing,
        explain,
        videoFailed,
    });
    return <DirectShareBodyView vm={vm} />;
};

const Wrapper = withViewDocs(WrapperImpl, DirectShareBodyView);

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;

const person = (name: string, hash: number, presence: DirectSharePerson["presence"] = "online"): DirectSharePerson => ({
    id: `@${name.toLowerCase()}:example.org`,
    name,
    colour: `var(--cpd-color-text-decorative-${hash})`,
    presence,
});
const CAIO = person("Caio", 4);
const ANA = person("Ana", 5);
const BIA = person("Bia", 2);

/** A frame of a video as it comes in a message, 40 pixels wide. */
const POSTER = `data:image/webp;base64,${[
    "UklGRsoAAABXRUJQVlA4IL4AAABwBQCdASooABcAPrVKnkqnJCKhqrgN+OAWiWgAqSPoeqgQUr9sFE+fDK5Q50hzfoz+E5tAAP71",
    "iStr+4FPGNfs9M6nT/E9PFuxAucYvSzngSK88RUXPP7B6PCp3CIds3fpZtyL9r9StHQ/leOP3QmmwV29shEYGd9ezjlR1lw8Zq3N",
    "vZA8JrJZExyorB1FQvFFX9AH9WeORy0iKjEuDOx5VopPnCrCPqD47qhxGVtFWUTUUHIjK7qDWLXAZPwA",
].join("")}`;
const VIDEO = { width: 1280, height: 720, duration: 72, poster: POSTER };
const VIDEO_ARGS = { name: "Volta_de_segunda_720p.mp4", mimetype: "video/mp4", size: 80.8 * MB, video: VIDEO };

const meta = {
    title: "Timeline/Timeline Body/DirectShareBodyView",
    component: Wrapper,
    tags: ["autodocs"],
    args: {
        name: "Projeto_Volta-segunda.zip",
        kind: "file",
        size: 1.24 * GB,
        fileCount: 1,
        mine: false,
        sharerName: "Caio",
        people: [CAIO],
        state: { kind: "ready" },
        download: fn(),
        play: fn(),
        pause: fn(),
        resume: fn(),
        cancel: fn(),
        retry: fn(),
        open: fn(),
        showInFolder: fn(),
        stopSharing: fn(),
        explain: fn(),
        videoFailed: fn(),
    },
} satisfies Meta<Props>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Ready: Story = {};

export const ReadyFromSeveral: Story = { args: { people: [CAIO, ANA, BIA] } };

export const ReadyFolder: Story = {
    args: { name: "Create: Above and Beyond 1.4", kind: "folder", fileCount: 312, people: [CAIO, ANA, BIA] },
};

export const NobodyOnline: Story = { args: { people: [{ ...CAIO, presence: "offline" }] } };

export const PresenceUnknown: Story = { args: { people: [{ ...CAIO, presence: "unknown" }] } };

export const Connecting: Story = { args: { state: { kind: "connecting" } } };

export const Waiting: Story = {
    args: { people: [{ ...CAIO, presence: "offline" }], state: { kind: "waiting" } },
};

export const Unreachable: Story = { args: { state: { kind: "unreachable" } } };

export const Downloading: Story = {
    args: {
        state: {
            kind: "downloading",
            done: 0.41 * GB,
            rate: 12.4 * MB,
            eta: 68,
            from: [{ id: CAIO.id, bytes: 0.41 * GB }],
        },
    },
};

export const DownloadingFromSeveral: Story = {
    args: {
        people: [CAIO, ANA, BIA],
        state: {
            kind: "downloading",
            done: 0.82 * GB,
            rate: 48 * MB,
            eta: 9,
            from: [
                { id: ANA.id, bytes: 0.33 * GB },
                { id: BIA.id, bytes: 0.2 * GB },
                { id: CAIO.id, bytes: 0.29 * GB },
            ],
        },
    },
};

export const Paused: Story = {
    args: { people: [CAIO, ANA, BIA], state: { kind: "paused", done: 0.82 * GB } },
};

export const Checking: Story = { args: { state: { kind: "checking" } } };

export const Complete: Story = { args: { state: { kind: "complete", uploading: 0 } } };

export const CompleteAndSharing: Story = { args: { state: { kind: "complete", uploading: 2 } } };

export const Sharing: Story = {
    args: { mine: true, people: [], state: { kind: "sharing", to: [], rate: 0 } },
};

export const SharingWithPeopleWhoHaveIt: Story = {
    args: { mine: true, people: [ANA, BIA], state: { kind: "sharing", to: [], rate: 0 } },
};

export const SendingToSomeone: Story = {
    args: {
        mine: true,
        people: [],
        state: { kind: "sharing", to: [{ person: ANA, progress: 0.44 }], rate: 31 * MB },
    },
};

export const SendingToSeveral: Story = {
    args: {
        mine: true,
        people: [],
        state: {
            kind: "sharing",
            to: [
                { person: ANA, progress: 0.7 },
                { person: BIA, progress: 0.3 },
            ],
            rate: 8.1 * MB,
        },
    },
};

export const StoppedByThem: Story = { args: { state: { kind: "stopped" } } };

export const ChangedByThem: Story = { args: { state: { kind: "changed" } } };

export const ChangedHere: Story = { args: { mine: true, state: { kind: "changed" } } };

export const NoSpace: Story = {
    args: { state: { kind: "no_space", needed: 1.24 * GB, free: 0.83 * GB } },
};

export const Failed: Story = { args: { state: { kind: "error" } } };

export const WebApp: Story = { args: { state: { kind: "unsupported" } } };

export const Narrow: Story = {
    args: { name: "Projeto_1080x1920_24fps.mp4" },
    decorators: [
        (Story) => (
            <div style={{ width: 306 }}>
                <Story />
            </div>
        ),
    ],
};

export const VideoReady: Story = { args: VIDEO_ARGS };

export const VideoPortrait: Story = {
    args: {
        ...VIDEO_ARGS,
        name: "Volta_de_segunda_B_1080x1920_60fps.mp4",
        video: { ...VIDEO, width: 1080, height: 1920, duration: 24 },
    },
};

export const VideoDownloading: Story = {
    args: {
        ...VIDEO_ARGS,
        people: [CAIO, ANA],
        state: {
            kind: "downloading",
            done: 52 * MB,
            rate: 12.4 * MB,
            eta: 3,
            from: [
                { id: CAIO.id, bytes: 33 * MB },
                { id: ANA.id, bytes: 19 * MB },
            ],
        },
    },
};

export const VideoConnecting: Story = { args: { ...VIDEO_ARGS, state: { kind: "connecting" } } };

export const VideoPaused: Story = { args: { ...VIDEO_ARGS, state: { kind: "paused", done: 40 * MB } } };

export const VideoWaiting: Story = {
    args: { ...VIDEO_ARGS, people: [{ ...CAIO, presence: "offline" }], state: { kind: "waiting" } },
};

export const VideoUnreachable: Story = { args: { ...VIDEO_ARGS, state: { kind: "unreachable" } } };

export const VideoNoSpace: Story = {
    args: { ...VIDEO_ARGS, state: { kind: "no_space", needed: 80.8 * MB, free: 20 * MB } },
};

export const VideoStopped: Story = { args: { ...VIDEO_ARGS, state: { kind: "stopped" } } };

export const VideoWebApp: Story = { args: { ...VIDEO_ARGS, state: { kind: "unsupported" } } };
