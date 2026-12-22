// Opens Aether on Windows at once, as aether-launcher.c does on Linux. Shortcuts start this small program instead of the
// app itself:
//
// - If Aether is running, it asks the running app to show its window, without starting a second one.
// - Otherwise it starts the app, and meanwhile shows the picture of the last screen that the app keeps (see
//   src/last-screen.ts), exactly where the window is going to be. The app says when its own window shows the same.
//
// It never stands in the way: whatever it cannot do (no picture, no key, another screen), it leaves out, and the app
// opens as it does without it. It is in the app's own folder, and its files are with the person's data, written by
// src/launcher.ts.

#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#undef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <bcrypt.h>
#include <dpapi.h>
#include <dwmapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

#include "aether-picture.h"

/** The app starts and takes over long before these, unless something is wrong. */
#define START_TIMEOUT_MS 10000
#define COVER_TIMEOUT_MS 12000
/** After this long the app's own window is about to show, so the picture is too late. */
#define PICTURE_TIMEOUT_MS 1500
/** A stuck app must not make opening it hang. */
#define ANSWER_TIMEOUT_MS 2000
#define CONNECT_INTERVAL_MS 15
#define PATH_CHARS 4096
#define MAX_CLICKS 64
/** How much of the screen a maximized window may leave free, as it does for a taskbar that hides itself. */
#define MAXIMIZED_MARGIN 2

static wchar_t folder[PATH_CHARS];
/** What was typed after the program's name, as it was typed. */
static const wchar_t *given = L"";

/** The window over the app's window. */
static struct {
    HWND window;
    HDC pixels;
    int width, height;
    /** The process that is about to show its window. */
    DWORD app;
    /** The clicks that the app was not told about yet. */
    POINT clicks[MAX_CLICKS];
    int clicks_count;
} cover;

static bool in_folder(wchar_t *out, const wchar_t *name) {
    int length = _snwprintf(out, PATH_CHARS, L"%ls\\%ls", folder, name);
    return length > 0 && length < PATH_CHARS;
}

/** Read a whole file. Returns NULL if there is none. It has a zero byte after its end. */
static uint8_t *read_file(const wchar_t *name, size_t *size) {
    wchar_t path[PATH_CHARS];
    if (!in_folder(path, name)) return NULL;
    // The app replaces its files while this may read them.
    HANDLE file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
                              OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, NULL);
    if (file == INVALID_HANDLE_VALUE) return NULL;
    LARGE_INTEGER length;
    uint8_t *data = NULL;
    if (GetFileSizeEx(file, &length) && length.QuadPart > 0 && length.QuadPart < 0x7fffffff) {
        DWORD read = 0;
        data = malloc((size_t)length.QuadPart + 1);
        if (data && !ReadFile(file, data, (DWORD)length.QuadPart, &read, NULL)) read = 0;
        if (data) data[read] = 0;
        *size = read;
    }
    CloseHandle(file);
    return data;
}

// --- The app that is running ---

/** Finish a read or a write of the pipe within a time. Returns how many bytes it moved, or -1. */
static long finish(HANDLE pipe, BOOL started, OVERLAPPED *work, DWORD timeout) {
    DWORD moved = 0;
    if (!started && GetLastError() != ERROR_IO_PENDING) return -1;
    if (GetOverlappedResultEx(pipe, work, &moved, timeout, FALSE)) return (long)moved;
    CancelIoEx(pipe, work);
    GetOverlappedResult(pipe, work, &moved, TRUE);
    return -1;
}

static bool write_pipe(HANDLE pipe, const char *data, size_t size) {
    while (size > 0) {
        OVERLAPPED work = {.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL)};
        long written = finish(pipe, WriteFile(pipe, data, (DWORD)size, NULL, &work), &work, ANSWER_TIMEOUT_MS);
        CloseHandle(work.hEvent);
        if (written <= 0) return false;
        data += written;
        size -= (size_t)written;
    }
    return true;
}

