/*
 * aether-pad: the virtual controllers of remote play on Linux, one per seat, made with uinput.
 *
 * Aether starts this program and talks to it over its standard input and output; it has no other way in. Every
 * request is a fixed 16-byte frame: an operation, a seat (2 to 4), and for a state the controller's complete state.
 * Seat 1 stands for the keyboard and mouse of a guest the host gave control: Aether opens them only after the host
 * agreed in Aether's own dialog, and they can press only the keys of an ordinary keyboard listed here, never power or
 * sleep keys. The program cannot be asked to open any file or make any other kind of device.
 *
 * Controllers use the device IDs and input layouts of a wired Xbox 360 controller or DualShock 4.
 *
 * It keeps controllers safe on its own: when nothing arrives from Aether for DEADLINE_MS it puts every controller at
 * rest and lets go of every key and mouse button, and says so for each one it moved, so Aether applies the next state
 * even if it is the one it sent before.
 * When Aether goes away (its end of the pipe closes) it exits, which removes the controllers.
 */

#include <errno.h>
#include <fcntl.h>
#include <linux/input.h>
#include <linux/uinput.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <time.h>
#include <unistd.h>

#include "aether-pointer.h"

#ifdef AETHER_PAD_X11
#include <dlfcn.h>
#include <X11/Xlib.h>
#include <X11/extensions/Xfixes.h>
#include <X11/extensions/Xrandr.h>
#endif

#define FRAME_BYTES 16
#define DESK_SEAT 1
#define FIRST_SEAT 2
#define LAST_SEAT 4
#define DEADLINE_MS 500
#define WHEEL_NOTCH 120
#define FF_SLOTS 16

enum { OP_OPEN = 1, OP_STATE = 2, OP_CLOSE = 3, OP_RENEW = 4 };
enum { OP_DESK_OPEN = 5, OP_DESK_KEY = 6, OP_DESK_BUTTON = 7, OP_DESK_MOVE = 8, OP_DESK_WHEEL = 9, OP_DESK_CLOSE = 10 };
enum { REPLY_READY = 0, REPLY_OPENED = 1, REPLY_FAILED = 2, REPLY_CLOSED = 3, REPLY_RESTED = 4, REPLY_RUMBLE = 5 };

enum { PAD_XBOX360, PAD_DS4 };

/* XInput button bits, as Aether sends them, plus a bit for the touchpad click. */
enum {
    PAD_UP = 0x0001,
    PAD_DOWN = 0x0002,
    PAD_LEFT = 0x0004,
    PAD_RIGHT = 0x0008,
    PAD_START = 0x0010,
    PAD_BACK = 0x0020,
    PAD_LEFT_STICK = 0x0040,
    PAD_RIGHT_STICK = 0x0080,
    PAD_LEFT_SHOULDER = 0x0100,
    PAD_RIGHT_SHOULDER = 0x0200,
    PAD_GUIDE = 0x0400,
    PAD_TOUCHPAD = 0x0800,
    PAD_A = 0x1000,
    PAD_B = 0x2000,
    PAD_X = 0x4000,
    PAD_Y = 0x8000,
};

struct pad_state {
    uint16_t buttons;
    int16_t lx, ly, rx, ry;
    uint8_t lt, rt;
};

static const struct {
    uint16_t bit;
    uint16_t code;
} BUTTONS[] = {
    {PAD_A, BTN_SOUTH},          {PAD_B, BTN_EAST},           {PAD_X, BTN_X},           {PAD_Y, BTN_Y},
    {PAD_LEFT_SHOULDER, BTN_TL}, {PAD_RIGHT_SHOULDER, BTN_TR}, {PAD_BACK, BTN_SELECT},   {PAD_START, BTN_START},
    {PAD_GUIDE, BTN_MODE},       {PAD_LEFT_STICK, BTN_THUMBL}, {PAD_RIGHT_STICK, BTN_THUMBR},
};
#define BUTTON_COUNT (sizeof(BUTTONS) / sizeof(BUTTONS[0]))

struct rumble_effect {
    struct ff_effect effect;
    int64_t starts;
    int64_t ends;
    int remaining;
};

struct seat {
    int fd;
    uint8_t type;
    struct pad_state state;
    struct rumble_effect effects[FF_SLOTS];
    uint16_t rumble;
};

static struct seat seats[LAST_SEAT + 1];

/* The keys a guest may press: those of an ordinary keyboard. Aether's own list must match this one. */
static const uint16_t DESK_KEYS[] = {
    1,   2,   3,   4,   5,   6,   7,   8,   9,   10,  11,  12,  13,  14,  15,  16,  17,  18,  19,  20,  21,  22,
    23,  24,  25,  26,  27,  28,  29,  30,  31,  32,  33,  34,  35,  36,  37,  38,  39,  40,  41,  42,  43,  44,
    45,  46,  47,  48,  49,  50,  51,  52,  53,  54,  55,  56,  57,  58,  59,  60,  61,  62,  63,  64,  65,  66,
    67,  68,  69,  70,  71,  72,  73,  74,  75,  76,  77,  78,  79,  80,  81,  82,  83,  86,  87,  88,  89,  92,
    93,  94,  96,  97,  98,  99,  100, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 113, 114, 115, 117, 119,
    121, 124, 125, 126, 127, 183, 184, 185, 186, 187, 188, 189, 190, 191, 192, 193, 194,
};
#define DESK_KEY_COUNT (sizeof(DESK_KEYS) / sizeof(DESK_KEYS[0]))

