/*
 * aether-pad: the virtual controllers of remote play on Windows, one per seat, made with the ViGEmBus driver.
 *
 * It speaks the same protocol as the Linux helper (aether-pad.c): Aether starts this program and talks to it over its
 * standard input and output only. Every request is a fixed 16-byte frame: an operation, a seat (2 to 4), and for a
 * state the controller's complete state. Seat 1 stands for the keyboard and mouse of a guest the host gave control,
 * sent with SendInput: Aether opens it only after the host agreed in Aether's own dialog, and it presses only the keys
 * of an ordinary keyboard listed here. The program cannot be asked to open any file or make any other kind of device.
 *
 * Controllers are wired Xbox 360 or DualShock 4 targets on the ViGEm bus. ViGEmBus must be installed; when it is
 * not, the first reply says so (ENOENT) and Aether offers to install it.
 *
 * It keeps controllers safe on its own, as the Linux helper does: when nothing arrives from Aether for DEADLINE_MS it
 * puts every controller at rest and lets go of every key and mouse button, and says so for each one it moved. When Aether goes away (its end of the pipe closes)
 * it removes the controllers and exits. Should it be killed instead, the bus removes them itself as the handle closes.
 *
 * Built with AETHER_PAD_FAKE_BUS, it keeps controllers in memory instead and sends no keyboard or mouse input, so the
 * protocol can be tested without the driver. AETHER_PAD_FAKE_BUS=missing in the environment then makes it report the
 * driver missing.
 */

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <dwmapi.h>
#include <winioctl.h>
#include <initguid.h>
#include <setupapi.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/* The ViGEm headers set struct packing with pshpack1.h and undo it with poppack.h, as the Windows SDK does. Clang
 * warns that the packing changes inside an included file, which -Werror turns into an error. */
#ifdef __clang__
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wpragma-pack"
#endif
#include "ViGEm/km/BusShared.h"
#ifdef __clang__
#pragma clang diagnostic pop
#endif
#include "aether-pointer.h"

#define FRAME_BYTES 16
#define DESK_SEAT 1
#define FIRST_SEAT 2
#define LAST_SEAT 4
#define DEADLINE_MS 500
/* Bus slots are shared with every other ViGEm program: look this far for free ones. */
#define LAST_SERIAL 64

/* The error numbers Aether reads, as the Linux helper reports them. */
#define E_NOENT 2
#define E_IO 5
#define E_ACCES 13
#define E_BUSY 16
#define E_INVAL 22
#define E_PROTO 71

enum { OP_OPEN = 1, OP_STATE = 2, OP_CLOSE = 3, OP_RENEW = 4 };
enum { OP_DESK_OPEN = 5, OP_DESK_KEY = 6, OP_DESK_BUTTON = 7, OP_DESK_MOVE = 8, OP_DESK_WHEEL = 9, OP_DESK_CLOSE = 10 };

/* Key codes as Aether sends them: a scan code, with this bit when it is extended (E0)... */
#define KEY_EXTENDED 0x100
/* ...or a virtual key, for the few keys Windows cannot be sent by scan code. */
#define KEY_VIRTUAL 0x8000
enum { REPLY_READY = 0, REPLY_OPENED = 1, REPLY_FAILED = 2, REPLY_CLOSED = 3, REPLY_RESTED = 4, REPLY_RUMBLE = 5 };

enum { PAD_XBOX360, PAD_DS4 };

/* The wire uses XInput bits plus the touchpad click in its unused bit. */
#define PAD_TOUCHPAD 0x0800

struct pad_state {
    uint16_t buttons;
    int16_t lx, ly, rx, ry;
    uint8_t lt, rt;
};

struct seat {
    /* The controller's slot on the bus, 0 while the seat has none. */
    ULONG serial;
    uint8_t type;
    struct pad_state state;
#ifndef AETHER_PAD_FAKE_BUS
    OVERLAPPED notification;
    union {
        XUSB_REQUEST_NOTIFICATION xbox;
        DS4_REQUEST_NOTIFICATION ds4;
    } motors;
    BOOL notification_pending;
    uint16_t rumble;
#endif
};

static struct seat seats[LAST_SEAT + 1];

