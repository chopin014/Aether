/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { ProcessInfo } from "./types.js";

/** One entry of a Toolhelp process snapshot. */
export interface SnapshotEntry {
    pid: number;
    ppid: number;
    exeName: string;
}

/** Details for one process; any field may be missing when Windows refuses access. */
export interface ProcessDetails {
    imagePath?: string;
    startedAt?: number;
    commandLine?: string;
    sessionId?: number;
}

/** The Win32 calls the scanner needs. The real implementation uses koffi; tests use a fake. */
export interface Win32ProcessApi {
    snapshot(): SnapshotEntry[];
    details(pid: number): ProcessDetails;
    currentSessionId(): number;
}

/** Split a Windows command line into arguments (CommandLineToArgvW rules for quotes and backslashes). */
export function splitCommandLine(commandLine: string): string[] {
    const args: string[] = [];
    let current = "";
    let quoted = false;
    let backslashes = 0;
    let has = false;
    for (const ch of commandLine) {
        if (ch === "\\") {
            backslashes++;
            continue;
        }
        if (ch === '"') {
            current += "\\".repeat(Math.floor(backslashes / 2));
            if (backslashes % 2 === 1) current += '"';
            else quoted = !quoted;
            backslashes = 0;
            has = true;
            continue;
        }
        current += "\\".repeat(backslashes);
        backslashes = 0;
        if ((ch === " " || ch === "\t") && !quoted) {
            if (has || current) args.push(current);
            current = "";
            has = false;
            continue;
        }
        current += ch;
        has = true;
    }
    current += "\\".repeat(backslashes);
    if (has || current) args.push(current);
    return args;
}

interface CacheEntry {
    exeName: string;
    info: ProcessInfo | null;
}

/**
 * Lists the current session's processes on Windows, the way Discord's native module does: a Toolhelp snapshot for
 * ids and names, then path, start time and command line once per new process.
 */
export class WindowsProcessScanner {
    private readonly cache = new Map<number, CacheEntry>();
    private session?: number;

    public constructor(
        private readonly api: Win32ProcessApi,
        private readonly ownPid: number = process.pid,
    ) {}

    public async scan(): Promise<ProcessInfo[]> {
        this.session ??= this.api.currentSessionId();
        const seen = new Set<number>();
        const result: ProcessInfo[] = [];
        for (const entry of this.api.snapshot()) {
            if (entry.pid === 0 || entry.pid === 4 || entry.pid === this.ownPid) continue;
            seen.add(entry.pid);
            let cached = this.cache.get(entry.pid);
            if (!cached || cached.exeName !== entry.exeName) {
                cached = { exeName: entry.exeName, info: this.describe(entry) };
                this.cache.set(entry.pid, cached);
            }
            if (cached.info) result.push(cached.info);
        }
        for (const pid of this.cache.keys()) if (!seen.has(pid)) this.cache.delete(pid);
        return result;
    }

    private describe(entry: SnapshotEntry): ProcessInfo | null {
        const details = this.api.details(entry.pid);
        if (details.sessionId !== undefined && details.sessionId !== this.session) return null;
        if (!details.imagePath) return null;
        const argv = details.commandLine ? splitCommandLine(details.commandLine) : [];
        return {
            pid: entry.pid,
            ppid: entry.ppid,
            exePath: details.imagePath.replace(/\\/g, "/"),
            args: argv.slice(1),
            ...(details.startedAt !== undefined ? { startedAt: details.startedAt } : {}),
        };
    }
}

/** FILETIME (100 ns since 1601) to milliseconds since the Unix epoch. */
export function fileTimeToMs(low: number, high: number): number {
    return (high * 2 ** 32 + low) / 10_000 - 11_644_473_600_000;
}