/** The app writes the name of its pipe down, which is another one each time. */
static HANDLE connect_to_app(void) {
    static const char prefix[] = "\\\\.\\pipe\\";
    size_t size = 0;
    char *name = (char *)read_file(L"pipe", &size);
    HANDLE pipe = INVALID_HANDLE_VALUE;
    if (name && !strncmp(name, prefix, sizeof prefix - 1)) {
        // Another program that took the name must not get to act as this one.
        const DWORD flags = FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION;
        pipe = CreateFileA(name, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, flags, NULL);
        if (pipe == INVALID_HANDLE_VALUE && GetLastError() == ERROR_PIPE_BUSY && WaitNamedPipeA(name, 100)) {
            pipe = CreateFileA(name, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, flags, NULL);
        }
    }
    free(name);
    return pipe;
}

struct message {
    char *data;
    size_t size;
    bool failed;
};

/** Add a string and the zero byte that ends it. */
static void add_string(struct message *message, const wchar_t *text) {
    int bytes = WideCharToMultiByte(CP_UTF8, 0, text, -1, NULL, 0, NULL, NULL);
    char *data = bytes > 0 ? realloc(message->data, message->size + (size_t)bytes) : NULL;
    if (!data) {
        message->failed = true;
        return;
    }
    message->data = data;
    WideCharToMultiByte(CP_UTF8, 0, text, -1, data + message->size, bytes, NULL, NULL);
    message->size += (size_t)bytes;
}

enum answer { NOT_RUNNING, OPENED, REFUSED };

/** Ask the running app to open. Each string of the message ends with a zero byte, and an empty one ends it. */
static enum answer open_running_app(int argc, wchar_t **argv) {
    HANDLE pipe = connect_to_app();
    if (pipe == INVALID_HANDLE_VALUE) return NOT_RUNNING;
    // Only the program that the person started may bring a window to the front, or let another one do it.
    ULONG app = 0;
    if (GetNamedPipeServerProcessId(pipe, &app)) AllowSetForegroundWindow(app);
    wchar_t cwd[PATH_CHARS];
    DWORD length = GetCurrentDirectoryW(PATH_CHARS, cwd);
    if (length == 0 || length >= PATH_CHARS) wcscpy(cwd, L"\\");
    struct message message = {0};
    add_string(&message, L"open");
    add_string(&message, cwd);
    for (int i = 1; i < argc; i++) {
        if (*argv[i]) add_string(&message, argv[i]);
    }
    add_string(&message, L"");
    char answer[2] = {0};
    bool sent = !message.failed && write_pipe(pipe, message.data, message.size);
    for (long have = 0; sent && have < 2;) {
        OVERLAPPED work = {.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL)};
        long got = finish(pipe, ReadFile(pipe, answer + have, (DWORD)(2 - have), NULL, &work), &work, ANSWER_TIMEOUT_MS);
        CloseHandle(work.hEvent);
        sent = got > 0;
        have += got;
    }
    CloseHandle(pipe);
    free(message.data);
    return sent && memcmp(answer, "ok", 2) == 0 ? OPENED : REFUSED;
}

// --- Starting the app ---

/** The app is three folders up from this program. A file named "target" can name another one, as the tests do. */
static bool find_app(wchar_t *app) {
    size_t size = 0;
    char *target = (char *)read_file(L"target", &size);
    if (target) {
        target[strcspn(target, "\r\n")] = 0;
        bool found = !strncmp(target, "exec=", 5) &&
                     MultiByteToWideChar(CP_UTF8, 0, target + 5, -1, app, PATH_CHARS) > 1;
        free(target);
        return found;
    }
    DWORD length = GetModuleFileNameW(NULL, app, PATH_CHARS);
    if (length == 0 || length >= PATH_CHARS) return false;
    for (int i = 0; i < 4; i++) {
        wchar_t *slash = wcsrchr(app, L'\\');
        if (!slash) return false;
        *slash = 0;
    }
    if (wcslen(app) + 12 > PATH_CHARS) return false;
    wcscat(app, L"\\Aether.exe");
    return true;
}