/* The keys a guest may press: those of an ordinary keyboard. Aether's own list must match this one. */
static const uint16_t DESK_KEYS[] = {
    0x1, 0x2, 0x3, 0x4, 0x5, 0x6, 0x7, 0x8, 0x9, 0xa, 0xb, 0xc, 0xd, 0xe, 0xf, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15,
    0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28,
    0x29, 0x2a, 0x2b, 0x2c, 0x2d, 0x2e, 0x2f, 0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x3b,
    0x3c, 0x3d, 0x3e, 0x3f, 0x40, 0x41, 0x42, 0x43, 0x44, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e, 0x4f,
    0x50, 0x51, 0x52, 0x53, 0x56, 0x57, 0x58, 0x59, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x6b, 0x6c, 0x6d, 0x6e,
    0x70, 0x73, 0x76, 0x79, 0x7b, 0x7d, 0x7e, 0x11c, 0x11d, 0x120, 0x12e, 0x130, 0x135, 0x137, 0x138, 0x147, 0x148,
    0x149, 0x14b, 0x14d, 0x14f, 0x150, 0x151, 0x152, 0x153, 0x15b, 0x15c, 0x15d, 0x8013, 0x8090,
};
#define DESK_KEY_COUNT (sizeof(DESK_KEYS) / sizeof(DESK_KEYS[0]))

static const uint8_t DESK_BUTTON_BITS[] = {0x01, 0x02, 0x04, 0x08, 0x10};
#define DESK_BUTTON_COUNT (sizeof(DESK_BUTTON_BITS) / sizeof(DESK_BUTTON_BITS[0]))

static struct {
    BOOL open;
    /* Whether each allowed key is held, by its place in DESK_KEYS. */
    uint8_t held[DESK_KEY_COUNT];
    uint8_t buttons;
} desk;
static HANDLE output;
/* Taken while handling a frame or putting controllers at rest: the two happen on different threads. */
static CRITICAL_SECTION lock;
static HANDLE input_ended;
static volatile ULONGLONG last_heard;

static uint16_t read_u16(const uint8_t *bytes) {
    return (uint16_t)(bytes[0] | (bytes[1] << 8));
}

static void reply(uint8_t kind, uint8_t seat, int code) {
    uint8_t out[4] = {kind, seat, (uint8_t)(code & 0xff), (uint8_t)((code >> 8) & 0xff)};
    DWORD written;
    /* Aether reads replies only to show what happened. */
    WriteFile(output, out, sizeof(out), &written, NULL);
}

#if !defined(AETHER_PAD_FAKE_BUS) || defined(AETHER_PAD_TEST_REPORT)
static BYTE ds4_axis(int32_t axis) {
    return axis == 32768 ? 255 : (BYTE)((axis + 32768) / 256);
}

static DS4_REPORT ds4_report(const struct pad_state *state) {
    static const struct { USHORT input, report; } buttons[] = {
        {XUSB_GAMEPAD_A, DS4_BUTTON_CROSS},
        {XUSB_GAMEPAD_B, DS4_BUTTON_CIRCLE},
        {XUSB_GAMEPAD_X, DS4_BUTTON_SQUARE},
        {XUSB_GAMEPAD_Y, DS4_BUTTON_TRIANGLE},
        {XUSB_GAMEPAD_LEFT_SHOULDER, DS4_BUTTON_SHOULDER_LEFT},
        {XUSB_GAMEPAD_RIGHT_SHOULDER, DS4_BUTTON_SHOULDER_RIGHT},
        {XUSB_GAMEPAD_BACK, DS4_BUTTON_SHARE},
        {XUSB_GAMEPAD_START, DS4_BUTTON_OPTIONS},
        {XUSB_GAMEPAD_LEFT_THUMB, DS4_BUTTON_THUMB_LEFT},
        {XUSB_GAMEPAD_RIGHT_THUMB, DS4_BUTTON_THUMB_RIGHT},
    };
    static const DS4_DPAD_DIRECTIONS hats[3][3] = {
        {DS4_BUTTON_DPAD_NORTHWEST, DS4_BUTTON_DPAD_NORTH, DS4_BUTTON_DPAD_NORTHEAST},
        {DS4_BUTTON_DPAD_WEST, DS4_BUTTON_DPAD_NONE, DS4_BUTTON_DPAD_EAST},
        {DS4_BUTTON_DPAD_SOUTHWEST, DS4_BUTTON_DPAD_SOUTH, DS4_BUTTON_DPAD_SOUTHEAST},
    };
    int x = !!(state->buttons & XUSB_GAMEPAD_DPAD_RIGHT) - !!(state->buttons & XUSB_GAMEPAD_DPAD_LEFT);
    int y = !!(state->buttons & XUSB_GAMEPAD_DPAD_DOWN) - !!(state->buttons & XUSB_GAMEPAD_DPAD_UP);

    DS4_REPORT report;
    DS4_REPORT_INIT(&report);
    DS4_SET_DPAD(&report, hats[y + 1][x + 1]);
    for (size_t i = 0; i < sizeof(buttons) / sizeof(buttons[0]); i++)
        if (state->buttons & buttons[i].input) report.wButtons |= buttons[i].report;
    if (state->lt >= 128) report.wButtons |= DS4_BUTTON_TRIGGER_LEFT;
    if (state->rt >= 128) report.wButtons |= DS4_BUTTON_TRIGGER_RIGHT;
    if (state->buttons & XUSB_GAMEPAD_GUIDE) report.bSpecial |= DS4_SPECIAL_BUTTON_PS;
    if (state->buttons & PAD_TOUCHPAD) report.bSpecial |= DS4_SPECIAL_BUTTON_TOUCHPAD;
    report.bTriggerL = state->lt;
    report.bTriggerR = state->rt;
    report.bThumbLX = ds4_axis(state->lx);
    report.bThumbLY = ds4_axis(-(int32_t)state->ly);
    report.bThumbRX = ds4_axis(state->rx);
    report.bThumbRY = ds4_axis(-(int32_t)state->ry);
    return report;
}
#endif

