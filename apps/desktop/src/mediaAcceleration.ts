import type { CommandLine } from "electron";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** VA-API driver name of the bundled NVENC bridge. */
const BRIDGE_DRIVER = "aether_nvenc";

/** Switch added to the relaunched instance so a launcher that drops the environment cannot cause a relaunch loop. */
const RELAUNCH_SWITCH = "aether-media-relaunched";

/**
 * Enable Chromium's hardware media encoders and decoders on Linux and Windows before GPU initialization.
 *
 * @returns Whether the app must relaunch before the GPU process can see the driver environment. Chromium forks the
 * GPU process from a helper that starts before this code runs, so environment changes made here only reach it in a
 * new instance.
 */
export function configureMediaAcceleration(
    commandLine: CommandLine,
    platform: NodeJS.Platform,
    resourcesPath?: string,
    env: NodeJS.ProcessEnv = process.env,
    stableDrivers?: StableMediaDrivers,
): boolean {
    const features = new Set(commandLine.getSwitchValue("enable-features").split(",").filter(Boolean));
    if (platform === "win32") {
        // Chromium keeps these Media Foundation encoder paths behind flags on Windows. WebRTC negotiates H.264
        // Constrained Baseline, so without the first one hardware-capable H.264 shares are encoded in software.
        features.add("PlatformH264CbpEncoding");
        features.add("WebRtcAV1HWEncode");
        commandLine.appendSwitch("enable-features", [...features].join(","));
        return false;
    }
    if (platform !== "linux") return false;
    features.add("AcceleratedVideoEncoder");
    features.add("AcceleratedVideoDecodeLinuxGL");
    const bundledDirectory = resourcesPath
        ? path.join(resourcesPath, "native", "nvenc")
        : path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "native-dist");
    const driverDirectory = stableDrivers?.directory ?? bundledDirectory;
    const driverFile = `${BRIDGE_DRIVER}_drv_video.so`;
    const prepared =
        env.LIBVA_DRIVER_NAME === BRIDGE_DRIVER &&
        env.LIBVA_DRIVERS_PATH === driverDirectory &&
        existsSync(path.join(driverDirectory, driverFile));
    // The bundled driver also routes decoding to NVIDIA's VA-API driver, so it can replace a `nvidia` override.
    // One from another version of the app, such as before an update, is replaced as well.
    const replaceable = !env.LIBVA_DRIVER_NAME || ["nvidia", BRIDGE_DRIVER].includes(env.LIBVA_DRIVER_NAME);
    let relaunch = false;
    if ((prepared || replaceable) && existsSync(path.join(bundledDirectory, driverFile))) {
        // Chromium uses VA-API on Linux. NVIDIA's standard VA-API driver only exposes decoding.
        try {
            const renderNode = readdirSync("/sys/class/drm").find((node) => {
                if (!/^renderD\d+$/.test(node)) return false;
                try {
                    // Nouveau has the same PCI vendor, but cannot load the proprietary NVENC userspace driver.
                    return /^DRIVER=nvidia$/m.test(readFileSync(`/sys/class/drm/${node}/device/uevent`, "utf8"));
                } catch {
                    // A hot-unplugged or virtual render node must not hide other GPUs.
                    return false;
                }
            });
            if (renderNode && (prepared || !commandLine.hasSwitch(RELAUNCH_SWITCH))) {
                if (!prepared) {
                    // Throws when the drivers cannot be copied out of the AppImage: the app then starts without them.
                    if (stableDrivers) stableDrivers.install(bundledDirectory, driverDirectory);
                    env.LIBVA_DRIVER_NAME = BRIDGE_DRIVER;
                    env.LIBVA_DRIVERS_PATH = driverDirectory;
                    env.__NV_PRIME_RENDER_OFFLOAD ??= "1";
                    env.__GLX_VENDOR_LIBRARY_NAME ??= "nvidia";
                    env.__VK_LAYER_NV_optimus ??= "NVIDIA_only";
                    relaunch = true;
                }
                commandLine.appendSwitch("render-node-override", `/dev/dri/${renderNode}`);
                if (!commandLine.getSwitchValue("use-gl")) commandLine.appendSwitch("use-gl", "angle");
                if (!commandLine.getSwitchValue("use-angle")) commandLine.appendSwitch("use-angle", "gl");
                features.add("VaapiOnNvidiaGPUs");
                features.add("VaapiIgnoreDriverChecks");
            }
        } catch {
            // Missing DRM nodes must not prevent startup or the standard VA-API/software fallback.
        }
    }
    commandLine.appendSwitch("enable-features", [...features].join(","));
    return relaunch;
}