/** Start the app with what was given to this program. Returns its process, or NULL. */
static HANDLE run_app(void) {
    static wchar_t app[PATH_CHARS];
    if (!find_app(app)) return NULL;
    size_t size = wcslen(app) + wcslen(given) + 4;
    wchar_t *command = malloc(size * sizeof *command);
    if (!command) return NULL;
    _snwprintf(command, size, L"\"%ls\" %ls", app, given);
    // Without the pointer that says something is starting: the picture is there already.
    STARTUPINFOW start = {.cb = sizeof start, .dwFlags = STARTF_FORCEOFFFEEDBACK};
    PROCESS_INFORMATION started;
    BOOL done = CreateProcessW(app, command, NULL, NULL, FALSE, 0, NULL, NULL, &start, &started);
    free(command);
    if (!done) return NULL;
    // The app's window comes to the front, as it does when the person starts the app itself.
    cover.app = started.dwProcessId;
    AllowSetForegroundWindow(cover.app);
    CloseHandle(started.hThread);
    return started.hProcess;
}

// --- The key of the picture ---

// The app keeps the key in its secret storage, which this program cannot read, and gives it a copy. The copy is in a
// file that Windows encrypts for this person, as it does the key of the app's own secret storage.

static bool read_key(uint8_t key[KEY_BYTES]) {
    size_t size = 0;
    uint8_t *file = read_file(L"key", &size);
    if (!file) return false;
    DATA_BLOB sealed = {.cbData = (DWORD)size, .pbData = file}, open = {0};
    bool done = CryptUnprotectData(&sealed, NULL, NULL, NULL, NULL, CRYPTPROTECT_UI_FORBIDDEN, &open);
    if (done && open.cbData == KEY_BYTES) memcpy(key, open.pbData, KEY_BYTES);
    else done = false;
    if (open.pbData) {
        SecureZeroMemory(open.pbData, open.cbData);
        LocalFree(open.pbData);
    }
    free(file);
    return done;
}