#ifdef AETHER_PAD_FAKE_BUS

static int connect_bus(void) {
    /* GetEnvironmentVariableA rather than getenv, which the Microsoft C runtime marks deprecated. */
    char mode[16];
    DWORD length = GetEnvironmentVariableA("AETHER_PAD_FAKE_BUS", mode, sizeof(mode));
    return length > 0 && length < sizeof(mode) && strcmp(mode, "missing") == 0 ? E_NOENT : 0;
}

static int plug(ULONG *serial, uint8_t type) {
    (void)type;
    static ULONG next = 1;
    *serial = next++;
    return 0;
}

static void unplug(ULONG serial) {
    (void)serial;
}

static void submit(const struct seat *entry, const struct pad_state *state) {
    (void)entry;
    (void)state;
}

static void cancel_notification(struct seat *entry) {
    (void)entry;
}

static void take_notifications(void) {
}

#else

static HANDLE bus = INVALID_HANDLE_VALUE;

static BOOL control(DWORD code, void *request, DWORD size) {
    OVERLAPPED operation = {.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL)};
    if (!operation.hEvent) return FALSE;
    DWORD transferred = 0;
    BOOL ok = DeviceIoControl(bus, code, request, size, NULL, 0, &transferred, &operation);
    if (!ok && GetLastError() == ERROR_IO_PENDING) ok = GetOverlappedResult(bus, &operation, &transferred, TRUE);
    DWORD error = GetLastError();
    CloseHandle(operation.hEvent);
    SetLastError(error);
    return ok;
}

