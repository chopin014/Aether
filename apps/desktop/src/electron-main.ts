/*
Copyright 2018-2025 New Vector Ltd.
Copyright 2017-2019 Michael Telatynski <7t3chguy@gmail.com>
Copyright 2016 Aviral Dasgupta
Copyright 2016 OpenMarket Ltd

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// Squirrel on windows starts the app with various flags as hooks to tell us when we've been installed/uninstalled etc.
import "./squirrelhooks.js";
import { setupDesktopAudio, selectRequestedDesktopAudio, selectPortalDesktopAudio } from "./desktop-audio.js";
import { setupActivities } from "./activities/setupActivities.js";
import { setupRemotePlayClipboard } from "./remote-play-clipboard.js";
import { setupRemotePlayPads } from "./remote-play-pads.js";
import {
    configureMediaAcceleration,
    mediaLaunchEnvironment,
    mediaRelaunchCommand,
    mediaRelaunchEnvironment,
    mediaRelaunchStdio,
    type StableMediaDrivers,
} from "./mediaAcceleration.js";
import { installMediaDrivers, mediaDriverDirectory } from "./mediaDrivers.js";
import { configureVideoPlayout } from "./videoPlayout.js";

import {
    app,
    BrowserWindow,
    Menu,
    dialog,
    ipcMain,
    type Input,
    type Event,
    type IpcMainEvent,
    type IpcMainInvokeEvent,
    session,
    protocol,
    desktopCapturer,
} from "electron";
import path from "node:path";
import { homedir } from "node:os";
import { openSync, readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import windowStateKeeper from "electron-window-state";
import { URL, fileURLToPath } from "node:url";

import { appIsShown, whenAppIsShown } from "./ipc.js";
import "./seshat.js";
import "./settings.js";
import "./badge.js";
import "./x509.js";
import * as tray from "./tray.js";
import Store from "./store.js";
import { buildMenuTemplate } from "./vectormenu.js";
import webContentsHandler from "./webcontents-handler.js";
import ProtocolHandler, { APP_LINK_PROTOCOL } from "./protocol.js";
import { _t, AppLocalization } from "./language-helper.js";
import { setDisplayMediaCallback } from "./displayMediaCallback.js";
import { setupMacosTitleBar } from "./macos-titlebar.js";
import { setupMediaAuth } from "./media-auth.js";
import { setupHomeserverFetch } from "./homeserver-fetch.js";
import { warmHomeserverConnection } from "./homeserver-preconnect.js";
import { setupSiteView } from "./site-view.js";
import { setupDirectShare } from "./direct-share.js";
import { handleWindowClose, revealMainWindow } from "./window-close.js";
import { showAtStartup, WindowReveal } from "./window-reveal.js";
import {
    LastScreen,
    type LastScreenForPage,
    type PictureClick,
    type PictureTarget,
    pictureTargets,
} from "./last-screen.js";
import { Launcher, type OpenRequest } from "./launcher.js";
import { type RendererRecovery, setupRendererRecovery } from "./renderer-recovery.js";
import { getBuildConfig } from "./build-config.js";
import { getAsarPath } from "./asar.js";
import { getIconPath } from "./icon.js";
import {
    getXdgDataHome,
    registerAppImageDesktopEntry,
    registerLinuxSignInHandler,
    removeAppImageDesktopEntry,
    updateInstalledCommand,
} from "./appimage-desktop-entry.js";
import { getArgs, isDefaultProfile } from "./args.js";
import { devToolsAllowed } from "./devtools-policy.js";
import { type ConfigOptions, loadConfig } from "./config.js";
import { setupGlobalShortcuts } from "./global-shortcuts/setupGlobalShortcuts.js";
import { PictureButtons } from "./picture-buttons.js";
import { isWindowButton, windowButtonAt } from "./window-buttons.js";
import { getDesktopShellTitleBarColors, getDesktopShellTitleBarOptions } from "./desktop-shell-titlebar.js";
import { setupGracefulQuit } from "./graceful-quit.js";
import { useLauncherInShortcuts } from "./windows-shortcuts.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const buildConfig = getBuildConfig();
const protocolHandler = new ProtocolHandler(buildConfig.protocol);
const args = getArgs(protocolHandler);

app.setPath("userData", args.userDataPath);

// Renderer crash auto-recovery for the main window (element-web#32222). Held at module scope so the
// dock `activate` / `second-instance` relaunch handlers can route a crashed renderer through the same
// capped recovery rather than reloading inline (which would re-arm an already-given-up crash loop).
let rendererRecovery: RendererRecovery | undefined;

// Keeps a picture of the window for the next launch. Does nothing until the app is up.
let keepLastScreen = async (onTaken?: () => void): Promise<void> => onTaken?.();

// Configure Electron Sentry and crashReporter using sentry.dsn in config.json if one is present.
async function configureSentry(): Promise<void> {
    const config = await loadConfig(args.localConfigPath);
    const { dsn, environment } = config.sentry || {};
    if (dsn) {
        console.log(`Enabling Sentry with dsn=${dsn} environment=${environment}`);
        // Loading Sentry takes around 400ms, so it is only loaded when crash reporting is configured.
        const Sentry = await import("@sentry/electron/main");
        Sentry.init({
            dsn,
            environment,
            // We don't actually use this IPC, but we do not want Sentry injecting preloads
            ipcMode: Sentry.IPCMode.Classic,
        });
    }
}

global.appQuitting = false;

// The small program that opens the app on Linux and Windows: see launcher.ts.
const launcherFolder = path.join(args.userDataPath, "launcher");
let launcher: Launcher | undefined;
if (process.platform === "linux") launcher = new Launcher(launcherFolder);
if (process.platform === "win32") {
    const program = path.join(process.resourcesPath, "native", "launcher", "aether-launcher.exe");
    launcher = new Launcher(launcherFolder, program);
}

// Clicks on the launcher's cover are for the page, which carries them out once the app is there: see preload.cts.
const coverClicks: PictureClick[] = [];
let sendCoverClick = (click: PictureClick): void => void coverClicks.push(click);

// The window's buttons in the cover's picture are not in the page, so their clicks are for the window.
const pictureWindowButtons = Promise.withResolvers<PictureTarget[]>();
const pictureButtons = new PictureButtons(
    {
        minimize: () => global.mainWindow?.minimize(),
        maximize: () => {
            if (global.mainWindow?.isMaximized()) global.mainWindow.unmaximize();
            else global.mainWindow?.maximize();
        },
        close: () => global.mainWindow?.close(),
    },
    () => launcher?.uncover(),
);
if (launcher) {
    launcher.onClick = (x, y): void => {
        const click = { x, y, at: Date.now() };
        void pictureWindowButtons.promise.then((targets) => {
            const button = windowButtonAt(targets, click);
            if (button) pictureButtons.press(button);
            else sendCoverClick(click);
        });
    };
}

/** How long the window manager may take to bring the window in, which the launcher's cover hides. */
const WINDOW_ANIMATION_MS = 400;

