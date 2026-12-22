import base, { gameIndexResources } from "./electron-builder.ts";
import desktopPackageJson from "./package.json" with { type: "json" };

const version = process.env.VERSION ?? desktopPackageJson.version;

/** Aether release identity. Internal workspace names stay stable for upstream merges. */
const config = {
    ...base,
    productName: "Aether",
    appId: "io.github.chopin014.aether",
    artifactName: "Aether-${version}-${os}-${arch}.${ext}",
    publish: [
        {
            provider: "github",
            owner: "chopin014",
            repo: "Aether",
            private: false,
            // Prerelease builds also check the stable feed so they can upgrade to the first stable release.
            channel: "latest",
        },
    ],
    generateUpdatesFilesForAllChannels: true,
    extraMetadata: {
        ...base.extraMetadata,
        name: "aether",
        productName: "Aether",
        description: "Aether desktop messenger for Matrix",
        version,
        desktopName: "aether.desktop",
        electron_appId: "io.github.chopin014.aether",
        // Sign-in callbacks must use the reverse of the client URI's domain, aetherspace.im.
        electron_protocol: "im.aetherspace.desktop",
        homepage: "https://chopin014.github.io/Aether/",
        author: "Aether contributors",
        repository: { type: "git", url: "https://github.com/chopin014/Aether" },
    },
    extraResources: [{ from: "aether", to: "build", filter: ["icon.*"] }, "webapp.asar", ...gameIndexResources()],
    // matrix: links are what matrix.to hands to installed apps; im.aetherspace.desktop: carries sign-in callbacks.
    protocols: { name: "Aether", schemes: ["im.aetherspace.desktop", "aether", "matrix"] },
    linux: {
        ...base.linux,
        extraResources: [
            { from: "native-dist", to: "native/nvenc" },
            // Remote play's virtual controllers (see src/remote-play-pads.ts).
            { from: "native-pad", to: "native/remote-play" },
            // Opens the app at once (see src/launcher.ts).
            { from: "native-launcher", to: "native/launcher" },
        ],
        // Both formats update in the app: the AppImage replaces itself, the .deb installs through the package manager.
        target: ["AppImage", "deb"],
        executableName: "aether",
        icon: "aether/icon.png",
        maintainer: "Aether contributors <156453220+chopin014@users.noreply.github.com>",
    },
    deb: { ...base.deb, recommends: [] },
    win: {
        ...base.win,
        target: ["nsis"],
        icon: "aether/icon.ico",
        forceCodeSigning: false,
        // Remote play's virtual controllers (see src/remote-play-pads.ts).
        extraResources: [
            { from: "native-pad", to: "native/remote-play" },
            // Opens the app at once (see src/launcher.ts).
            { from: "native-launcher", to: "native/launcher" },
        ],
    },
    nsis: {
        oneClick: false,
        perMachine: false,
        allowElevation: false,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true,
        // Aether art instead of the stock NSIS pictures. The bitmaps are twice the size NSIS lays out so they stay
        // sharp on high-DPI screens; NSIS scales them to fit.
        installerIcon: "aether/icon.ico",
        uninstallerIcon: "aether/icon.ico",
        installerSidebar: "aether/installer/sidebar.bmp",
        uninstallerSidebar: "aether/installer/sidebar.bmp",
        installerHeader: "aether/installer/header.bmp",
        shortcutName: "Aether",
        uninstallDisplayName: "Aether",
    },
};

export default config;