/* Finds the bus and checks it speaks this version of its interface. */
static int connect_bus(void) {
    HDEVINFO set = SetupDiGetClassDevsW(&GUID_DEVINTERFACE_BUSENUM_VIGEM, NULL, NULL,
                                        DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
    if (set == INVALID_HANDLE_VALUE) return E_NOENT;
    int result = E_NOENT;
    SP_DEVICE_INTERFACE_DATA item;
    item.cbSize = sizeof(item);
    for (DWORD index = 0; SetupDiEnumDeviceInterfaces(set, NULL, &GUID_DEVINTERFACE_BUSENUM_VIGEM, index, &item);
         index++) {
        DWORD needed = 0;
        SetupDiGetDeviceInterfaceDetailW(set, &item, NULL, 0, &needed, NULL);
        if (needed < sizeof(SP_DEVICE_INTERFACE_DETAIL_DATA_W)) continue;
        PSP_DEVICE_INTERFACE_DETAIL_DATA_W detail = malloc(needed);
        if (!detail) break;
        detail->cbSize = sizeof(SP_DEVICE_INTERFACE_DETAIL_DATA_W);
        if (SetupDiGetDeviceInterfaceDetailW(set, &item, detail, needed, NULL, NULL)) {
            HANDLE device = CreateFileW(detail->DevicePath, GENERIC_READ | GENERIC_WRITE,
                                        FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING,
                                        FILE_FLAG_OVERLAPPED, NULL);
            if (device == INVALID_HANDLE_VALUE) {
                result = GetLastError() == ERROR_ACCESS_DENIED ? E_ACCES : E_IO;
            } else {
                bus = device;
                VIGEM_CHECK_VERSION version;
                VIGEM_CHECK_VERSION_INIT(&version, VIGEM_COMMON_VERSION);
                if (control(IOCTL_VIGEM_CHECK_VERSION, &version, version.Size)) {
                    free(detail);
                    result = 0;
                    break;
                }
                CloseHandle(device);
                bus = INVALID_HANDLE_VALUE;
                result = E_PROTO;
            }
        }
        free(detail);
    }
    SetupDiDestroyDeviceInfoList(set);
    return result;
}

static void unplug(ULONG serial) {
    VIGEM_UNPLUG_TARGET request;
    VIGEM_UNPLUG_TARGET_INIT(&request, serial);
    control(IOCTL_VIGEM_UNPLUG_TARGET, &request, request.Size);
}

/* Plugs a controller into the first free slot and waits until games can see it. */
static int plug(ULONG *serial, uint8_t type) {
    for (ULONG slot = 1; slot <= LAST_SERIAL; slot++) {
        VIGEM_PLUGIN_TARGET request;
        if (type == PAD_DS4) {
            VIGEM_PLUGIN_TARGET_INIT(&request, slot, DualShock4Wired);
            request.VendorId = 0x054c;
            request.ProductId = 0x05c4;
        } else {
            VIGEM_PLUGIN_TARGET_INIT(&request, slot, Xbox360Wired);
            request.VendorId = 0x045e;
            request.ProductId = 0x028e;
        }
        /* Fails while another program holds the slot. */
        if (!control(IOCTL_VIGEM_PLUGIN_TARGET, &request, request.Size)) continue;
        VIGEM_WAIT_DEVICE_READY ready;
        VIGEM_WAIT_DEVICE_READY_INIT(&ready, slot);
        /* Bus versions before 1.17 do not know this request; their controllers work at once. */
        if (control(IOCTL_VIGEM_WAIT_DEVICE_READY, &ready, ready.Size) ||
            GetLastError() == ERROR_INVALID_PARAMETER) {
            *serial = slot;
            return 0;
        }
        unplug(slot);
        return E_IO;
    }
    return E_BUSY;
}

/* ViGEmClient's notification callback uses this same IOCTL. Keep one overlapped request per seat, so output
 * reports and controller removal are handled under the same lock as input without waiting for a game report. */
static void take_notification(uint8_t seat) {
    struct seat *entry = &seats[seat];
    if (entry->serial == 0) return;
    OVERLAPPED *operation = &entry->notification;
    if (!operation->hEvent) {
        operation->hEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
        if (!operation->hEvent) return;
    }
    DWORD transferred = 0;
    BOOL ok;
    if (entry->notification_pending) {
        ok = GetOverlappedResult(bus, operation, &transferred, FALSE);
        entry->notification_pending = !ok && GetLastError() == ERROR_IO_INCOMPLETE;
    } else {
        DWORD code, size;
        void *request = &entry->motors;
        if (entry->type == PAD_DS4) {
            DS4_REQUEST_NOTIFICATION_INIT(&entry->motors.ds4, entry->serial);
            code = IOCTL_DS4_REQUEST_NOTIFICATION;
            size = entry->motors.ds4.Size;
        } else {
            XUSB_REQUEST_NOTIFICATION_INIT(&entry->motors.xbox, entry->serial);
            code = IOCTL_XUSB_REQUEST_NOTIFICATION;
            size = entry->motors.xbox.Size;
        }
        ok = DeviceIoControl(bus, code, request, size, request, size, &transferred, operation);
        entry->notification_pending = !ok && GetLastError() == ERROR_IO_PENDING;
    }
    if (entry->notification_pending) return;
    uint16_t motors = 0;
    if (ok && entry->type == PAD_DS4 && transferred == sizeof(entry->motors.ds4)) {
        motors = (uint16_t)(entry->motors.ds4.Report.LargeMotor | (entry->motors.ds4.Report.SmallMotor << 8));
    } else if (ok && entry->type == PAD_XBOX360 && transferred == sizeof(entry->motors.xbox)) {
        motors = (uint16_t)(entry->motors.xbox.LargeMotor | (entry->motors.xbox.SmallMotor << 8));
    }
    if (motors != entry->rumble) {
        entry->rumble = motors;
        reply(REPLY_RUMBLE, seat, motors);
    }
}

static void take_notifications(void) {
    for (uint8_t seat = FIRST_SEAT; seat <= LAST_SEAT; seat++) take_notification(seat);
}

static void cancel_notification(struct seat *entry) {
    if (entry->notification_pending) {
        DWORD transferred;
        CancelIoEx(bus, &entry->notification);
        GetOverlappedResult(bus, &entry->notification, &transferred, TRUE);
    }
    if (entry->notification.hEvent) CloseHandle(entry->notification.hEvent);
}

static void submit(const struct seat *entry, const struct pad_state *state) {
    if (entry->type == PAD_DS4) {
        DS4_SUBMIT_REPORT request;
        DS4_SUBMIT_REPORT_INIT(&request, entry->serial);
        request.Report = ds4_report(state);
        control(IOCTL_DS4_SUBMIT_REPORT, &request, request.Size);
        return;
    }
    XUSB_SUBMIT_REPORT request;
    XUSB_SUBMIT_REPORT_INIT(&request, entry->serial);
    request.Report.wButtons = state->buttons & ~PAD_TOUCHPAD;
    request.Report.bLeftTrigger = state->lt;
    request.Report.bRightTrigger = state->rt;
    /* XInput, like Aether, reports up as positive. */
    request.Report.sThumbLX = state->lx;
    request.Report.sThumbLY = state->ly;
    request.Report.sThumbRX = state->rx;
    request.Report.sThumbRY = state->ry;
    control(IOCTL_XUSB_SUBMIT_REPORT, &request, request.Size);
}

#endif

#ifdef AETHER_PAD_FAKE_BUS
static void send_inputs(INPUT *inputs, UINT count) {
    (void)inputs;
    (void)count;
}
#else
static void send_inputs(INPUT *inputs, UINT count) {
    /* Windows refuses input for windows of programs running as administrator; nothing else can be done about it. */
    SendInput(count, inputs, sizeof(INPUT));
}
#endif

static int desk_key_index(uint16_t code) {
    for (size_t i = 0; i < DESK_KEY_COUNT; i++)
        if (DESK_KEYS[i] == code) return (int)i;
    return -1;
}

static void send_key(uint16_t code, BOOL down) {
    INPUT input;
    memset(&input, 0, sizeof(input));
    input.type = INPUT_KEYBOARD;
    if (code & KEY_VIRTUAL) {
        input.ki.wVk = (WORD)(code & 0xff);
    } else {
        input.ki.wScan = (WORD)(code & 0xff);
        input.ki.dwFlags = KEYEVENTF_SCANCODE | ((code & KEY_EXTENDED) ? KEYEVENTF_EXTENDEDKEY : 0);
    }
    if (!down) input.ki.dwFlags |= KEYEVENTF_KEYUP;
    send_inputs(&input, 1);
}

static void send_button(uint8_t bit, BOOL down) {
    INPUT input;
    memset(&input, 0, sizeof(input));
    input.type = INPUT_MOUSE;
    switch (bit) {
    case 0x01: input.mi.dwFlags = down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP; break;
    case 0x02: input.mi.dwFlags = down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP; break;
    case 0x04: input.mi.dwFlags = down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP; break;
    case 0x08:
    case 0x10:
        input.mi.dwFlags = down ? MOUSEEVENTF_XDOWN : MOUSEEVENTF_XUP;
        input.mi.mouseData = bit == 0x08 ? XBUTTON1 : XBUTTON2;
        break;
    default: return;
    }
    send_inputs(&input, 1);
}

static void desk_key(uint16_t code, BOOL down) {
    int index = desk_key_index(code);
    if (!desk.open || index < 0 || desk.held[index] == (down ? 1 : 0)) return;
    desk.held[index] = down ? 1 : 0;
    send_key(code, down);
}

static void desk_button(uint8_t bit, BOOL down) {
    for (size_t i = 0; desk.open && i < DESK_BUTTON_COUNT; i++) {
        if (DESK_BUTTON_BITS[i] != bit || !!(desk.buttons & bit) == !!down) continue;
        if (down) desk.buttons |= bit;
        else desk.buttons &= (uint8_t)~bit;
        send_button(bit, down);
    }
}

static void desk_move(int16_t dx, int16_t dy) {
    if (!desk.open) return;
    INPUT input;
    memset(&input, 0, sizeof(input));
    input.type = INPUT_MOUSE;
    input.mi.dx = dx;
    input.mi.dy = dy;
    input.mi.dwFlags = MOUSEEVENTF_MOVE;
    send_inputs(&input, 1);
}

static struct {
    HWND window;
    HMONITOR monitor;
    DWORD pid;
    BOOL configured;
    BOOL absolute_ok;
    int status;
    HCURSOR cursor;
    ULONGLONG polled_at;
} pointer;

static void pointer_source(const uint8_t *payload) {
    memset(&pointer, 0, sizeof(pointer));
    pointer.status = -1;
    pointer.configured = payload[0] != 0;
    if (payload[0] == SOURCE_WINDOW) {
        pointer.window = (HWND)(uintptr_t)pointer_id(payload + 1);
        GetWindowThreadProcessId(pointer.window, &pointer.pid);
    } else if (payload[0] == SOURCE_WINDOWS_MONITOR) {
        POINT point;
        memcpy(&point, payload + 1, sizeof(point));
        pointer.monitor = MonitorFromPoint(point, MONITOR_DEFAULTTONULL);
    }
}

static BOOL pointer_geometry(RECT *rect) {
    if (pointer.window) {
        DWORD pid = 0;
        GetWindowThreadProcessId(pointer.window, &pid);
        if (!pid || pid != pointer.pid || IsIconic(pointer.window)) return FALSE;
        return SUCCEEDED(DwmGetWindowAttribute(pointer.window, DWMWA_EXTENDED_FRAME_BOUNDS, rect, sizeof(*rect))) ||
               GetWindowRect(pointer.window, rect);
    }
    MONITORINFO info = {.cbSize = sizeof(info)};
    if (!pointer.monitor || !GetMonitorInfoW(pointer.monitor, &info)) return FALSE;
    *rect = info.rcMonitor;
    return TRUE;
}

static void pointer_move(uint16_t x, uint16_t y) {
    RECT surface;
    pointer.absolute_ok = FALSE;
    if (!desk.open || !pointer_geometry(&surface)) return;
    int ax = pointer_axis(x, surface.left, surface.right - surface.left,
                          GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_CXVIRTUALSCREEN));
    int ay = pointer_axis(y, surface.top, surface.bottom - surface.top,
                          GetSystemMetrics(SM_YVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN));
    if (ax < 0 || ay < 0) return;
    INPUT input = {.type = INPUT_MOUSE};
    input.mi.dx = ax;
    input.mi.dy = ay;
    input.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    send_inputs(&input, 1);
    pointer.absolute_ok = TRUE;
}