/** Keep a copy of the key given on standard input. */
static int keep_key(void) {
    uint8_t key[KEY_BYTES], kept[KEY_BYTES];
    DWORD have = 0, got = 0;
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    while (have < KEY_BYTES && ReadFile(in, key + have, KEY_BYTES - have, &got, NULL) && got > 0) have += got;
    if (have != KEY_BYTES) return 1;
    if (read_key(kept) && !memcmp(key, kept, KEY_BYTES)) return 0;
    DATA_BLOB open = {.cbData = KEY_BYTES, .pbData = key}, sealed = {0};
    wchar_t path[PATH_CHARS], partial[PATH_CHARS];
    if (!CryptProtectData(&open, NULL, NULL, NULL, NULL, CRYPTPROTECT_UI_FORBIDDEN, &sealed)) return 1;
    SecureZeroMemory(key, sizeof key);
    if (!in_folder(path, L"key") || !in_folder(partial, L"key.new")) return 1;
    HANDLE file = CreateFileW(partial, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (file == INVALID_HANDLE_VALUE) return 1;
    DWORD written = 0;
    bool done = WriteFile(file, sealed.pbData, sealed.cbData, &written, NULL) && written == sealed.cbData;
    CloseHandle(file);
    return done && MoveFileExW(partial, path, MOVEFILE_REPLACE_EXISTING) ? 0 : 1;
}

static int forget_key(void) {
    wchar_t path[PATH_CHARS];
    if (!in_folder(path, L"key")) return 1;
    return DeleteFileW(path) || GetLastError() == ERROR_FILE_NOT_FOUND || GetLastError() == ERROR_PATH_NOT_FOUND ? 0 : 1;
}

// --- The picture ---

/** Decrypt with Windows' own cryptography. The text takes the place of what it was made from. */
static bool decrypt(uint8_t *data, size_t size, uint8_t key[KEY_BYTES]) {
    BCRYPT_KEY_HANDLE handle = NULL;
    if (BCryptGenerateSymmetricKey(BCRYPT_AES_GCM_ALG_HANDLE, &handle, NULL, 0, key, KEY_BYTES, 0) < 0) return false;
    BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO mode;
    BCRYPT_INIT_AUTH_MODE_INFO(mode);
    mode.pbNonce = data;
    mode.cbNonce = IV_BYTES;
    mode.pbTag = data + IV_BYTES;
    mode.cbTag = TAG_BYTES;
    uint8_t *text = data + IV_BYTES + TAG_BYTES;
    ULONG length = (ULONG)(size - IV_BYTES - TAG_BYTES), done = 0;
    bool right = BCryptDecrypt(handle, text, length, &mode, NULL, 0, text, length, &done, 0) >= 0 && done == length;
    BCryptDestroyKey(handle);
    return right;
}

static bool load_picture(struct picture *picture) {
    uint8_t key[KEY_BYTES];
    size_t size = 0;
    if (!read_key(key)) return false;
    uint8_t *data = read_file(L"..\\last-screen", &size);
    bool ready = data && size > IV_BYTES + TAG_BYTES && decrypt(data, size, key);
    SecureZeroMemory(key, sizeof key);
    return ready && read_picture(data + IV_BYTES + TAG_BYTES, size - IV_BYTES - TAG_BYTES, picture);
}

// --- The window over the app's window ---

/**
 * Where the app's window is going to be: where it was, if that is still on one screen. A maximized one must also fill
 * that screen as it is now.
 */
static bool find_place(const struct header *h, RECT *place) {
    if (!(h->flags & FLAG_PLACED)) return false;
    *place = (RECT){h->x, h->y, h->x + (LONG)h->width, h->y + (LONG)h->height};
    HMONITOR monitor = MonitorFromRect(place, MONITOR_DEFAULTTONULL);
    MONITORINFO info = {.cbSize = sizeof info};
    if (!monitor || !GetMonitorInfoW(monitor, &info)) return false;
    const RECT *all = &info.rcMonitor, *work = &info.rcWork;
    if (place->left < all->left || place->top < all->top || place->right > all->right || place->bottom > all->bottom)
        return false;
    if (!(h->flags & FLAG_MAXIMIZED)) return true;
    RECT free = {work->left + MAXIMIZED_MARGIN, work->top + MAXIMIZED_MARGIN, work->right - MAXIMIZED_MARGIN,
                 work->bottom - MAXIMIZED_MARGIN};
    bool fills_work = place->left <= free.left && place->top <= free.top && place->right >= free.right &&
                      place->bottom >= free.bottom;
    // One that also covers the taskbar was in full screen, and otherwise the taskbar was elsewhere.
    bool inside_work = place->left >= work->left && place->top >= work->top && place->right <= work->right &&
                       place->bottom <= work->bottom;
    return fills_work && (inside_work || EqualRect(place, all));
}

static LRESULT CALLBACK on_message(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
    switch (message) {
        case WM_ERASEBKGND:
            return 1;
        case WM_PAINT: {
            PAINTSTRUCT paint;
            HDC to = BeginPaint(window, &paint);
            BitBlt(to, 0, 0, cover.width, cover.height, cover.pixels, 0, 0, SRCCOPY);
            EndPaint(window, &paint);
            return 0;
        }
        // The window under this one is the one that gets the keyboard.
        case WM_MOUSEACTIVATE:
            return MA_NOACTIVATE;
        case WM_LBUTTONDOWN:
            // The click takes back what let the app come to the front, and lets this program say so again.
            AllowSetForegroundWindow(cover.app);
            if (cover.clicks_count < MAX_CLICKS)
                cover.clicks[cover.clicks_count++] = (POINT){(short)LOWORD(lparam), (short)HIWORD(lparam)};
            return 0;
        // Only the app closes it, or the time.
        case WM_CLOSE:
            return 0;
    }
    return DefWindowProcW(window, message, wparam, lparam);
}

static bool show_cover(HINSTANCE instance) {
    ULONGLONG start = GetTickCount64();
    struct picture picture;
    RECT place;
    if (!load_picture(&picture) || !find_place(&picture.header, &place)) return false;
    cover.width = (int)picture.header.width;
    cover.height = (int)picture.header.height;

    BITMAPINFO info = {.bmiHeader = {.biSize = sizeof info.bmiHeader,
                                     .biWidth = cover.width,
                                     .biHeight = -cover.height,
                                     .biPlanes = 1,
                                     .biBitCount = 32,
                                     .biCompression = BI_RGB}};
    void *pixels = NULL;
    HBITMAP bitmap = CreateDIBSection(NULL, &info, DIB_RGB_COLORS, &pixels, NULL, 0);
    cover.pixels = CreateCompatibleDC(NULL);
    if (!bitmap || !cover.pixels || !SelectObject(cover.pixels, bitmap)) return false;
    struct drawing drawing = {.in = picture.runs, .end = picture.runs + picture.runs_size};
    if (!draw(&drawing, pixels, (size_t)cover.width * (size_t)cover.height)) return false;
    if (GetTickCount64() - start > PICTURE_TIMEOUT_MS) return false;

    WNDCLASSW class = {.lpfnWndProc = on_message,
                       .hInstance = instance,
                       .hCursor = LoadCursorW(NULL, IDC_ARROW),
                       .lpszClassName = L"AetherLastScreen"};
    if (!RegisterClassW(&class)) return false;
    // It is above the app's window, without a place of its own in the taskbar or the keyboard.
    cover.window = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, class.lpszClassName, L"Aether",
                                   WS_POPUP, place.left, place.top, cover.width, cover.height, NULL, NULL, instance,
                                   NULL);
    if (!cover.window) return false;
    // Nobody sees it until the picture is in it, and it comes and goes without an animation.
    BOOL on = TRUE, off = FALSE;
    DwmSetWindowAttribute(cover.window, DWMWA_CLOAK, &on, sizeof on);
    DwmSetWindowAttribute(cover.window, DWMWA_TRANSITIONS_FORCEDISABLED, &on, sizeof on);
    if (!(picture.header.flags & FLAG_MAXIMIZED)) {
        // Windows 11 rounds the corners of the app's window. Others do not know this attribute.
        const DWORD corner_preference = 33, rounded = 2; // DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND
        DwmSetWindowAttribute(cover.window, corner_preference, &rounded, sizeof rounded);
    }
    SetWindowPos(cover.window, HWND_TOPMOST, 0, 0, 0, 0,
                 SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
    HDC to = GetDC(cover.window);
    BitBlt(to, 0, 0, cover.width, cover.height, cover.pixels, 0, 0, SRCCOPY);
    ReleaseDC(cover.window, to);
    GdiFlush();
    ValidateRect(cover.window, NULL);
    DwmSetWindowAttribute(cover.window, DWMWA_CLOAK, &off, sizeof off);
    return true;
}

static void handle_messages(void) {
    MSG message;
    while (PeekMessageW(&message, NULL, 0, 0, PM_REMOVE)) DispatchMessageW(&message);
}

/** Tell the app what was clicked on the cover, which it does once it is ready. False if the app is gone. */
static bool pass_clicks_on(HANDLE pipe) {
    for (int i = 0; i < cover.clicks_count; i++) {
        char message[64];
        int length = snprintf(message, sizeof message, "click%c%ld%c%ld%c", 0, cover.clicks[i].x, 0, cover.clicks[i].y, 0);
        // The zero byte that ends the string is the empty string that ends the message.
        if (!write_pipe(pipe, message, (size_t)length + 1)) return false;
    }
    cover.clicks_count = 0;
    return true;
}

/** Keep the cover until the app says its window shows the same, or is gone. */
static void wait_for_app(HANDLE app) {
    ULONGLONG start = GetTickCount64(), end = start + COVER_TIMEOUT_MS;
    HANDLE pipe = INVALID_HANDLE_VALUE;
    while (pipe == INVALID_HANDLE_VALUE) {
        if (GetTickCount64() > start + START_TIMEOUT_MS) return;
        if (MsgWaitForMultipleObjects(1, &app, FALSE, CONNECT_INTERVAL_MS, QS_ALLINPUT) == WAIT_OBJECT_0) return;
        handle_messages();
        pipe = connect_to_app();
    }
    if (!write_pipe(pipe, "cover\0", 7)) return;
    // The app only closes its end, which also ends this.
    char nothing;
    OVERLAPPED closing = {.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL)};
    if (!ReadFile(pipe, &nothing, 1, NULL, &closing) && GetLastError() != ERROR_IO_PENDING) return;
    HANDLE wait[] = {closing.hEvent, app};
    for (ULONGLONG now = GetTickCount64(); now < end; now = GetTickCount64()) {
        handle_messages();
        if (!pass_clicks_on(pipe)) return;
        if (MsgWaitForMultipleObjects(2, wait, FALSE, (DWORD)(end - now), QS_ALLINPUT) != WAIT_OBJECT_0 + 2) return;
    }
}

