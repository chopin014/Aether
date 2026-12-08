/*
 * aether-pad: the virtual controllers of remote play on Windows, one per seat, made with the ViGEmBus driver.
 *
 * It speaks the same protocol as the Linux helper (aether-pad.c): Aether starts this program and talks to it over its
 * standard input and output only. Every request is a fixed 16-byte frame: an operation, a seat (2 to 4), and for a
 * state the controller's complete state. The program cannot be asked to open any file, make any other kind of device
 * or send keyboard or mouse input.
 *
 * Controllers are wired Xbox 360 controllers on the ViGEm bus, which Windows' own driver and XInput then serve to games
 * like real ones. ViGEmBus must be installed; when it is not, the first reply says so (ENOENT) and Aether offers to
 * install it.
 *
 * It keeps controllers safe on its own, as the Linux helper does: when nothing arrives from Aether for DEADLINE_MS it
 * puts every controller at rest and says so for each one it moved. When Aether goes away (its end of the pipe closes)
 * it removes the controllers and exits. Should it be killed instead, the bus removes them itself as the handle closes.
 *
 * Built with AETHER_PAD_FAKE_BUS, it keeps controllers in memory instead, so the protocol can be tested without the
 * driver. AETHER_PAD_FAKE_BUS=missing in the environment then makes it report the driver missing.
 */

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winioctl.h>
#include <initguid.h>
#include <setupapi.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "ViGEm/km/BusShared.h"

#define FRAME_BYTES 16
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
enum { REPLY_READY = 0, REPLY_OPENED = 1, REPLY_FAILED = 2, REPLY_CLOSED = 3, REPLY_RESTED = 4 };

/* XInput button bits, as Aether sends them and as the bus takes them. */
#define KNOWN_BUTTONS 0xF7FF

struct pad_state {
    uint16_t buttons;
    int16_t lx, ly, rx, ry;
    uint8_t lt, rt;
};

struct seat {
    /* The controller's slot on the bus, 0 while the seat has none. */
    ULONG serial;
    struct pad_state state;
};

static struct seat seats[LAST_SEAT + 1];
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

#ifdef AETHER_PAD_FAKE_BUS

static int connect_bus(void) {
    const char *mode = getenv("AETHER_PAD_FAKE_BUS");
    return mode && strcmp(mode, "missing") == 0 ? E_NOENT : 0;
}

static int plug(ULONG *serial) {
    static ULONG next = 1;
    *serial = next++;
    return 0;
}

static void unplug(ULONG serial) {
    (void)serial;
}

static void submit(ULONG serial, const struct pad_state *state) {
    (void)serial;
    (void)state;
}

#else

static HANDLE bus = INVALID_HANDLE_VALUE;

static BOOL control(DWORD code, void *request, DWORD size) {
    DWORD transferred = 0;
    return DeviceIoControl(bus, code, request, size, NULL, 0, &transferred, NULL);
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
                                        FILE_ATTRIBUTE_NORMAL, NULL);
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
static int plug(ULONG *serial) {
    for (ULONG slot = 1; slot <= LAST_SERIAL; slot++) {
        VIGEM_PLUGIN_TARGET request;
        VIGEM_PLUGIN_TARGET_INIT(&request, slot, Xbox360Wired);
        request.VendorId = 0x045e;
        request.ProductId = 0x028e;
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

static void submit(ULONG serial, const struct pad_state *state) {
    XUSB_SUBMIT_REPORT request;
    XUSB_SUBMIT_REPORT_INIT(&request, serial);
    request.Report.wButtons = state->buttons;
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

static void close_pad(uint8_t seat) {
    struct seat *entry = &seats[seat];
    if (entry->serial == 0) return;
    struct pad_state rest;
    memset(&rest, 0, sizeof(rest));
    submit(entry->serial, &rest);
    unplug(entry->serial);
    entry->serial = 0;
    memset(&entry->state, 0, sizeof(entry->state));
}

static int parse_state(const uint8_t *bytes, struct pad_state *state) {
    state->buttons = read_u16(bytes);
    if ((state->buttons & ~KNOWN_BUTTONS) != 0 || read_u16(bytes + 12) != 0) return -1;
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
        int error = plug(&entry->serial);
        if (error != 0) {
            entry->serial = 0;
            reply(REPLY_FAILED, seat, error);
            return;
        }
        memset(&entry->state, 0, sizeof(entry->state));
        submit(entry->serial, &entry->state);
        reply(REPLY_OPENED, seat, 0);
        return;
    }
    case OP_STATE: {
        struct pad_state state;
        if (entry->serial == 0 || parse_state(frame + 2, &state) < 0) return;
        entry->state = state;
        submit(entry->serial, &state);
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
        submit(entry->serial, &rest);
        reply(REPLY_RESTED, (uint8_t)seat, 0);
    }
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
        if (wait > 100) wait = 100;
        if (WaitForSingleObject(input_ended, wait) == WAIT_OBJECT_0) break;
        EnterCriticalSection(&lock);
        if (GetTickCount64() - last_heard >= DEADLINE_MS) rest_all();
        LeaveCriticalSection(&lock);
    }
    EnterCriticalSection(&lock);
    for (int seat = FIRST_SEAT; seat <= LAST_SEAT; seat++) close_pad((uint8_t)seat);
    return 0;
}