/* Drawing on two backgrounds also recovers the mask of legacy monochrome cursors. */
static BOOL cursor_pixels(HCURSOR cursor, int width, int height, int background, uint8_t *pixels) {
    HDC display = GetDC(NULL);
    if (!display) return FALSE;
    HDC dc = CreateCompatibleDC(display);
    HBITMAP bmp = CreateCompatibleBitmap(display, width, height);
    BOOL ok = FALSE;
    if (dc && bmp) {
        HGDIOBJ old = SelectObject(dc, bmp);
        RECT bounds = {0, 0, width, height};
        FillRect(dc, &bounds, GetStockObject(background));
        BOOL drawn = DrawIconEx(dc, 0, 0, cursor, width, height, 0, NULL, DI_NORMAL);
        SelectObject(dc, old);
        BITMAPINFO info = {.bmiHeader = {
            .biSize = sizeof(BITMAPINFOHEADER), .biWidth = width, .biHeight = -height,
            .biPlanes = 1, .biBitCount = 32, .biCompression = BI_RGB,
        }};
        ok = drawn && GetDIBits(dc, bmp, 0, (UINT)height, pixels, &info, DIB_RGB_COLORS) == height;
    }
    if (bmp) DeleteObject(bmp);
    if (dc) DeleteDC(dc);
    ReleaseDC(NULL, display);
    return ok;
}