/** Startup only takes this long to get to secret storage's answer when it asks the person something. */
const STORAGE_QUESTION_MS = 1500;

/** The longest that closing the window waits for its picture to be taken. */
const CLOSE_PICTURE_TIMEOUT_MS = 150;

/** How long after the window is ready the app registers itself as the handler for its links. */
const PROTOCOL_REGISTRATION_DELAY_MS = 5000;

/** The same for looking at its shortcuts on Windows. */
const SHORTCUTS_DELAY_MS = 6000;

const exitShortcuts: Array<(input: Input, platform: string) => boolean> = [
    (input, platform): boolean => platform !== "darwin" && input.alt && input.key.toUpperCase() === "F4",
    (input, platform): boolean => platform !== "darwin" && input.control && input.key.toUpperCase() === "Q",
    (input, platform): boolean =>
        platform === "darwin" && input.meta && !input.control && input.key.toUpperCase() === "Q",
];

// Crash reporting must be ready before the first window exists, so the ready handler waits for this.
const sentryConfigured = configureSentry().catch((e) => console.error("Could not configure Sentry", e));

// handle uncaught errors otherwise it displays
// stack traces in popup dialogs, which is terrible (which
// it will do any time the auto update poke fails, and there's
// no other way to catch this error).
// Assuming we generally run from the console when developing,
// this is far preferable.
process.on("uncaughtException", function (error: Error): void {
    console.log("Unhandled exception", error);
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
    console.log("Other instance detected: exiting");
    app.exit();
}

// Register the scheme the app is served from as 'standard'
// which allows things like relative URLs and IndexedDB to
// work.
// Also mark it as secure (ie. accessing resources from this
// protocol and HTTPS won't trigger mixed content warnings).
protocol.registerSchemesAsPrivileged([
    {
        scheme: "vector",
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            // Without this V8 cannot keep compiled code for the app between launches, so every start compiles
            // megabytes of JavaScript again before anything is drawn.
            codeCache: true,
        },
    },
]);