static const struct {
    uint8_t bit;
    uint16_t code;
} DESK_BUTTONS[] = {{0x01, BTN_LEFT}, {0x02, BTN_RIGHT}, {0x04, BTN_MIDDLE}, {0x08, BTN_SIDE}, {0x10, BTN_EXTRA}};
#define DESK_BUTTON_COUNT (sizeof(DESK_BUTTONS) / sizeof(DESK_BUTTONS[0]))

static struct {
    int fd;
    /* Keys held, by code: bit (code % 8) of byte (code / 8). */
    uint8_t held[32];
    uint8_t buttons;
    uint8_t absolute_buttons;
    /* Wheel turning not yet a whole notch, in 120ths. */
    int32_t wheel_rest, hwheel_rest;
} desk = {.fd = -1};

static int is_desk_key(uint16_t code) {
    for (size_t i = 0; i < DESK_KEY_COUNT; i++)
        if (DESK_KEYS[i] == code) return 1;
    return 0;
}

static uint16_t read_u16(const uint8_t *bytes) {
    return (uint16_t)(bytes[0] | (bytes[1] << 8));
}

static int64_t now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

static void reply(uint8_t kind, uint8_t seat, int code) {
    uint8_t out[4] = {kind, seat, (uint8_t)(code & 0xff), (uint8_t)((code >> 8) & 0xff)};
    /* Each reply fits in one pipe write, alongside the other seats' replies. */
    ssize_t written = write(STDOUT_FILENO, out, sizeof(out));
    (void)written;
}

/* Advance finite effects and mix concurrent effects, like the kernel's memoryless rumble driver. */
static int update_rumble(uint8_t seat, int64_t now) {
    struct seat *entry = &seats[seat];
    uint32_t strong = 0, weak = 0;
    int scheduled = 0;
    for (size_t i = 0; i < FF_SLOTS; i++) {
        struct rumble_effect *slot = &entry->effects[i];
        int length = slot->effect.replay.length;
        if (slot->remaining && length && now >= slot->ends) {
            int period = length + slot->effect.replay.delay;
            int64_t elapsed = 1 + (now - slot->ends) / period;
            if (elapsed >= slot->remaining) {
                slot->remaining = 0;
            } else {
                slot->remaining -= (int)elapsed;
                slot->starts += elapsed * period;
                slot->ends += elapsed * period;
            }
        }
        if (!slot->remaining) continue;
        scheduled |= length != 0 || now < slot->starts;
        if (now < slot->starts) continue;
        strong += slot->effect.u.rumble.strong_magnitude;
        weak += slot->effect.u.rumble.weak_magnitude;
    }
    if (strong > UINT16_MAX) strong = UINT16_MAX;
    if (weak > UINT16_MAX) weak = UINT16_MAX;
    uint16_t motors = (uint16_t)(((strong + 128) / 257) | (((weak + 128) / 257) << 8));
    if (motors != entry->rumble) {
        entry->rumble = motors;
        reply(REPLY_RUMBLE, seat, motors);
    }
    return scheduled;
}

static void take_rumble(uint8_t seat) {
    struct seat *entry = &seats[seat];
    struct input_event event;
    /* Bound each drain so a game sending frequent updates cannot hold up input. */
    for (int i = 0; i < 32 && read(entry->fd, &event, sizeof(event)) == sizeof(event); i++) {
        if (event.type == EV_UINPUT && event.code == UI_FF_UPLOAD) {
            struct uinput_ff_upload upload = {.request_id = event.value};
            if (ioctl(entry->fd, UI_BEGIN_FF_UPLOAD, &upload) < 0) continue;
            int id = upload.effect.id;
            if (id >= 0 && id < FF_SLOTS && upload.effect.type == FF_RUMBLE) {
                struct rumble_effect *slot = &entry->effects[id];
                slot->effect = upload.effect;
                slot->starts = now_ms() + slot->effect.replay.delay;
                slot->ends = slot->starts + slot->effect.replay.length;
                upload.retval = 0;
            } else {
                upload.retval = -EINVAL;
            }
            ioctl(entry->fd, UI_END_FF_UPLOAD, &upload);
        } else if (event.type == EV_UINPUT && event.code == UI_FF_ERASE) {
            struct uinput_ff_erase erase = {.request_id = event.value};
            if (ioctl(entry->fd, UI_BEGIN_FF_ERASE, &erase) < 0) continue;
            if (erase.effect_id < FF_SLOTS) {
                memset(&entry->effects[erase.effect_id], 0, sizeof(entry->effects[erase.effect_id]));
                erase.retval = 0;
            } else {
                erase.retval = -EINVAL;
            }
            ioctl(entry->fd, UI_END_FF_ERASE, &erase);
        } else if (event.type == EV_FF && event.code < FF_SLOTS) {
            struct rumble_effect *slot = &entry->effects[event.code];
            if (slot->effect.type != FF_RUMBLE) continue;
            slot->remaining = event.value > 0 ? event.value : 0;
            slot->starts = now_ms() + slot->effect.replay.delay;
            slot->ends = slot->starts + slot->effect.replay.length;
        }
    }
}