static size_t cursor_image(HCURSOR cursor, uint8_t *payload) {
    ICONINFO icon;
    if (!cursor || !GetIconInfo(cursor, &icon)) return 1;
    BITMAP bounds;
    HBITMAP bitmap = icon.hbmColor ? icon.hbmColor : icon.hbmMask;
    BOOL valid = GetObjectW(bitmap, sizeof(bounds), &bounds) == sizeof(bounds);
    if (icon.hbmColor) DeleteObject(icon.hbmColor);
    if (icon.hbmMask) DeleteObject(icon.hbmMask);
    if (!valid) return 1;
    int w = bounds.bmWidth, h = icon.hbmColor ? bounds.bmHeight : bounds.bmHeight / 2;
    if (w <= 0 || h <= 0 || w > CURSOR_LIMIT || h > CURSOR_LIMIT ||
        icon.xHotspot >= (DWORD)w || icon.yHotspot >= (DWORD)h) return 1;
    uint8_t *black = payload + CURSOR_HEADER;
    uint8_t white[CURSOR_LIMIT * CURSOR_LIMIT * 4];
    if (!cursor_pixels(cursor, w, h, BLACK_BRUSH, black) ||
        !cursor_pixels(cursor, w, h, WHITE_BRUSH, white)) return 1;
    payload[1] = (uint8_t)w;
    payload[2] = (uint8_t)h;
    payload[3] = (uint8_t)icon.xHotspot;
    payload[4] = (uint8_t)icon.yHotspot;
    size_t size = (size_t)w * h * 4;
    for (size_t i = 0; i < size; i += 4) {
        int alpha = 255 - (white[i] - black[i]);
        black[i + 3] = (uint8_t)(alpha <= 255 ? alpha : 255);
    }
    return CURSOR_HEADER + size;
}