// Turn the sandbox on for *all* windows we might generate. Doing this means we don't
// have to specify a `sandbox: true` to each BrowserWindow.
//
// This also fixes an issue with window.open where if we only specified the sandbox
// on the main window we'd run into cryptic "ipc_renderer be broke" errors. Turns out
// it's trying to jump the sandbox and make some calls into electron, which it can't
// do when half of it is sandboxed. By turning on the sandbox for everything, the new
// window (no matter how temporary it may be) is also sandboxed, allowing for a clean
// transition into the user's browser.
app.enableSandbox();

// We disable media controls here. We do this because calls use audio and video elements and they sometimes capture the media keys. See https://github.com/vector-im/element-web/issues/15704
app.commandLine.appendSwitch("disable-features", "HardwareMediaKeyHandling,MediaSessionService");

const store = Store.initialize(args.storageMode); // must be called before any async actions

/**
 * An AppImage relaunch runs from a new mount, so the media drivers are loaded from a copy outside it. Other installs
 * load them from where they are.
 */
function getStableMediaDrivers(): StableMediaDrivers | undefined {
    if (!app.isPackaged || !process.env.APPIMAGE) return undefined;
    return {
        directory: mediaDriverDirectory(path.join(app.getPath("userData"), "media-drivers"), app.getVersion()),
        install: installMediaDrivers,
    };
}

// Games played on a shared screen need each frame shown as soon as it arrives.
configureVideoPlayout(app.commandLine);

// Disable hardware acceleration if the setting has been set.
if (store.get("disableHardwareAcceleration")) {
    console.log("Disabling hardware acceleration.");
    app.disableHardwareAcceleration();
} else if (
    // app.exit() above does not stop this module from running, so a second launch must not relaunch as well.
    gotLock &&
    configureMediaAcceleration(
        app.commandLine,
        process.platform,
        app.isPackaged ? process.resourcesPath : undefined,
        process.env,
        getStableMediaDrivers(),
    )
) {
    console.log("Relaunching to apply the media acceleration environment.");
    // app.relaunch() does not pass environment changes to the new instance, so start it directly.
    const relaunch = mediaRelaunchCommand(process.argv, process.execPath, process.env.APPIMAGE);
    app.releaseSingleInstanceLock();
    const nullDescriptor = openSync("/dev/null", "r");
    const openDescriptors = readdirSync("/proc/self/fd").map(Number).filter(Number.isInteger);
    spawn(relaunch.execPath, relaunch.args, {
        env: mediaRelaunchEnvironment(process.env, process.env.APPIMAGE ? process.env.APPDIR : undefined),
        detached: true,
        stdio: mediaRelaunchStdio(openDescriptors, nullDescriptor),
    }).unref();
    app.exit();
}

/**
 * Put the launcher in place for the next time.
 * @returns where it is, or nothing if the app has to be started without it.
 */
async function installLauncher(program: string): Promise<string | undefined> {
    // It starts the app without arguments, so with the usual profile.
    if (!launcher || !isDefaultProfile(args.userDataPath)) return undefined;
    try {
        await launcher.install(path.join(process.resourcesPath, "native", "launcher", "aether-launcher"), {
            exec: program,
            args: [],
            env: mediaLaunchEnvironment(app.commandLine),
        });
        return launcher.program;
    } catch (e) {
        console.warn("Could not put the launcher in place", e);
        return undefined;
    }
}

/** Open the window for a launcher, as when the app is started a second time. */
function openForLauncher({ args: launchArgs, workingDirectory }: OpenRequest): boolean {
    const window = global.mainWindow;
    if (!window || global.appQuitting) return false;
    // A sign-in link can be for another profile, which is another app.
    const profile = protocolHandler.getProfileFromDeeplink(launchArgs);
    if (profile && profile !== args.userDataPath) return false;
    // On Wayland, a window that is already there only comes to the front with the permission that the desktop gave the
    // launcher, which Chromium takes from a second instance. On Windows the launcher passes its permission on itself.
    const wayland = process.platform === "linux" && process.env.XDG_SESSION_TYPE !== "x11";
    if (wayland && window.isVisible() && !window.isFocused()) return false;
    app.emit("second-instance", {}, [process.execPath, ...launchArgs], workingDirectory);
    return true;
}