static int emit(int fd, uint16_t type, uint16_t code, int32_t value) {
    struct input_event event;
    memset(&event, 0, sizeof(event));
    event.type = type;
    event.code = code;
    event.value = value;
    return write(fd, &event, sizeof(event)) == (ssize_t)sizeof(event) ? 0 : -1;
}

static int set_axis(int fd, uint16_t code, int32_t min, int32_t max, int32_t fuzz, int32_t flat, int32_t value) {
    struct uinput_abs_setup abs;
    memset(&abs, 0, sizeof(abs));
    abs.code = code;
    abs.absinfo.value = value;
    abs.absinfo.minimum = min;
    abs.absinfo.maximum = max;
    abs.absinfo.fuzz = fuzz;
    abs.absinfo.flat = flat;
    if (ioctl(fd, UI_SET_ABSBIT, code) < 0) return -1;
    return ioctl(fd, UI_ABS_SETUP, &abs);
}

/* The kernel's Xbox 360 driver reports up as negative; the y axes are inverted the way it inverts them. */
static int32_t flip(int16_t value) {
    return ~(int32_t)value;
}

/* The two drivers swap the Linux codes for the upper and left face buttons. */
static uint16_t button_code(size_t index, uint8_t type) {
    if (type == PAD_DS4 && BUTTONS[index].bit == PAD_X) return BTN_WEST;
    if (type == PAD_DS4 && BUTTONS[index].bit == PAD_Y) return BTN_NORTH;
    return BUTTONS[index].code;
}

static int32_t stick_value(int16_t value, uint8_t type, int vertical) {
    if (type == PAD_XBOX360) return vertical ? flip(value) : value;
    int32_t axis = vertical ? -(int32_t)value : value;
    return axis == 32768 ? 255 : (axis + 32768) / 256;
}

static void write_state(const struct seat *entry, const struct pad_state *state) {
    int fd = entry->fd;
    for (size_t i = 0; i < BUTTON_COUNT; i++) {
        emit(fd, EV_KEY, button_code(i, entry->type), (state->buttons & BUTTONS[i].bit) ? 1 : 0);
    }
    emit(fd, EV_ABS, ABS_X, stick_value(state->lx, entry->type, 0));
    emit(fd, EV_ABS, ABS_Y, stick_value(state->ly, entry->type, 1));
    emit(fd, EV_ABS, ABS_RX, stick_value(state->rx, entry->type, 0));
    emit(fd, EV_ABS, ABS_RY, stick_value(state->ry, entry->type, 1));
    if (entry->type == PAD_DS4) {
        emit(fd, EV_KEY, BTN_TL2, state->lt >= 128);
        emit(fd, EV_KEY, BTN_TR2, state->rt >= 128);
    }
    emit(fd, EV_ABS, ABS_Z, state->lt);
    emit(fd, EV_ABS, ABS_RZ, state->rt);
    int hat_x = (state->buttons & PAD_RIGHT) ? 1 : (state->buttons & PAD_LEFT) ? -1 : 0;
    int hat_y = (state->buttons & PAD_DOWN) ? 1 : (state->buttons & PAD_UP) ? -1 : 0;
    /* Both directions of one axis cannot be pressed on a real pad: they cancel out. */
    if ((state->buttons & (PAD_LEFT | PAD_RIGHT)) == (PAD_LEFT | PAD_RIGHT)) hat_x = 0;
    if ((state->buttons & (PAD_UP | PAD_DOWN)) == (PAD_UP | PAD_DOWN)) hat_y = 0;
    emit(fd, EV_ABS, ABS_HAT0X, hat_x);
    emit(fd, EV_ABS, ABS_HAT0Y, hat_y);
    emit(fd, EV_SYN, SYN_REPORT, 0);
}