static void pointer_cursor(void) {
    ULONGLONG now = GetTickCount64();
    if (!desk.open || !pointer.configured || now - pointer.polled_at < 50) return;
    pointer.polled_at = now;
    RECT surface;
    CURSORINFO info = {.cbSize = sizeof(info)};
    int status = CURSOR_UNAVAILABLE;
    if (pointer_geometry(&surface) && GetCursorInfo(&info)) {
        status = info.flags & CURSOR_SHOWING ? CURSOR_VISIBLE : CURSOR_HIDDEN;
    }
    HCURSOR shape = status == CURSOR_VISIBLE ? info.hCursor : NULL;
    if (status == pointer.status && shape == pointer.cursor) return;
    pointer.status = status;
    pointer.cursor = shape;
    uint8_t cursor[CURSOR_HEADER + CURSOR_LIMIT * CURSOR_LIMIT * 4] = {(uint8_t)status};
    size_t length = shape ? cursor_image(shape, cursor) : 1;
    reply(REPLY_CURSOR, DESK_SEAT, (int)length);
    DWORD written;
    WriteFile(output, cursor, (DWORD)length, &written, NULL);
}

static void desk_wheel(int16_t wheel, int16_t hwheel) {
    if (!desk.open) return;
    INPUT inputs[2];
    UINT count = 0;
    memset(inputs, 0, sizeof(inputs));
    if (wheel) {
        inputs[count].type = INPUT_MOUSE;
        inputs[count].mi.dwFlags = MOUSEEVENTF_WHEEL;
        inputs[count].mi.mouseData = (DWORD)(int32_t)wheel;
        count++;
    }
    if (hwheel) {
        inputs[count].type = INPUT_MOUSE;
        inputs[count].mi.dwFlags = MOUSEEVENTF_HWHEEL;
        inputs[count].mi.mouseData = (DWORD)(int32_t)hwheel;
        count++;
    }
    if (count) send_inputs(inputs, count);
}

/* Lets go of every key and button. Returns whether anything was held. */
static BOOL desk_release(void) {
    if (!desk.open) return FALSE;
    BOOL any = FALSE;
    for (size_t i = 0; i < DESK_KEY_COUNT; i++) {
        if (!desk.held[i]) continue;
        desk.held[i] = 0;
        send_key(DESK_KEYS[i], FALSE);
        any = TRUE;
    }
    for (size_t i = 0; i < DESK_BUTTON_COUNT; i++) {
        if (!(desk.buttons & DESK_BUTTON_BITS[i])) continue;
        send_button(DESK_BUTTON_BITS[i], FALSE);
        any = TRUE;
    }
    desk.buttons = 0;
    return any;
}

static void close_desk(void) {
    desk_release();
    desk.open = FALSE;
    pointer.configured = FALSE;
}

static void handle_desk(const uint8_t *frame) {
    switch (frame[0]) {
    case OP_DESK_OPEN:
        desk.open = TRUE;
        reply(REPLY_OPENED, DESK_SEAT, 0);
        return;
    case OP_DESK_KEY:
        desk_key(read_u16(frame + 2), frame[4] != 0);
        return;
    case OP_DESK_SOURCE:
        if (desk.open) pointer_source(frame + 2);
        return;
    case OP_DESK_ABSOLUTE:
        pointer_move(read_u16(frame + 2), read_u16(frame + 4));
        return;
    case OP_DESK_BUTTON:
        if (frame[3] && frame[4] && !pointer.absolute_ok) return;
        desk_button(frame[2], frame[3] != 0);
        return;
    case OP_DESK_MOVE:
        desk_move((int16_t)read_u16(frame + 2), (int16_t)read_u16(frame + 4));
        return;
    case OP_DESK_WHEEL:
        if (frame[6] && !pointer.absolute_ok) return;
        desk_wheel((int16_t)read_u16(frame + 2), (int16_t)read_u16(frame + 4));
        return;
    case OP_DESK_CLOSE:
        close_desk();
        reply(REPLY_CLOSED, DESK_SEAT, 0);
        return;
    default:
        reply(REPLY_FAILED, DESK_SEAT, E_INVAL);
    }
}

static void close_pad(uint8_t seat) {
    struct seat *entry = &seats[seat];
    if (entry->serial == 0) return;
    struct pad_state rest;
    memset(&rest, 0, sizeof(rest));
    submit(entry, &rest);
    unplug(entry->serial);
    cancel_notification(entry);
    memset(entry, 0, sizeof(*entry));
}

static int parse_state(const uint8_t *bytes, struct pad_state *state) {
    state->buttons = read_u16(bytes);
    if (read_u16(bytes + 12) != 0) return -1;
    state->lx = (int16_t)read_u16(bytes + 2);
    state->ly = (int16_t)read_u16(bytes + 4);
    state->rx = (int16_t)read_u16(bytes + 6);
    state->ry = (int16_t)read_u16(bytes + 8);
    state->lt = bytes[10];
    state->rt = bytes[11];
    return 0;
}