app.on("ready", async () => {
    console.debug("Reached Electron ready state");
    if (gotLock) launcher?.listen(openForLauncher).catch((e) => console.warn("Could not listen to the launcher", e));

    let asarPath: string;
    let config: ConfigOptions;

    try {
        asarPath = await getAsarPath();
        config = await loadConfig(args.localConfigPath);
    } catch (e) {
        console.log("App setup failed: exiting", e);
        process.exit(1);
        // process.exit doesn't cause node to stop running code immediately,
        // so return (we could let the exception propagate but then we end up
        // with node printing all sorts of stuff about unhandled exceptions
        // when we want the actual error to be as obvious as possible).
        return;
    }

    if (args.devtools) {
        try {
            const { installExtension, REACT_DEVELOPER_TOOLS } = await import("electron-devtools-installer");
            installExtension(REACT_DEVELOPER_TOOLS)
                .then((ext) => console.log(`Added Extension: ${ext.name}`))
                .catch((err: unknown) => console.log("An error occurred: ", err));
        } catch (e) {
            console.log(e);
        }
    }

    protocol.registerFileProtocol("vector", (request, callback) => {
        if (request.method !== "GET") {
            callback({ error: -322 }); // METHOD_NOT_SUPPORTED from chromium/src/net/base/net_error_list.h
            return null;
        }

        const parsedUrl = new URL(request.url);
        if (parsedUrl.protocol !== "vector:") {
            callback({ error: -302 }); // UNKNOWN_URL_SCHEME
            return;
        }
        if (parsedUrl.host !== "vector") {
            callback({ error: -105 }); // NAME_NOT_RESOLVED
            return;
        }

        const target = parsedUrl.pathname.split("/");

        // path starts with a '/'
        if (target[0] !== "") {
            callback({ error: -6 }); // FILE_NOT_FOUND
            return;
        }

        if (target[target.length - 1] == "") {
            target[target.length - 1] = "index.html";
        }

        let baseDir: string;
        if (target[1] === "webapp") {
            baseDir = asarPath;
        } else {
            callback({ error: -6 }); // FILE_NOT_FOUND
            return;
        }

        // Normalise the base dir and the target path separately, then make sure
        // the target path isn't trying to back out beyond its root
        baseDir = path.normalize(baseDir);

        const relTarget = path.normalize(path.join(...target.slice(2)));
        if (relTarget.startsWith("..")) {
            callback({ error: -6 }); // FILE_NOT_FOUND
            return;
        }
        const absTarget = path.join(baseDir, relTarget);

        callback({
            path: absTarget,
        });
    });

    // Set up i18n before loading storage as we need translations for dialogs
    global.appLocalization = new AppLocalization({
        languages: app.getPreferredSystemLanguages(),
        components: [
            (): void => tray.initApplicationMenu(),
            (): void => Menu.setApplicationMenu(buildMenuTemplate(devToolsAllowed(args, app.isPackaged))),
        ],
        store,
    });

    // Load the previous window state with fallback to defaults
    const mainWindowState = windowStateKeeper({
        defaultWidth: 1024,
        defaultHeight: 768,
    });

    await sentryConfigured;

    console.debug("Opening main window");
    const preloadScript = path.normalize(`${__dirname}/preload.cjs`);
    global.mainWindow = new BrowserWindow({
        // https://www.electronjs.org/docs/faq#the-font-looks-blurry-what-is-this-and-what-can-i-do
        // Aether's night sky: the first frame of its arrival, and close to its dark theme, so opening the app
        // never flashes white.
        backgroundColor: "#05060c",

        titleBarStyle: process.platform === "darwin" ? "hidden" : "default",
        trafficLightPosition: { x: 12, y: 8 },
        ...getDesktopShellTitleBarOptions(config, process.platform),

        icon: await getIconPath(),
        show: false,
        autoHideMenuBar: store.get("autoHideMenuBar"),

        x: mainWindowState.x,
        y: mainWindowState.y,
        width: mainWindowState.width,
        height: mainWindowState.height,
        webPreferences: {
            preload: preloadScript,
            nodeIntegration: false,
            //sandbox: true, // We enable sandboxing from app.enableSandbox() above
            contextIsolation: true,
            webgl: true,
            // The app's scripts only change with an update, so cache their compiled code from the first launch
            // instead of waiting for V8 to see them run several times.
            v8CacheOptions: "bypassHeatCheck",
            devTools: devToolsAllowed(args, app.isPackaged),
        },
    });
    setupGlobalShortcuts(global.mainWindow, config);

    global.mainWindow.setContentProtection(store.get("enableContentProtection"));

    // Secret storage is made ready while the page loads, which takes far longer. Every secret read and write waits
    // for it (see Store.safeStorageReady), and the window is not shown before it: it may still ask the person
    // something about the keyring, or relaunch the app.
    console.debug("Ensuring storage is ready");
    const storageReady = store.prepareSafeStorage(global.mainWindow.webContents.session);
    // Giving the launcher the key starts a program, which the first screen does not need.
    const lastScreen = new LastScreen(
        path.join(app.getPath("userData"), "last-screen"),
        store,
        (key) =>
            void whenAppIsShown().then(() =>
                launcher?.shareKey(key, store.get("safeStorageBackend") === "gnome_libsecret"),
            ),
        () => getDesktopShellTitleBarColors(config, process.platform),
    );
    void whenAppIsShown().then(() => launcher?.finishForgetting());
    // Whatever it asks must not be under the launcher's cover.
    const storageQuestion = setTimeout(() => launcher?.uncover(), STORAGE_QUESTION_MS);
    void storageReady.finally(() => clearTimeout(storageQuestion)).catch(() => {});
    // Dropped once the page has it or no longer needs it, so that it does not stay in memory after a sign-out.
    let lastPicture: Promise<Buffer | undefined> | undefined = storageReady.then(
        (ready) => (ready && !args.hidden ? lastScreen.read() : undefined),
        () => undefined,
    );
    void lastPicture.then((picture) =>
        pictureWindowButtons.resolve(picture ? pictureTargets(picture).filter(isWindowButton) : []),
    );

    // A downloaded AppImage has no launcher, so without one the browser cannot hand sign-in links back to the app.
    // It must exist before the protocol handler registers it as the default for the app's links.
    // A packaged install such as the .deb ships its own menu entry, which one of an old AppImage would hide.
    const launcherReady = storageReady.then(
        async (ready) => {
            if (!ready || process.platform !== "linux" || !app.isPackaged) return;
            const dataHome = getXdgDataHome(process.env, homedir());
            try {
                const appImagePath = process.env.APPIMAGE;
                // A package's own menu entry starts the app itself, so the person gets one that starts the launcher.
                // Only an installed app does this, not one that runs from elsewhere, such as unpacked.
                const appPath = appImagePath ?? (process.execPath.startsWith("/opt/") ? process.execPath : undefined);
                const launcherPath = appPath && (await installLauncher(appPath));
                if (appImagePath && launcherPath) await updateInstalledCommand(homedir(), launcherPath);
                if (appPath && (appImagePath || launcherPath)) {
                    await registerAppImageDesktopEntry({
                        appPath,
                        launcherPath,
                        iconSource: await getIconPath(),
                        dataHome,
                        desktopName: buildConfig.desktopName,
                        protocols: [buildConfig.protocol, APP_LINK_PROTOCOL],
                    });
                } else if (isDefaultProfile(args.userDataPath)) {
                    // With another profile, the entry there may be the usual profile's one.
                    await removeAppImageDesktopEntry(dataHome, buildConfig.desktopName);
                }
                // Start before the sign-in page loads without blocking startup on desktop settings tools.
                void registerLinuxSignInHandler(buildConfig.protocol, buildConfig.desktopName).catch((error) => {
                    console.warn("Could not register the sign-in handler", error);
                });
            } catch (e) {
                console.error("Could not update the desktop launcher", e);
            }
        },
        () => {},
    );

    if (process.platform === "darwin") {
        setupMacosTitleBar(global.mainWindow);
    }

    // Handle spellchecker
    // For some reason spellCheckerEnabled isn't persisted, so we have to use the store here
    global.mainWindow.webContents.session.setSpellCheckerEnabled(store.get("spellCheckerEnabled", true));

    // The window is first shown with the app's first screen already drawn, such as the chats from the last session,
    // instead of an empty window and then a loading screen. See WindowReveal for when it is shown anyway.
    let pageShown = false;
    let windowShownAt = 0;
    const showWindow = (): void => {
        const mainWindow = global.mainWindow;
        windowShownAt = Date.now();
        const hidden = !!args.hidden || pictureButtons.keepHidden;
        if (mainWindow) showAtStartup(mainWindow, hidden, () => mainWindowState.manage(mainWindow));
        pictureButtons.reach("window");
    };
    const onPageShown = (): void => {
        pageShown = true;
        appIsShown();
        lastPicture = undefined;
        // The page has taken the picture away already, unless it never said it was ready.
        global.mainWindow?.webContents.send("last-screen-over");
        // The page still has to reach the display.
        setTimeout(
            () => {
                launcher?.uncover();
                pictureButtons.reach("page");
            },
            Math.max(100, windowShownAt + WINDOW_ANIMATION_MS - Date.now()),
        );

        // Registering for links waits on the desktop's settings tools, which can be slow on a busy computer: do it
        // once the window is up instead of while it loads.
        void launcherReady.then(() =>
            setTimeout(() => {
                try {
                    protocolHandler.registerAsDefaultClient(args);
                } catch (e) {
                    console.error("Could not register the app's links", e);
                }
            }, PROTOCOL_REGISTRATION_DELAY_MS),
        );

        if (launcher && process.platform === "win32" && app.isPackaged && isDefaultProfile(args.userDataPath)) {
            const { program } = launcher;
            setTimeout(() => useLauncherInShortcuts(program), SHORTCUTS_DELAY_MS);
        }

        // Updates are looked for once the app is up: the updater takes a while to load, and nothing on the first
        // screen needs it.
        void import("./updater.js").then(({ desktopUpdater }) => {
            if (global.mainWindow) desktopUpdater.attachRenderer(global.mainWindow.webContents);
            void desktopUpdater.start(args.update);
        });
    };
    const windowReveal = new WindowReveal(showWindow, onPageShown);
    if (launcher) {
        launcher.onCover = (): void => windowReveal.launcherCovers();
        if (launcher.isCovering) launcher.onCover();
    }
    keepLastScreen = async (onTaken): Promise<void> => {
        if (pageShown && global.mainWindow) await lastScreen.keep(global.mainWindow, onTaken);
        else onTaken?.();
    };
    global.mainWindow.on("blur", () => {
        if (pageShown && global.mainWindow) void lastScreen.keepOccasionally(global.mainWindow);
        // The person went to another window, which the cover would be over as well.
        else launcher?.uncover();
    });
    const mainWebContents = global.mainWindow.webContents;
    const isMainFrame = (event: IpcMainEvent | IpcMainInvokeEvent): boolean =>
        event.sender === mainWebContents && event.senderFrame === mainWebContents.mainFrame;
    const onAppContentShown = (event: IpcMainEvent): void => {
        if (!isMainFrame(event)) return;
        windowReveal.appContentShown();
    };
    ipcMain.on("app-content-shown", onAppContentShown);
    // The first page gets the picture of the last screen, not one loaded later, such as after a crash.
    ipcMain.handle("last-screen", async (event): Promise<LastScreenForPage | undefined> => {
        if (!isMainFrame(event) || pageShown) return undefined;
        // Under the launcher's cover nobody sees the page's own picture, which would only hold the page up.
        const covered = launcher?.isCovering ?? false;
        const reading = lastPicture;
        lastPicture = undefined;
        const picture = await reading;
        if (pageShown) return undefined;
        const targets = picture ? pictureTargets(picture).filter((target) => !isWindowButton(target)) : [];
        sendCoverClick = (click): void => {
            if (!mainWebContents.isDestroyed()) mainWebContents.send("last-screen-clicked", click);
        };
        if (!picture && !covered) return undefined;
        return { picture: covered ? undefined : picture, targets, clicks: coverClicks.splice(0) };
    });
    const onLastScreenDrawn = (event: IpcMainEvent): void => {
        if (isMainFrame(event)) windowReveal.pictureReady();
    };
    ipcMain.on("last-screen-drawn", onLastScreenDrawn);
    global.mainWindow.once("ready-to-show", () => windowReveal.pagePainted());
    // Chromium does not say so for a window that is showing already, such as when someone opened it from the tray.
    global.mainWindow.once("show", () => windowReveal.pagePainted());
    // A page that fails or crashes shows what happened, or the recovered page, without waiting for the app.
    mainWebContents.on("did-fail-load", (_event, errorCode, _description, _url, isMainFrame) => {
        // -3 is ERR_ABORTED: the page went elsewhere, such as an app link opening another of its pages.
        if (isMainFrame && errorCode !== -3) windowReveal.showAnyway();
    });
    mainWebContents.on("render-process-gone", () => windowReveal.showAnyway());

    global.mainWindow.webContents.on("before-input-event", (event: Event, input: Input): void => {
        const exitShortcutPressed =
            input.type === "keyDown" && exitShortcuts.some((shortcutFn) => shortcutFn(input, process.platform));

        // We only care about the exit shortcuts here
        if (!exitShortcutPressed || !global.mainWindow) return;

        // Prevent the default behaviour
        event.preventDefault();

        // Let's ask the user if they really want to exit the app
        const shouldWarnBeforeExit = store.get("warnBeforeExit", true);
        if (shouldWarnBeforeExit) {
            const shouldCancelCloseRequest =
                dialog.showMessageBoxSync(global.mainWindow, {
                    type: "question",
                    buttons: [
                        _t("action|cancel"),
                        _t("action|close_brand", {
                            brand: config.brand,
                        }),
                    ],
                    message: _t("confirm_quit"),
                    defaultId: 1,
                    cancelId: 0,
                }) === 0;
            if (shouldCancelCloseRequest) return;
        }

        // Exit the app
        void Promise.race([keepLastScreen(), sleep(CLOSE_PICTURE_TIMEOUT_MS * 2)]).finally(() => app.exit());
    });

    global.mainWindow.on("closed", () => {
        windowReveal.cancel();
        launcher?.uncover();
        ipcMain.removeListener("app-content-shown", onAppContentShown);
        ipcMain.removeListener("last-screen-drawn", onLastScreenDrawn);
        ipcMain.removeHandler("last-screen");
        global.mainWindow = null;
    });
    global.mainWindow.on("close", (e) => {
        if (global.appQuitting && gracefulQuit.isWaiting()) {
            e.preventDefault();
            return;
        }
        if (!global.appQuitting && rendererRecovery?.isHung()) {
            // Closing a frozen window quits rather than hiding it in the tray: hidden, it would stay frozen, and
            // opening the app again would only show the same frozen window.
            e.preventDefault();
            app.quit();
            return;
        }
        handleWindowClose(e, global.mainWindow, { appQuitting: global.appQuitting, hasTray: tray.hasTray() }, () =>
            Promise.race([
                new Promise<void>((resolve) => void keepLastScreen(resolve)),
                sleep(CLOSE_PICTURE_TIMEOUT_MS),
            ]),
        );
    });

    if (process.platform === "win32") {
        // Handle forward/backward mouse buttons in Windows
        global.mainWindow.on("app-command", (e, cmd) => {
            if (cmd === "browser-backward" && global.mainWindow?.webContents.canGoBack()) {
                global.mainWindow.webContents.goBack();
            } else if (cmd === "browser-forward" && global.mainWindow?.webContents.canGoForward()) {
                global.mainWindow.webContents.goForward();
            }
        });
    }

    webContentsHandler(global.mainWindow.webContents);

    // Auto-recover from an upstream renderer/GPU-process crash (white screen, element-web#32222). This
    // is a MITIGATION of an upstream Electron/Chromium defect, not a root-cause fix — without it a dead
    // renderer stays a permanent blank window the user can only escape by killing the whole app.
    rendererRecovery = setupRendererRecovery(global.mainWindow);

    setupDesktopAudio(global.mainWindow.webContents);
    setupRemotePlayPads(global.mainWindow.webContents);
    setupRemotePlayClipboard(global.mainWindow.webContents);
    const activities = setupActivities(() => global.mainWindow?.webContents);

    session.defaultSession.setDisplayMediaRequestHandler(
        (request, callback) => {
            // "Stream <game>": the game's window was chosen before the share started, so no picker is shown.
            if (activities.answerGoLive(request, callback, selectRequestedDesktopAudio)) return;
            if (process.env.XDG_SESSION_TYPE === "wayland") {
                // On Wayland, calling getSources() opens the xdg-desktop-portal picker.
                // The user can only select a single source there, so Electron will return an array with exactly one entry.
                desktopCapturer
                    .getSources({ types: ["screen", "window"] })
                    .then((sources) => {
                        selectPortalDesktopAudio(sources[0]?.id ?? "");
                        // oxlint-disable-next-line promise/no-callback-in-promise
                        callback(sources[0] ? { video: sources[0] } : null);
                    })
                    .catch((err) => {
                        // If the user cancels the dialog an error occurs "Failed to get sources"
                        console.error("Wayland: failed to get user-selected source:", err);
                        // oxlint-disable-next-line promise/no-callback-in-promise
                        callback(null);
                    });
            } else {
                setDisplayMediaCallback(callback);
                global.mainWindow?.webContents.send("openDesktopCapturerSourcePicker");
            }
        },
        { useSystemPicker: true },
    ); // Use Mac OS 15+ native picker

    setupMediaAuth(global.mainWindow);
    setupHomeserverFetch(store);
    setupSiteView(global.mainWindow);
    setupDirectShare(() => global.mainWindow);

    // The page starts loading only once everything above is in place: a page that loads quickly must not paint
    // before the window listens for it (it would stay hidden), crash before recovery is set up, or call the main
    // process before its handlers exist.
    // do this after we know we are the primary instance of the app
    const hasDeeplink = protocolHandler.initialise(args);
    if (!hasDeeplink) {
        void global.mainWindow.loadURL("vector://vector/webapp/");
    }
    // While the page's process starts, so the connection is open by the time the app sends its first homeserver request.
    warmHomeserverConnection(store, session.defaultSession);

    try {
        if (!(await storageReady)) {
            // The app relaunches.
            windowReveal.cancel();
            return;
        }
    } catch (e) {
        console.error(e);
        windowReveal.cancel();
        app.exit(1);
        return;
    }
    windowReveal.storageIsReady();

    // Create trayIcon icon
    if (store.get("minimizeToTray")) {
        try {
            await tray.create();
        } catch (e) {
            console.error("Could not create the tray icon", e);
        }
    }
    pictureButtons.reach("tray");
});