/** Bind the Win32 functions with koffi. Only call on Windows. */
export async function createKoffiWin32Api(): Promise<Win32ProcessApi> {
    const { default: koffi } = await import("koffi");
    const kernel32 = koffi.load("kernel32.dll");
    const ntdll = koffi.load("ntdll.dll");

    const PROCESSENTRY32W = koffi.struct("PROCESSENTRY32W", {
        dwSize: "uint32_t",
        cntUsage: "uint32_t",
        th32ProcessID: "uint32_t",
        th32DefaultHeapID: "uintptr_t",
        th32ModuleID: "uint32_t",
        cntThreads: "uint32_t",
        th32ParentProcessID: "uint32_t",
        pcPriClassBase: "int32_t",
        dwFlags: "uint32_t",
        szExeFile: koffi.array("char16_t", 260, "String"),
    });
    // Registered by name for the GetProcessTimes prototype below.
    koffi.struct("FILETIME", { dwLowDateTime: "uint32_t", dwHighDateTime: "uint32_t" });

    const createToolhelp32Snapshot = kernel32.func("void * __stdcall CreateToolhelp32Snapshot(uint32_t, uint32_t)");
    const process32FirstW = kernel32.func("int __stdcall Process32FirstW(void *, _Inout_ PROCESSENTRY32W *)");
    const process32NextW = kernel32.func("int __stdcall Process32NextW(void *, _Inout_ PROCESSENTRY32W *)");
    const closeHandle = kernel32.func("int __stdcall CloseHandle(void *)");
    const openProcess = kernel32.func("void * __stdcall OpenProcess(uint32_t, int, uint32_t)");
    const queryFullProcessImageNameW = kernel32.func(
        "int __stdcall QueryFullProcessImageNameW(void *, uint32_t, _Out_ uint8_t *, _Inout_ uint32_t *)",
    );
    const getProcessTimes = kernel32.func(
        "int __stdcall GetProcessTimes(void *, _Out_ FILETIME *, _Out_ FILETIME *, _Out_ FILETIME *, _Out_ FILETIME *)",
    );
    const processIdToSessionId = kernel32.func("int __stdcall ProcessIdToSessionId(uint32_t, _Out_ uint32_t *)");
    const getCurrentProcessId = kernel32.func("uint32_t __stdcall GetCurrentProcessId()");
    const ntQueryInformationProcess = ntdll.func(
        "int32_t __stdcall NtQueryInformationProcess(void *, int32_t, _Out_ uint8_t *, uint32_t, _Out_ uint32_t *)",
    );

    const TH32CS_SNAPPROCESS = 0x2;
    const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    const PROCESS_COMMAND_LINE_INFORMATION = 60;
    const entrySize = koffi.sizeof(PROCESSENTRY32W);

    const sessionOf = (pid: number): number | undefined => {
        const out = [0];
        return processIdToSessionId(pid, out) ? out[0] : undefined;
    };

    return {
        snapshot(): SnapshotEntry[] {
            const snap = createToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if (!snap || koffi.address(snap) === BigInt(-1) || koffi.address(snap) === 2n ** 64n - 1n) return [];
            const entries: SnapshotEntry[] = [];
            try {
                const pe: Record<string, unknown> = { dwSize: entrySize };
                let ok = process32FirstW(snap, pe);
                while (ok) {
                    entries.push({
                        pid: pe.th32ProcessID as number,
                        ppid: pe.th32ParentProcessID as number,
                        exeName: pe.szExeFile as string,
                    });
                    pe.dwSize = entrySize;
                    ok = process32NextW(snap, pe);
                }
            } finally {
                closeHandle(snap);
            }
            return entries;
        },
        details(pid: number): ProcessDetails {
            const details: ProcessDetails = { sessionId: sessionOf(pid) };
            const handle = openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if (!handle) return details;
            try {
                const buf = Buffer.alloc(32768 * 2);
                const size = [32768];
                if (queryFullProcessImageNameW(handle, 0, buf, size))
                    details.imagePath = buf.toString("utf16le", 0, size[0] * 2);
                const created: Record<string, number> = {};
                if (getProcessTimes(handle, created, {}, {}, {})) {
                    details.startedAt = fileTimeToMs(created.dwLowDateTime, created.dwHighDateTime);
                }
                // ProcessCommandLineInformation returns a UNICODE_STRING header (16 bytes on 64-bit Windows) followed
                // by the characters in the same buffer.
                const cl = Buffer.alloc(65536);
                const ret = [0];
                if (ntQueryInformationProcess(handle, PROCESS_COMMAND_LINE_INFORMATION, cl, cl.length, ret) === 0) {
                    const length = cl.readUInt16LE(0);
                    const header = process.arch === "ia32" ? 8 : 16;
                    if (length > 0 && header + length <= cl.length) {
                        details.commandLine = cl.toString("utf16le", header, header + length);
                    }
                }
            } finally {
                closeHandle(handle);
            }
            return details;
        },
        currentSessionId(): number {
            return sessionOf(getCurrentProcessId()) ?? 0;
        },
    };
}