static void handle(const uint8_t *frame) {
    uint8_t op = frame[0], seat = frame[1];
    if (op == OP_RENEW) return;
    if (seat == DESK_SEAT) {
        handle_desk(frame);
        return;
    }
    if (seat < FIRST_SEAT || seat > LAST_SEAT) {
        reply(REPLY_FAILED, seat, E_INVAL);
        return;
    }
    struct seat *entry = &seats[seat];
    switch (op) {
    case OP_OPEN: {
        if (entry->serial != 0) {
            reply(REPLY_OPENED, seat, 0);
            return;
        }
        if (frame[2] > PAD_DS4) {
            reply(REPLY_FAILED, seat, E_INVAL);
            return;
        }
        entry->type = frame[2];
        int error = plug(&entry->serial, entry->type);
        if (error != 0) {
            entry->serial = 0;
            reply(REPLY_FAILED, seat, error);
            return;
        }
        memset(&entry->state, 0, sizeof(entry->state));
        submit(entry, &entry->state);
        reply(REPLY_OPENED, seat, 0);
        return;
    }
    case OP_STATE: {
        struct pad_state state;
        if (entry->serial == 0 || parse_state(frame + 2, &state) < 0) return;
        entry->state = state;
        submit(entry, &state);
        return;
    }
    case OP_CLOSE:
        close_pad(seat);
        reply(REPLY_CLOSED, seat, 0);
        return;
    default:
        reply(REPLY_FAILED, seat, E_INVAL);
    }
}

static void rest_all(void) {
    for (int seat = FIRST_SEAT; seat <= LAST_SEAT; seat++) {
        struct seat *entry = &seats[seat];
        if (entry->serial == 0) continue;
        struct pad_state rest;
        memset(&rest, 0, sizeof(rest));
        if (memcmp(&entry->state, &rest, sizeof(rest)) == 0) continue;
        entry->state = rest;
        submit(entry, &rest);
        reply(REPLY_RESTED, (uint8_t)seat, 0);
    }
    if (desk_release()) reply(REPLY_RESTED, DESK_SEAT, 0);
}

/* Reads frames until Aether's end of the pipe closes. A pipe read cannot wait with a timeout, hence its own thread. */
static DWORD WINAPI read_frames(LPVOID unused) {
    (void)unused;
    HANDLE source = GetStdHandle(STD_INPUT_HANDLE);
    uint8_t buffer[FRAME_BYTES];
    DWORD filled = 0;
    for (;;) {
        DWORD got = 0;
        if (!ReadFile(source, buffer + filled, FRAME_BYTES - filled, &got, NULL) || got == 0) break;
        filled += got;
        if (filled < FRAME_BYTES) continue;
        EnterCriticalSection(&lock);
        handle(buffer);
        last_heard = GetTickCount64();
        LeaveCriticalSection(&lock);
        filled = 0;
    }
    SetEvent(input_ended);
    return 0;
}

int main(void) {
    /* A crash must not leave a dialog on the host's screen; Aether notices the helper went. */
    SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
    output = GetStdHandle(STD_OUTPUT_HANDLE);
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

    /* Tell Aether at once whether controllers can be made here, so it can say why not before anyone asks. */
    int error = connect_bus();
    reply(REPLY_READY, 0, error);
    if (error != 0) return 1;

    InitializeCriticalSection(&lock);
    input_ended = CreateEventW(NULL, TRUE, FALSE, NULL);
    last_heard = GetTickCount64();
    HANDLE reader = input_ended ? CreateThread(NULL, 0, read_frames, NULL, 0, NULL) : NULL;
    if (!reader) return 1;
    CloseHandle(reader);

    for (;;) {
        ULONGLONG quiet = GetTickCount64() - last_heard;
        /* Past the deadline nothing is due until Aether speaks again: wake up only to look. */
        DWORD wait = quiet < DEADLINE_MS ? (DWORD)(DEADLINE_MS - quiet) : 100;
        if (wait > 16) wait = 16;
        if (WaitForSingleObject(input_ended, wait) == WAIT_OBJECT_0) break;
        EnterCriticalSection(&lock);
        if (GetTickCount64() - last_heard >= DEADLINE_MS) rest_all();
        take_notifications();
        pointer_cursor();
        LeaveCriticalSection(&lock);
    }
    EnterCriticalSection(&lock);
    for (int seat = FIRST_SEAT; seat <= LAST_SEAT; seat++) close_pad((uint8_t)seat);
    close_desk();
    return 0;
}
