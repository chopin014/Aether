import type { CommandLine } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";

import {
    configureMediaAcceleration,
    mediaLaunchEnvironment,
    mediaRelaunchCommand,
    mediaRelaunchEnvironment,
    mediaRelaunchStdio,
} from "./mediaAcceleration.js";

vi.mock("node:fs", () => ({ existsSync: vi.fn(), readFileSync: vi.fn(), readdirSync: vi.fn() }));

describe("media acceleration", () => {
    beforeEach(() => {
        vi.mocked(existsSync).mockReset().mockReturnValue(false);
        vi.mocked(readdirSync).mockReset();
        vi.mocked(readFileSync).mockReset();
    });

    it("enables VA-API media paths and retains existing Chromium features", () => {
        const commandLine = {
            getSwitchValue: vi.fn(() => "ExistingFeature,AcceleratedVideoEncoder"),
            appendSwitch: vi.fn(),
        };
        configureMediaAcceleration(commandLine as unknown as CommandLine, "linux");
        expect(commandLine.appendSwitch).toHaveBeenCalledWith(
            "enable-features",
            "ExistingFeature,AcceleratedVideoEncoder,AcceleratedVideoDecodeLinuxGL",
        );
    });

    it("enables hardware H.264 Constrained Baseline and AV1 WebRTC encoding on Windows", () => {
        const commandLine = { getSwitchValue: vi.fn(() => "ExistingFeature"), appendSwitch: vi.fn() };
        expect(configureMediaAcceleration(commandLine as unknown as CommandLine, "win32")).toBe(false);
        expect(commandLine.appendSwitch).toHaveBeenCalledTimes(1);
        expect(commandLine.appendSwitch).toHaveBeenCalledWith(
            "enable-features",
            "ExistingFeature,PlatformH264CbpEncoding,WebRtcAV1HWEncode",
        );
        expect(existsSync).not.toHaveBeenCalled();
    });

    it("retains native platform defaults on macOS", () => {
        const commandLine = { getSwitchValue: vi.fn(() => ""), appendSwitch: vi.fn() };
        expect(configureMediaAcceleration(commandLine as unknown as CommandLine, "darwin")).toBe(false);
        expect(commandLine.appendSwitch).not.toHaveBeenCalled();
    });

    it("selects the bundled NVENC bridge on NVIDIA without changing the parent environment", () => {
        vi.mocked(existsSync).mockReturnValue(true);
        vi.mocked(readdirSync).mockReturnValue(["card0", "renderD129"] as never);
        vi.mocked(readFileSync).mockReturnValue("DRIVER=nvidia\nPCI_ID=10DE:2489\n");
        const commandLine = { getSwitchValue: vi.fn(() => ""), appendSwitch: vi.fn(), hasSwitch: vi.fn(() => false) };
        const env: NodeJS.ProcessEnv = {};
        expect(configureMediaAcceleration(commandLine as unknown as CommandLine, "linux", "/app/resources", env)).toBe(
            true,
        );
        expect(env).toEqual({
            LIBVA_DRIVER_NAME: "aether_nvenc",
            LIBVA_DRIVERS_PATH: "/app/resources/native/nvenc",
            __NV_PRIME_RENDER_OFFLOAD: "1",
            __GLX_VENDOR_LIBRARY_NAME: "nvidia",
            __VK_LAYER_NV_optimus: "NVIDIA_only",
        });
        expect(existsSync).toHaveBeenCalledWith("/app/resources/native/nvenc/aether_nvenc_drv_video.so");
        expect(commandLine.appendSwitch).toHaveBeenCalledWith("render-node-override", "/dev/dri/renderD129");
        expect(commandLine.appendSwitch).toHaveBeenCalledWith(
            "enable-features",
            "AcceleratedVideoEncoder,AcceleratedVideoDecodeLinuxGL,VaapiOnNvidiaGPUs,VaapiIgnoreDriverChecks",
        );
    });

    it("skips a vanished node when a second render node uses the NVIDIA driver", () => {
        vi.mocked(existsSync).mockReturnValue(true);
        vi.mocked(readdirSync).mockReturnValue(["renderD128", "renderD129"] as never);
        vi.mocked(readFileSync).mockImplementation((file) => {
            if (String(file) === "/sys/class/drm/renderD129/device/uevent") return "DRIVER=nvidia\n";
            throw new Error("ENOENT");
        });
        const commandLine = { getSwitchValue: vi.fn(() => ""), appendSwitch: vi.fn(), hasSwitch: vi.fn(() => false) };
        expect(configureMediaAcceleration(commandLine as unknown as CommandLine, "linux", "/resources", {})).toBe(true);
        expect(commandLine.appendSwitch).toHaveBeenCalledWith("render-node-override", "/dev/dri/renderD129");
    });

    it("replaces NVIDIA's decode-only VA-API driver override with the bundled bridge", () => {
        vi.mocked(existsSync).mockReturnValue(true);
        vi.mocked(readdirSync).mockReturnValue(["renderD128"] as never);
        vi.mocked(readFileSync).mockReturnValue("DRIVER=nvidia");
        const commandLine = { getSwitchValue: vi.fn(() => ""), appendSwitch: vi.fn(), hasSwitch: vi.fn(() => false) };
        const env: NodeJS.ProcessEnv = { LIBVA_DRIVER_NAME: "nvidia" };
        expect(configureMediaAcceleration(commandLine as unknown as CommandLine, "linux", "/resources", env)).toBe(
            true,
        );
        expect(env).toMatchObject({ LIBVA_DRIVER_NAME: "aether_nvenc", LIBVA_DRIVERS_PATH: "/resources/native/nvenc" });
    });

    it("applies the NVENC switches without relaunching once the environment is prepared", () => {
        vi.mocked(existsSync).mockReturnValue(true);
        vi.mocked(readdirSync).mockReturnValue(["renderD129"] as never);
        vi.mocked(readFileSync).mockReturnValue("DRIVER=nvidia");
        const commandLine = { getSwitchValue: vi.fn(() => ""), appendSwitch: vi.fn(), hasSwitch: vi.fn(() => true) };
        const env: NodeJS.ProcessEnv = {
            LIBVA_DRIVER_NAME: "aether_nvenc",
            LIBVA_DRIVERS_PATH: "/resources/native/nvenc",
        };
        expect(configureMediaAcceleration(commandLine as unknown as CommandLine, "linux", "/resources", env)).toBe(
            false,
        );
        expect(env).toEqual({ LIBVA_DRIVER_NAME: "aether_nvenc", LIBVA_DRIVERS_PATH: "/resources/native/nvenc" });
        expect(commandLine.appendSwitch).toHaveBeenCalledWith("render-node-override", "/dev/dri/renderD129");
        expect(commandLine.appendSwitch).toHaveBeenCalledWith(
            "enable-features",
            "AcceleratedVideoEncoder,AcceleratedVideoDecodeLinuxGL,VaapiOnNvidiaGPUs,VaapiIgnoreDriverChecks",
        );
    });

    it("gives a launcher the environment that it relaunched for", () => {
        const media = {
            LIBVA_DRIVER_NAME: "aether_nvenc",
            LIBVA_DRIVERS_PATH: "/home/u/.config/Aether/media-drivers/1.0.0",
            __NV_PRIME_RENDER_OFFLOAD: "1",
        };
        const commandLine = { hasSwitch: vi.fn((name: string) => name === "render-node-override") };
        expect(mediaLaunchEnvironment(commandLine, { ...media, HOME: "/home/u" })).toEqual(media);
        // Another driver was asked for, or the graphics card that the bundled one is for is gone.
        expect(mediaLaunchEnvironment(commandLine, { ...media, LIBVA_DRIVER_NAME: "iHD" })).toEqual({});
        expect(mediaLaunchEnvironment({ hasSwitch: () => false }, media)).toEqual({});
    });

    it("replaces the bundled driver of another version, which a launcher started it with", () => {
        const current = "/home/u/.config/Aether/media-drivers/2.0.0";
        vi.mocked(existsSync).mockReturnValue(true);
        vi.mocked(readdirSync).mockReturnValue(["renderD129"] as never);
        vi.mocked(readFileSync).mockReturnValue("DRIVER=nvidia");
        const install = vi.fn();
        const commandLine = { getSwitchValue: vi.fn(() => ""), appendSwitch: vi.fn(), hasSwitch: vi.fn(() => false) };
        const env: NodeJS.ProcessEnv = {
            LIBVA_DRIVER_NAME: "aether_nvenc",
            LIBVA_DRIVERS_PATH: "/home/u/.config/Aether/media-drivers/1.0.0",
        };
        expect(
            configureMediaAcceleration(commandLine as unknown as CommandLine, "linux", "/tmp/.mount_B/resources", env, {
                directory: current,
                install,
            }),
        ).toBe(true);
        expect(install).toHaveBeenCalledWith("/tmp/.mount_B/resources/native/nvenc", current);
        expect(env.LIBVA_DRIVERS_PATH).toBe(current);
    });

    it("does not relaunch again when a relaunched instance lost the driver environment", () => {
        vi.mocked(existsSync).mockReturnValue(true);
        vi.mocked(readdirSync).mockReturnValue(["renderD129"] as never);
        vi.mocked(readFileSync).mockReturnValue("DRIVER=nvidia");
        const commandLine = { getSwitchValue: vi.fn(() => ""), appendSwitch: vi.fn(), hasSwitch: vi.fn(() => true) };
        const env: NodeJS.ProcessEnv = {};
        expect(configureMediaAcceleration(commandLine as unknown as CommandLine, "linux", "/resources", env)).toBe(
            false,
        );
        expect(commandLine.hasSwitch).toHaveBeenCalledWith("aether-media-relaunched");
        expect(env).toEqual({});
        expect(commandLine.appendSwitch).toHaveBeenCalledTimes(1);
    });

    it("loads an AppImage's drivers from a copy outside its mount", () => {
        vi.mocked(existsSync).mockImplementation((file) => String(file).startsWith("/tmp/.mount_A/"));
        vi.mocked(readdirSync).mockReturnValue(["renderD129"] as never);
        vi.mocked(readFileSync).mockReturnValue("DRIVER=nvidia");
        const install = vi.fn();
        const commandLine = { getSwitchValue: vi.fn(() => ""), appendSwitch: vi.fn(), hasSwitch: vi.fn(() => false) };
        const env: NodeJS.ProcessEnv = {};
        expect(
            configureMediaAcceleration(commandLine as unknown as CommandLine, "linux", "/tmp/.mount_A/resources", env, {
                directory: "/home/u/.config/Aether/media-drivers/1.0.0",
                install,
            }),
        ).toBe(true);
        expect(install).toHaveBeenCalledWith(
            "/tmp/.mount_A/resources/native/nvenc",
            "/home/u/.config/Aether/media-drivers/1.0.0",
        );
        expect(env).toMatchObject({
            LIBVA_DRIVER_NAME: "aether_nvenc",
            LIBVA_DRIVERS_PATH: "/home/u/.config/Aether/media-drivers/1.0.0",
        });
    });

    it("treats a relaunched AppImage instance as prepared when its driver copy is in place", () => {
        // The new instance runs from a different mount, but loads the drivers from the same copy.
        vi.mocked(existsSync).mockReturnValue(true);
        vi.mocked(readdirSync).mockReturnValue(["renderD129"] as never);
        vi.mocked(readFileSync).mockReturnValue("DRIVER=nvidia");
        const install = vi.fn();
        const commandLine = { getSwitchValue: vi.fn(() => ""), appendSwitch: vi.fn(), hasSwitch: vi.fn(() => true) };
        const env: NodeJS.ProcessEnv = {
            LIBVA_DRIVER_NAME: "aether_nvenc",
            LIBVA_DRIVERS_PATH: "/home/u/.config/Aether/media-drivers/1.0.0",
        };
        expect(
            configureMediaAcceleration(commandLine as unknown as CommandLine, "linux", "/tmp/.mount_B/resources", env, {
                directory: "/home/u/.config/Aether/media-drivers/1.0.0",
                install,
            }),
        ).toBe(false);
        expect(install).not.toHaveBeenCalled();
        expect(commandLine.appendSwitch).toHaveBeenCalledWith("render-node-override", "/dev/dri/renderD129");
    });

    it("starts without the bridge, and without relaunching, when its drivers cannot be copied", () => {
        vi.mocked(existsSync).mockImplementation((file) => String(file).startsWith("/tmp/.mount_A/"));
        vi.mocked(readdirSync).mockReturnValue(["renderD129"] as never);
        vi.mocked(readFileSync).mockReturnValue("DRIVER=nvidia");
        const commandLine = { getSwitchValue: vi.fn(() => ""), appendSwitch: vi.fn(), hasSwitch: vi.fn(() => false) };
        const env: NodeJS.ProcessEnv = {};
        expect(
            configureMediaAcceleration(commandLine as unknown as CommandLine, "linux", "/tmp/.mount_A/resources", env, {
                directory: "/readonly/media-drivers/1.0.0",
                install: () => {
                    throw new Error("EROFS");
                },
            }),
        ).toBe(false);
        expect(env).toEqual({});
        expect(commandLine.appendSwitch).toHaveBeenCalledTimes(1);
    });

    it("leaves the old AppImage mount out of the relaunched instance's environment", () => {
        const env = mediaRelaunchEnvironment(
            {
                APPDIR: "/tmp/.mount_A",
                APPIMAGE: "/home/u/Aether.AppImage",
                LD_LIBRARY_PATH: "/tmp/.mount_A/usr/lib",
                PATH: "/tmp/.mount_A:/tmp/.mount_A/usr/sbin:/usr/bin",
                XDG_DATA_DIRS: "/tmp/.mount_A/usr/share/::/usr/share/gnome:/usr/share/",
                LIBVA_DRIVERS_PATH: "/home/u/.config/Aether/media-drivers/1.0.0",
                OTHER_MOUNT: "/tmp/.mount_AB/usr/lib",
                HOME: "/home/u",
            },
            "/tmp/.mount_A",
        );
        expect(env).toEqual({
            APPIMAGE: "/home/u/Aether.AppImage",
            PATH: "/usr/bin",
            XDG_DATA_DIRS: "/usr/share/gnome:/usr/share/",
            LIBVA_DRIVERS_PATH: "/home/u/.config/Aether/media-drivers/1.0.0",
            OTHER_MOUNT: "/tmp/.mount_AB/usr/lib",
            HOME: "/home/u",
        });
    });

    it("keeps the environment of an instance that does not run from an AppImage", () => {
        const env = { APPDIR: "/opt/x", PATH: "/opt/x:/usr/bin" };
        expect(mediaRelaunchEnvironment(env)).toEqual(env);
    });

    it("gives the relaunched instance /dev/null in place of every inherited descriptor", () => {
        expect(mediaRelaunchStdio([0, 1, 2, 4, 7, 5], 99)).toEqual([
            "ignore",
            "ignore",
            "ignore",
            "ignore",
            99,
            99,
            "ignore",
            99,
        ]);
        expect(mediaRelaunchStdio([0, 1, 2], 99)).toEqual(["ignore", "ignore", "ignore"]);
    });

    it("relaunches through the AppImage when one is running", () => {
        expect(
            mediaRelaunchCommand(["/tmp/.mount/aether", "--hidden"], "/tmp/.mount/aether", "/home/u/A.AppImage"),
        ).toEqual({
            execPath: "/home/u/A.AppImage",
            args: ["--hidden", "--aether-media-relaunched"],
        });
        expect(mediaRelaunchCommand(["/opt/Aether/aether", "--hidden"], "/opt/Aether/aether")).toEqual({
            execPath: "/opt/Aether/aether",
            args: ["--hidden", "--aether-media-relaunched"],
        });
    });

    it.each(["amdgpu", "i915", "xe", "nouveau"])("retains the system VA-API driver for %s", (driver) => {
        vi.mocked(existsSync).mockReturnValue(true);
        vi.mocked(readdirSync).mockReturnValue(["renderD128"] as never);
        vi.mocked(readFileSync).mockReturnValue(`DRIVER=${driver}\n`);
        const commandLine = { getSwitchValue: vi.fn(() => ""), appendSwitch: vi.fn() };
        const env: NodeJS.ProcessEnv = {};
        expect(configureMediaAcceleration(commandLine as unknown as CommandLine, "linux", "/resources", env)).toBe(
            false,
        );
        expect(env).toEqual({});
        expect(commandLine.appendSwitch).toHaveBeenCalledTimes(1);
    });

    it("honors an explicit VA-API driver override", () => {
        vi.mocked(existsSync).mockReturnValue(true);
        const commandLine = { getSwitchValue: vi.fn(() => ""), appendSwitch: vi.fn() };
        const env = { LIBVA_DRIVER_NAME: "custom" };
        configureMediaAcceleration(commandLine as unknown as CommandLine, "linux", "/resources", env);
        expect(env).toEqual({ LIBVA_DRIVER_NAME: "custom" });
        expect(readdirSync).not.toHaveBeenCalled();
    });

    it("starts normally when DRM discovery is unavailable", () => {
        vi.mocked(existsSync).mockReturnValue(true);
        vi.mocked(readdirSync).mockImplementation(() => {
            throw new Error("ENOENT");
        });
        const commandLine = { getSwitchValue: vi.fn(() => ""), appendSwitch: vi.fn() };
        const env: NodeJS.ProcessEnv = {};
        expect(() =>
            configureMediaAcceleration(commandLine as unknown as CommandLine, "linux", "/resources", env),
        ).not.toThrow();
        expect(env).toEqual({});
    });
});