static int open_pad(uint8_t seat, uint8_t type) {
    int fd = open("/dev/uinput", O_RDWR | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return -errno;
    int ok = ioctl(fd, UI_SET_EVBIT, EV_KEY) == 0 && ioctl(fd, UI_SET_EVBIT, EV_ABS) == 0 &&
             ioctl(fd, UI_SET_EVBIT, EV_SYN) == 0 && ioctl(fd, UI_SET_EVBIT, EV_FF) == 0 &&
             ioctl(fd, UI_SET_FFBIT, FF_RUMBLE) == 0;
    for (size_t i = 0; ok && i < BUTTON_COUNT; i++) ok = ioctl(fd, UI_SET_KEYBIT, button_code(i, type)) == 0;
    if (type == PAD_DS4) {
        ok = ok && ioctl(fd, UI_SET_KEYBIT, BTN_TL2) == 0 && ioctl(fd, UI_SET_KEYBIT, BTN_TR2) == 0;
    }
    const uint16_t sticks[] = {ABS_X, ABS_Y, ABS_RX, ABS_RY};
    for (size_t i = 0; ok && i < sizeof(sticks) / sizeof(sticks[0]); i++) {
        int vertical = sticks[i] == ABS_Y || sticks[i] == ABS_RY;
        int value = stick_value(0, type, vertical);
        ok = (type == PAD_DS4 ? set_axis(fd, sticks[i], 0, 255, 0, 0, value)
                             : set_axis(fd, sticks[i], -32768, 32767, 16, 128, value)) == 0;
    }
    ok = ok && set_axis(fd, ABS_Z, 0, 255, 0, 0, 0) == 0 && set_axis(fd, ABS_RZ, 0, 255, 0, 0, 0) == 0 &&
         set_axis(fd, ABS_HAT0X, -1, 1, 0, 0, 0) == 0 && set_axis(fd, ABS_HAT0Y, -1, 1, 0, 0, 0) == 0;
    char phys[32];
    snprintf(phys, sizeof(phys), "aether/remote-play/%u", seat);
    ok = ok && ioctl(fd, UI_SET_PHYS, phys) == 0;
    struct uinput_setup setup;
    memset(&setup, 0, sizeof(setup));
    setup.ff_effects_max = FF_SLOTS;
    setup.id.bustype = BUS_USB;
    if (type == PAD_DS4) {
        setup.id.vendor = 0x054c;
        setup.id.product = 0x09cc;
        setup.id.version = 0x8111;
        snprintf(setup.name, sizeof(setup.name), "Sony Interactive Entertainment Wireless Controller");
    } else {
        setup.id.vendor = 0x045e;
        setup.id.product = 0x028e;
        setup.id.version = 0x0114;
        snprintf(setup.name, sizeof(setup.name), "Microsoft X-Box 360 pad");
    }
    ok = ok && ioctl(fd, UI_DEV_SETUP, &setup) == 0 && ioctl(fd, UI_DEV_CREATE) == 0;
    if (!ok) {
        int error = errno ? errno : EIO;
        close(fd);
        return -error;
    }
    return fd;
}

static void close_pad(uint8_t seat) {
    struct seat *entry = &seats[seat];
    if (entry->fd < 0) return;
    struct pad_state rest;
    memset(&rest, 0, sizeof(rest));
    write_state(entry, &rest);
    ioctl(entry->fd, UI_DEV_DESTROY);
    close(entry->fd);
    memset(entry, 0, sizeof(*entry));
    entry->fd = -1;
}

static int enable_wheel(int fd) {
    return ioctl(fd, UI_SET_RELBIT, REL_WHEEL) == 0 && ioctl(fd, UI_SET_RELBIT, REL_HWHEEL) == 0 &&
           ioctl(fd, UI_SET_RELBIT, REL_WHEEL_HI_RES) == 0 && ioctl(fd, UI_SET_RELBIT, REL_HWHEEL_HI_RES) == 0;
}

/* Kept separate because Xorg ignores absolute motion from a device it classified as relative. */
static int absolute_fd = -1;

#ifdef AETHER_PAD_X11
static struct {
    Display *display;
    Window root;
    uint64_t id;
    uint8_t type;
    int x, y;
    int event_base;
    int status;
    int absolute_ok;
    int64_t polled_at;
} desk_pointer = {.status = -1};

/* X11 is optional at runtime too, including on a Wayland-only installation. */
static struct {
    __typeof__(XOpenDisplay) *XOpenDisplay;
    __typeof__(XCloseDisplay) *XCloseDisplay;
    __typeof__(XSetErrorHandler) *XSetErrorHandler;
    __typeof__(XGetWindowAttributes) *XGetWindowAttributes;
    __typeof__(XTranslateCoordinates) *XTranslateCoordinates;
    __typeof__(XPending) *XPending;
    __typeof__(XNextEvent) *XNextEvent;
    __typeof__(XFree) *XFree;
    __typeof__(XFixesQueryExtension) *XFixesQueryExtension;
    __typeof__(XFixesSelectCursorInput) *XFixesSelectCursorInput;
    __typeof__(XFixesGetCursorImage) *XFixesGetCursorImage;
    __typeof__(XRRGetMonitors) *XRRGetMonitors;
    __typeof__(XRRFreeMonitors) *XRRFreeMonitors;
} x11;

static int load_x11(void) {
    static int available = -1;
    if (available >= 0) return available;
    void *libx11 = dlopen("libX11.so.6", RTLD_NOW | RTLD_LOCAL);
    void *fixes = dlopen("libXfixes.so.3", RTLD_NOW | RTLD_LOCAL);
    void *randr = dlopen("libXrandr.so.2", RTLD_NOW | RTLD_LOCAL);
#define LOAD(library, symbol) (x11.symbol = (__typeof__(x11.symbol))dlsym(library, #symbol))
    available = libx11 && fixes && randr &&
                LOAD(libx11, XOpenDisplay) && LOAD(libx11, XCloseDisplay) && LOAD(libx11, XSetErrorHandler) &&
                LOAD(libx11, XGetWindowAttributes) && LOAD(libx11, XTranslateCoordinates) && LOAD(libx11, XPending) &&
                LOAD(libx11, XNextEvent) && LOAD(libx11, XFree) && LOAD(fixes, XFixesQueryExtension) &&
                LOAD(fixes, XFixesSelectCursorInput) && LOAD(fixes, XFixesGetCursorImage) &&
                LOAD(randr, XRRGetMonitors) && LOAD(randr, XRRFreeMonitors);
#undef LOAD
    if (!available) {
        if (randr) dlclose(randr);
        if (fixes) dlclose(fixes);
        if (libx11) dlclose(libx11);
    }
    return available;
}

static int open_absolute_pointer(void) {
    int fd = open("/dev/uinput", O_WRONLY | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return -1;
    int ok = ioctl(fd, UI_SET_EVBIT, EV_KEY) == 0 && ioctl(fd, UI_SET_EVBIT, EV_ABS) == 0 &&
             ioctl(fd, UI_SET_EVBIT, EV_REL) == 0 && ioctl(fd, UI_SET_EVBIT, EV_SYN) == 0;
    for (size_t i = 0; ok && i < DESK_BUTTON_COUNT; i++) ok = ioctl(fd, UI_SET_KEYBIT, DESK_BUTTONS[i].code) == 0;
    struct uinput_setup setup = {.id.bustype = BUS_VIRTUAL, .name = "Aether remote absolute pointer"};
    ok = ok && enable_wheel(fd) && set_axis(fd, ABS_X, 0, POINTER_RANGE, 0, 0, 0) == 0 &&
         set_axis(fd, ABS_Y, 0, POINTER_RANGE, 0, 0, 0) == 0 && ioctl(fd, UI_SET_PROPBIT, INPUT_PROP_POINTER) == 0 &&
         ioctl(fd, UI_SET_PHYS, "aether/remote-play/absolute") == 0 &&
         ioctl(fd, UI_DEV_SETUP, &setup) == 0 && ioctl(fd, UI_DEV_CREATE) == 0;
    if (!ok) {
        close(fd);
        return -1;
    }
    desk_pointer.x = desk_pointer.y = 0;
    return fd;
}

static int ignore_x_error(Display *display, XErrorEvent *event) {
    /* The shared window can disappear between any two requests. */
    (void)display;
    (void)event;
    return 0;
}

static int pointer_geometry(struct pointer_rect *surface, struct pointer_rect *desktop) {
    XWindowAttributes attrs;
    if (absolute_fd < 0 || !desk_pointer.display ||
        !x11.XGetWindowAttributes(desk_pointer.display, desk_pointer.root, &attrs)) return 0;
    *desktop = (struct pointer_rect){0, 0, attrs.width, attrs.height};
    if (desk_pointer.type == SOURCE_WINDOW) {
        Window child;
        if (!x11.XGetWindowAttributes(desk_pointer.display, (Window)desk_pointer.id, &attrs) || attrs.map_state != IsViewable ||
            !x11.XTranslateCoordinates(desk_pointer.display, (Window)desk_pointer.id, desk_pointer.root, 0, 0,
                                   &surface->x, &surface->y, &child)) return 0;
        surface->width = attrs.width;
        surface->height = attrs.height;
        return 1;
    }
    if (desk_pointer.type != SOURCE_X11_MONITOR) return 0;
    if (desk_pointer.id == UINT64_MAX) {
        *surface = *desktop;
        return 1;
    }
    int count = 0;
    XRRMonitorInfo *monitors = x11.XRRGetMonitors(desk_pointer.display, desk_pointer.root, True, &count);
    int found = 0;
    for (int i = 0; monitors && i < count; i++) {
        XRRMonitorInfo *m = monitors + i;
        if (m->name != desk_pointer.id) continue;
        *surface = (struct pointer_rect){m->x, m->y, m->width, m->height};
        found = 1;
        break;
    }
    if (monitors) x11.XRRFreeMonitors(monitors);
    return found;
}

static void pointer_source(const uint8_t *payload) {
    if (desk.fd < 0) return;
    if (desk_pointer.display) x11.XCloseDisplay(desk_pointer.display);
    desk_pointer.display = NULL;
    desk_pointer.status = -1;
    desk_pointer.absolute_ok = 0;
    desk_pointer.polled_at = 0;
    desk_pointer.type = payload[0];
    desk_pointer.id = pointer_id(payload + 1);
    if (!desk_pointer.type) return;
    const char *session = getenv("XDG_SESSION_TYPE");
    if (getenv("WAYLAND_DISPLAY") || (session && !strcmp(session, "wayland")) || !load_x11()) return;
    desk_pointer.display = x11.XOpenDisplay(NULL);
    if (!desk_pointer.display) return;
    x11.XSetErrorHandler(ignore_x_error);
    desk_pointer.root = DefaultRootWindow(desk_pointer.display);
    int error_base;
    if (!x11.XFixesQueryExtension(desk_pointer.display, &desk_pointer.event_base, &error_base)) {
        x11.XCloseDisplay(desk_pointer.display);
        desk_pointer.display = NULL;
        return;
    }
    if (absolute_fd < 0) absolute_fd = open_absolute_pointer();
    x11.XFixesSelectCursorInput(desk_pointer.display, desk_pointer.root, XFixesDisplayCursorNotifyMask);
}

static void pointer_cursor(void) {
    if (desk.fd < 0 || !desk_pointer.type || now_ms() - desk_pointer.polled_at < 50) return;
    desk_pointer.polled_at = now_ms();
    struct pointer_rect surface, desktop;
    uint8_t cursor[CURSOR_HEADER + CURSOR_LIMIT * CURSOR_LIMIT * 4] = {CURSOR_UNAVAILABLE};
    size_t length = 1;
    if (pointer_geometry(&surface, &desktop)) {
        int changed = desk_pointer.status == CURSOR_UNAVAILABLE || desk_pointer.status < 0;
        while (x11.XPending(desk_pointer.display)) {
            XEvent event;
            x11.XNextEvent(desk_pointer.display, &event);
            if (event.type == desk_pointer.event_base + XFixesCursorNotify) changed = 1;
        }
        if (!changed) return;
        cursor[0] = CURSOR_VISIBLE;
        XFixesCursorImage *image = x11.XFixesGetCursorImage(desk_pointer.display);
        if (image) {
            /* X11 doesn't expose another client's grab or hide count. A fully transparent sprite is our
             * best indication that a game replaced the pointer while taking relative input. */
            int visible = 0;
            size_t pixels = (size_t)image->width * image->height;
            for (size_t i = 0; i < pixels; i++) {
                if (image->pixels[i] & 0xff000000) {
                    visible = 1;
                    break;
                }
            }
            cursor[0] = visible ? CURSOR_VISIBLE : CURSOR_HIDDEN;
            if (visible && image->width <= CURSOR_LIMIT && image->height <= CURSOR_LIMIT) {
                cursor[1] = image->width;
                cursor[2] = image->height;
                cursor[3] = image->xhot;
                cursor[4] = image->yhot;
                for (size_t i = 0; i < pixels; i++) {
                    uint32_t argb = (uint32_t)image->pixels[i];
                    for (int b = 0; b < 4; b++) cursor[CURSOR_HEADER + 4 * i + b] = argb >> (8 * b);
                }
                length += CURSOR_HEADER - 1 + pixels * 4;
            }
            x11.XFree(image);
        }
    }
    if (cursor[0] == desk_pointer.status && cursor[0] != CURSOR_VISIBLE) return;
    desk_pointer.status = cursor[0];
    reply(REPLY_CURSOR, DESK_SEAT, (int)length);
    size_t offset = 0;
    while (offset < length) {
        ssize_t written = write(STDOUT_FILENO, cursor + offset, length - offset);
        if (written < 0 && errno == EINTR) continue;
        if (written <= 0) break;
        offset += (size_t)written;
    }
}

static void pointer_move(uint16_t x, uint16_t y) {
    struct pointer_rect surface, desktop;
    desk_pointer.absolute_ok = 0;
    if (desk.fd < 0 || !pointer_geometry(&surface, &desktop)) return;
    int ax = pointer_axis(x, surface.x, surface.width, desktop.x, desktop.width);
    int ay = pointer_axis(y, surface.y, surface.height, desktop.y, desktop.height);
    if (ax < 0 || ay < 0) return;
    /* uinput coalesces equal axis values, even after the actual pointer has moved relatively. */
    if (desk_pointer.x == ax && desk_pointer.y == ay) {
        emit(absolute_fd, EV_ABS, ABS_X, ax ^ 1);
        emit(absolute_fd, EV_SYN, SYN_REPORT, 0);
    }
    emit(absolute_fd, EV_ABS, ABS_X, ax);
    emit(absolute_fd, EV_ABS, ABS_Y, ay);
    emit(absolute_fd, EV_SYN, SYN_REPORT, 0);
    desk_pointer.x = ax;
    desk_pointer.y = ay;
    desk_pointer.absolute_ok = 1;
}
#endif

static int open_desk(void) {
    int fd = open("/dev/uinput", O_WRONLY | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return -errno;
    int ok = ioctl(fd, UI_SET_EVBIT, EV_KEY) == 0 && ioctl(fd, UI_SET_EVBIT, EV_REL) == 0 &&
             ioctl(fd, UI_SET_EVBIT, EV_SYN) == 0;
    for (size_t i = 0; ok && i < DESK_KEY_COUNT; i++) ok = ioctl(fd, UI_SET_KEYBIT, DESK_KEYS[i]) == 0;
    for (size_t i = 0; ok && i < DESK_BUTTON_COUNT; i++) ok = ioctl(fd, UI_SET_KEYBIT, DESK_BUTTONS[i].code) == 0;
    ok = ok && ioctl(fd, UI_SET_RELBIT, REL_X) == 0 && ioctl(fd, UI_SET_RELBIT, REL_Y) == 0 && enable_wheel(fd);
    ok = ok && ioctl(fd, UI_SET_PHYS, "aether/remote-play/1") == 0;
    struct uinput_setup setup;
    memset(&setup, 0, sizeof(setup));
    setup.id.bustype = BUS_VIRTUAL;
    snprintf(setup.name, sizeof(setup.name), "Aether remote keyboard and mouse");
    ok = ok && ioctl(fd, UI_DEV_SETUP, &setup) == 0 && ioctl(fd, UI_DEV_CREATE) == 0;
    if (!ok) {
        int error = errno ? errno : EIO;
        close(fd);
        return -error;
    }
    return fd;
}

static int desk_holds(uint16_t code) {
    return (desk.held[code >> 3] >> (code & 7)) & 1;
}

static void desk_key(uint16_t code, int down) {
    if (desk.fd < 0 || code >= 256 || !is_desk_key(code) || desk_holds(code) == !!down) return;
    if (down) desk.held[code >> 3] |= (uint8_t)(1 << (code & 7));
    else desk.held[code >> 3] &= (uint8_t)~(1 << (code & 7));
    emit(desk.fd, EV_KEY, code, down ? 1 : 0);
    emit(desk.fd, EV_SYN, SYN_REPORT, 0);
}

static void desk_button(uint8_t bit, int down, int absolute) {
    for (size_t i = 0; desk.fd >= 0 && i < DESK_BUTTON_COUNT; i++) {
        if (DESK_BUTTONS[i].bit != bit || !!(desk.buttons & bit) == !!down) continue;
        /* A button must go up on the same device, even if the guest switched modes while holding it. */
        int fd = (down ? absolute : (desk.absolute_buttons & bit)) ? absolute_fd : desk.fd;
        if (fd < 0) return;
        if (down) {
            desk.buttons |= bit;
            if (absolute) desk.absolute_buttons |= bit;
        } else {
            desk.buttons &= (uint8_t)~bit;
            desk.absolute_buttons &= (uint8_t)~bit;
        }
        emit(fd, EV_KEY, DESK_BUTTONS[i].code, down ? 1 : 0);
        emit(fd, EV_SYN, SYN_REPORT, 0);
    }
}

/* Smooth scrolling gets every 120th; older programs get whole notches as they add up. */
static void desk_wheel(int16_t wheel, int16_t hwheel, int absolute) {
    int fd = absolute ? absolute_fd : desk.fd;
    if (fd < 0) return;
    if (wheel) {
        emit(fd, EV_REL, REL_WHEEL_HI_RES, wheel);
        desk.wheel_rest += wheel;
        int32_t notches = desk.wheel_rest / WHEEL_NOTCH;
        if (notches) emit(fd, EV_REL, REL_WHEEL, notches);
        desk.wheel_rest -= notches * WHEEL_NOTCH;
    }
    if (hwheel) {
        emit(fd, EV_REL, REL_HWHEEL_HI_RES, hwheel);
        desk.hwheel_rest += hwheel;
        int32_t notches = desk.hwheel_rest / WHEEL_NOTCH;
        if (notches) emit(fd, EV_REL, REL_HWHEEL, notches);
        desk.hwheel_rest -= notches * WHEEL_NOTCH;
    }
    emit(fd, EV_SYN, SYN_REPORT, 0);
}

/* Lets go of every key and button. Returns whether anything was held. */
static int desk_release(void) {
    if (desk.fd < 0) return 0;
    int any = 0;
    for (uint16_t code = 0; code < 256; code++) {
        if (!desk_holds(code)) continue;
        emit(desk.fd, EV_KEY, code, 0);
        any = 1;
    }
    for (size_t i = 0; i < DESK_BUTTON_COUNT; i++) {
        if (!(desk.buttons & DESK_BUTTONS[i].bit)) continue;
        desk_button(DESK_BUTTONS[i].bit, 0, 0);
        any = 1;
    }
    memset(desk.held, 0, sizeof(desk.held));
    desk.buttons = 0;
    if (any) emit(desk.fd, EV_SYN, SYN_REPORT, 0);
    return any;
}

static void close_desk(void) {
    if (desk.fd < 0) return;
    desk_release();
#ifdef AETHER_PAD_X11
    const uint8_t clear[9] = {0};
    pointer_source(clear);
    if (absolute_fd >= 0) {
        ioctl(absolute_fd, UI_DEV_DESTROY);
        close(absolute_fd);
        absolute_fd = -1;
    }
#endif
    ioctl(desk.fd, UI_DEV_DESTROY);
    close(desk.fd);
    desk.fd = -1;
    desk.wheel_rest = desk.hwheel_rest = 0;
}

static void handle_desk(const uint8_t *frame) {
    uint8_t op = frame[0];
    switch (op) {
    case OP_DESK_OPEN:
        if (desk.fd < 0) {
            int fd = open_desk();
            if (fd < 0) {
                reply(REPLY_FAILED, DESK_SEAT, -fd);
                return;
            }
            desk.fd = fd;
        }
        reply(REPLY_OPENED, DESK_SEAT, 0);
        return;
    case OP_DESK_KEY:
        desk_key(read_u16(frame + 2), frame[4]);
        return;
    case OP_DESK_SOURCE:
#ifdef AETHER_PAD_X11
        pointer_source(frame + 2);
#else
        if (desk.fd >= 0) {
            uint8_t unavailable = CURSOR_UNAVAILABLE;
            reply(REPLY_CURSOR, DESK_SEAT, 1);
            ssize_t written = write(STDOUT_FILENO, &unavailable, 1);
            (void)written;
        }
#endif
        return;
    case OP_DESK_ABSOLUTE:
#ifdef AETHER_PAD_X11
        pointer_move(read_u16(frame + 2), read_u16(frame + 4));
#endif
        return;
    case OP_DESK_BUTTON:
#ifdef AETHER_PAD_X11
        if (frame[3] && frame[4] && !desk_pointer.absolute_ok) return;
#endif
        desk_button(frame[2], frame[3], frame[4]);
        return;
    case OP_DESK_MOVE:
        if (desk.fd < 0) return;
        emit(desk.fd, EV_REL, REL_X, (int16_t)read_u16(frame + 2));
        emit(desk.fd, EV_REL, REL_Y, (int16_t)read_u16(frame + 4));
        emit(desk.fd, EV_SYN, SYN_REPORT, 0);
        return;
    case OP_DESK_WHEEL:
#ifdef AETHER_PAD_X11
        if (frame[6] && !desk_pointer.absolute_ok) return;
#endif
        desk_wheel((int16_t)read_u16(frame + 2), (int16_t)read_u16(frame + 4), frame[6]);
        return;
    case OP_DESK_CLOSE:
        close_desk();
        reply(REPLY_CLOSED, DESK_SEAT, 0);
        return;
    default:
        reply(REPLY_FAILED, DESK_SEAT, EINVAL);
    }
}

static int parse_state(const uint8_t *bytes, struct pad_state *state) {
    const uint16_t known = PAD_UP | PAD_DOWN | PAD_LEFT | PAD_RIGHT | PAD_START | PAD_BACK | PAD_LEFT_STICK |
                           PAD_RIGHT_STICK | PAD_LEFT_SHOULDER | PAD_RIGHT_SHOULDER | PAD_GUIDE | PAD_TOUCHPAD |
                           PAD_A | PAD_B | PAD_X | PAD_Y;
    state->buttons = read_u16(bytes);
    if ((state->buttons & ~known) != 0 || read_u16(bytes + 12) != 0) return -1;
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
        reply(REPLY_FAILED, seat, EINVAL);
        return;
    }
    struct seat *entry = &seats[seat];
    switch (op) {
    case OP_OPEN:
        if (entry->fd >= 0) {
            reply(REPLY_OPENED, seat, 0);
            return;
        }
        if (frame[2] > PAD_DS4) {
            reply(REPLY_FAILED, seat, EINVAL);
            return;
        }
        entry->type = frame[2];
        entry->fd = open_pad(seat, entry->type);
        if (entry->fd < 0) {
            reply(REPLY_FAILED, seat, -entry->fd);
            entry->fd = -1;
            return;
        }
        memset(&entry->state, 0, sizeof(entry->state));
        reply(REPLY_OPENED, seat, 0);
        return;
    case OP_STATE: {
        struct pad_state state;
        if (entry->fd < 0 || parse_state(frame + 2, &state) < 0) return;
        entry->state = state;
        write_state(entry, &state);
        return;
    }
    case OP_CLOSE:
        close_pad(seat);
        reply(REPLY_CLOSED, seat, 0);
        return;
    default:
        reply(REPLY_FAILED, seat, EINVAL);
    }
}

static void rest_all(void) {
    for (int seat = FIRST_SEAT; seat <= LAST_SEAT; seat++) {
        struct seat *entry = &seats[seat];
        if (entry->fd < 0) continue;
        struct pad_state rest;
        memset(&rest, 0, sizeof(rest));
        if (memcmp(&entry->state, &rest, sizeof(rest)) == 0) continue;
        entry->state = rest;
        write_state(entry, &rest);
        reply(REPLY_RESTED, (uint8_t)seat, 0);
    }
    if (desk_release()) reply(REPLY_RESTED, DESK_SEAT, 0);
}

int main(void) {
    signal(SIGPIPE, SIG_IGN);
    for (int seat = 0; seat <= LAST_SEAT; seat++) seats[seat].fd = -1;

    /* Tell Aether at once whether controllers can be made here, so it can say why not before anyone asks. */
    int probe = open("/dev/uinput", O_RDWR | O_NONBLOCK | O_CLOEXEC);
    if (probe < 0) {
        reply(REPLY_READY, 0, errno);
        return 1;
    }
    close(probe);
    reply(REPLY_READY, 0, 0);

    uint8_t buffer[FRAME_BYTES];
    size_t filled = 0;
    int64_t last_heard = now_ms();
    for (;;) {
        struct pollfd inputs[LAST_SEAT + 1] = {{.fd = STDIN_FILENO, .events = POLLIN}, {.fd = -1}};
        int64_t now = now_ms();
        int scheduled = 0;
        for (int seat = FIRST_SEAT; seat <= LAST_SEAT; seat++) {
            inputs[seat] = (struct pollfd){.fd = seats[seat].fd, .events = POLLIN};
            if (seats[seat].fd >= 0) scheduled |= update_rumble((uint8_t)seat, now);
        }
        int64_t wait = DEADLINE_MS - (now - last_heard);
        int limit = scheduled ? 10 : 100;
        int ready = poll(inputs, LAST_SEAT + 1, wait > 0 && wait < limit ? (int)wait : limit);
        if (ready < 0 && errno != EINTR) break;
        if (ready > 0) {
            for (int seat = FIRST_SEAT; seat <= LAST_SEAT; seat++)
                if (inputs[seat].revents & POLLIN) take_rumble((uint8_t)seat);
        }
        if (ready > 0 && inputs[0].revents) {
            ssize_t got = read(STDIN_FILENO, buffer + filled, FRAME_BYTES - filled);
            if (got == 0 || (got < 0 && errno != EINTR && errno != EAGAIN)) break;
            if (got > 0) {
                filled += (size_t)got;
                if (filled == FRAME_BYTES) {
                    handle(buffer);
                    filled = 0;
                    last_heard = now_ms();
                }
            }
        }
        if (now_ms() - last_heard >= DEADLINE_MS) rest_all();
#ifdef AETHER_PAD_X11
        pointer_cursor();
#endif
    }
    for (int seat = FIRST_SEAT; seat <= LAST_SEAT; seat++) close_pad((uint8_t)seat);
    close_desk();
    return 0;
}