app.on("window-all-closed", () => {
    app.quit();
});

app.on("activate", () => {
    // If the renderer crashed while the window was hidden (element-web#32222), reload it before showing
    // so the user sees the UI rather than the white screen. Routed through the capped recovery (rather
    // than an inline reload) so a relaunch can't re-arm a crash loop we've already given up on; it is a
    // no-op when the renderer is healthy. A frozen page is replaced with a fresh one.
    if (!rendererRecovery?.recoverIfHung()) rendererRecovery?.recoverIfCrashed();
    global.mainWindow?.show();
});

const gracefulQuit = setupGracefulQuit(
    () => global.mainWindow,
    () => rendererRecovery?.discardIfHung() ?? false,
    () => keepLastScreen(),
);

function beforeQuit(): void {
    global.appQuitting = true;
}

app.on("before-quit", beforeQuit);

app.on("second-instance", (ev, commandLine, workingDirectory) => {
    // If other instance launched with --hidden then skip showing window
    if (commandLine.includes("--hidden")) return;

    // Someone tried to run a second instance, we should focus our window.
    if (global.mainWindow) {
        // If the renderer crashed (element-web#32222), reload before surfacing the window so the user is
        // brought to a working UI rather than a white screen. Routed through the capped recovery so a
        // relaunch can't re-arm a crash loop we've already given up on; a no-op for a healthy window.
        // A frozen page is replaced with a fresh one: opening the app again is the user asking for a working window.
        if (!rendererRecovery?.recoverIfHung()) rendererRecovery?.recoverIfCrashed();
        revealMainWindow(global.mainWindow);
    }
});

// This is required to make notification handlers work
// on Windows 8.1/10/11 (and is a noop on other platforms);
// It must also match the ID found in 'electron-builder'
// in order to get the title and icon to show up correctly.
// Ref: https://stackoverflow.com/a/77314604/3525780
app.setAppUserModelId(buildConfig.appId);