/** The variables that {@link configureMediaAcceleration} relaunches the app for. */
const MEDIA_VARIABLES = [
    "LIBVA_DRIVER_NAME",
    "LIBVA_DRIVERS_PATH",
    "__NV_PRIME_RENDER_OFFLOAD",
    "__GLX_VENDOR_LIBRARY_NAME",
    "__VK_LAYER_NV_optimus",
];

/**
 * The media environment this instance runs with, for a launcher that starts the next one with it, so that it need not
 * relaunch. Empty where the bundled driver is not used.
 */
export function mediaLaunchEnvironment(
    commandLine: Pick<CommandLine, "hasSwitch">,
    env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
    // Only set for the graphics card that the driver is for.
    if (env.LIBVA_DRIVER_NAME !== BRIDGE_DRIVER || !commandLine.hasSwitch("render-node-override")) return {};
    return Object.fromEntries(MEDIA_VARIABLES.flatMap((name) => (env[name] ? [[name, env[name]]] : [])));
}

/**
 * A folder outside the AppImage that the media drivers are copied to before relaunching. The relaunched instance runs
 * from a new mount, and the old one goes away with the instance that started it.
 */
export interface StableMediaDrivers {
    /** The folder the drivers are loaded from. */
    directory: string;
    /** Copies the bundled drivers to {@link directory}. */
    install: (source: string, target: string) => void;
}

/**
 * The environment for the relaunched instance. When running from an AppImage, the launcher added paths inside this
 * instance's mount (such as `LD_LIBRARY_PATH` and `XDG_DATA_DIRS`), and that mount goes away once this instance
 * exits. The new instance's launcher adds paths in its own mount, so the old ones are left out: anything the new
 * instance loaded from them would fault when the old mount is removed.
 *
 * @param env - this instance's environment
 * @param mountDirectory - this instance's AppImage mount (`APPDIR`), if it runs from one
 */
export function mediaRelaunchEnvironment(env: NodeJS.ProcessEnv, mountDirectory?: string): NodeJS.ProcessEnv {
    const next: NodeJS.ProcessEnv = { ...env };
    if (!mountDirectory) return next;
    const inMount = (value: string): boolean => value === mountDirectory || value.startsWith(mountDirectory + "/");
    delete next.APPDIR;
    for (const [name, value] of Object.entries(next)) {
        if (value === undefined || !value.includes(mountDirectory)) continue;
        const kept = value.split(":").filter((entry) => entry && !inMount(entry));
        if (kept.length === 0) delete next[name];
        else next[name] = kept.join(":");
    }
    return next;
}

/**
 * The relaunched instance's file descriptors. A spawned process inherits every descriptor not marked close-on-exec,
 * and Chromium leaves files in this instance's AppImage mount open (the ICU data, V8 snapshot and app archive). The
 * new instance would hold the old mount, and its runtime, alive for as long as it runs. Each inherited descriptor is
 * replaced with `/dev/null` instead.
 *
 * @param openDescriptors - the descriptors open in this process
 * @param nullDescriptor - a descriptor open on `/dev/null`
 * @returns the `stdio` option for `spawn`
 */
export function mediaRelaunchStdio(openDescriptors: number[], nullDescriptor: number): Array<"ignore" | number> {
    const stdio: Array<"ignore" | number> = ["ignore", "ignore", "ignore"];
    for (const descriptor of openDescriptors) {
        if (descriptor < 3) continue;
        while (stdio.length < descriptor) stdio.push("ignore");
        stdio[descriptor] = nullDescriptor;
    }
    return stdio;
}

/** Command that restarts this instance with the media driver environment, including from an AppImage. */
export function mediaRelaunchCommand(
    argv: string[],
    execPath: string,
    appImage?: string,
): { execPath: string; args: string[] } {
    const args = [...argv.slice(1), `--${RELAUNCH_SWITCH}`];
    // An AppImage's mounted executable disappears once this instance exits, so restart the image itself.
    return { execPath: appImage ?? execPath, args };
}