/** The command line after the program's name, which is in quotes if it has spaces. */
static const wchar_t *after_program(const wchar_t *command) {
    bool quoted = false;
    for (; *command && (quoted || (*command != L' ' && *command != L'\t')); command++) {
        if (*command == L'"') quoted = !quoted;
    }
    while (*command == L' ' || *command == L'\t') command++;
    return command;
}

/** The folder is in the app's data, as Electron finds it. The app names it when it runs this program itself. */
static bool find_folder(void) {
    DWORD length = GetEnvironmentVariableW(L"AETHER_LAUNCHER_FOLDER", folder, PATH_CHARS);
    if (length > 0) {
        SetEnvironmentVariableW(L"AETHER_LAUNCHER_FOLDER", NULL);
        return length < PATH_CHARS;
    }
    const wchar_t rest[] = L"\\Aether\\launcher";
    length = GetEnvironmentVariableW(L"APPDATA", folder, PATH_CHARS);
    if (length == 0 || length + sizeof rest / sizeof *rest > PATH_CHARS) return false;
    wcscat(folder, rest);
    return true;
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, PWSTR arguments, int show) {
    (void)previous;
    (void)arguments;
    (void)show;
    int argc = __argc;
    wchar_t **argv = __wargv;
    given = after_program(GetCommandLineW());
    if (!find_folder()) return run_app() ? 0 : 1;
    if (argc == 2 && !wcscmp(argv[1], L"--keep-key")) return keep_key();
    if (argc == 2 && !wcscmp(argv[1], L"--forget-key")) return forget_key();

    // Switches are for the app itself, such as another profile.
    bool plain = true;
    for (int i = 1; i < argc; i++) plain = plain && argv[i][0] != L'-';
    if (!plain) return run_app() ? 0 : 1;
    enum answer answer = open_running_app(argc, argv);
    if (answer == OPENED) return 0;

    // The app starts first: it needs far longer than the picture.
    HANDLE app = run_app();
    if (!app) return 1;
    // A second instance hands over to the first one by itself, which does more than this program can.
    if (answer == REFUSED) return 0;
    // Places and sizes are in pixels of the screen, on each of them.
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    if (show_cover(instance)) wait_for_app(app);
    return 0;
}
