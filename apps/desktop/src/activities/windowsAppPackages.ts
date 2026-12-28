/**
 * Package name prefixes of apps that come with Windows or from Microsoft's app catalogue: Movies & TV, Media Player,
 * Calculator, Photos, Notepad, the Xbox app and its overlays, Office, Edge, Teams and similar. None of them is a game,
 * and none of Microsoft's games uses these names (Solitaire, Minecraft and Forza are `Microsoft.MicrosoftSolitaire…`,
 * `Microsoft.MinecraftUWP`, `Microsoft.Sunrise…`).
 */
const WINDOWS_APP_PREFIXES = [
    "microsoft.windows",
    "microsoftwindows.",
    "microsoft.xbox",
    "microsoft.gaming",
    "microsoft.zune",
    "microsoft.bing",
    "microsoft.office",
    "microsoft.microsoftoffice",
    "microsoft.outlook",
    "microsoft.microsoftedge",
    "microsoft.edge",
    "microsoft.copilot",
    "microsoft.people",
    "microsoft.todos",
    "microsoft.getstarted",
    "microsoft.gethelp",
    "microsoft.yourphone",
    "microsoft.screensketch",
    "microsoft.paint",
    "microsoft.mspaint",
    "microsoft.messaging",
    "microsoft.skypeapp",
    "microsoft.powershell",
    "microsoft.powerautomate",
    "microsoft.desktopappinstaller",
    "microsoft.storepurchaseapp",
    "microsoft.sechealthui",
    "microsoft.widgets",
    "microsoft.devhome",
    "microsoft.microsoft3dviewer",
    "microsoft.microsoftstickynotes",
    "microsoft.microsoftjournal",
    "microsoft.whiteboard",
    "microsoft.remotedesktop",
    "microsoft.onedrive",
    "microsoft.teams",
    "microsoftteams",
    "msteams",
    "microsoftcorporationii.",
    "clipchamp.",
];

/**
 * Whether a Microsoft Store package (its family or package name, any case) is one of Windows' own apps, which must never
 * show as Playing whatever a game list says about it.
 */
export function isWindowsAppPackage(packageId: string): boolean {
    const id = packageId.toLowerCase();
    return WINDOWS_APP_PREFIXES.some((prefix) => id.startsWith(prefix));
}
